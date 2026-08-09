import "server-only";
import { createHmac } from "node:crypto";
import {
  Keypair,
  PublicKey,
  type Connection,
} from "@obscura-app/solana";
import {
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { address } from "@solana/kit";
import {
  createSignerFromPrivateKeyBytes,
  getUmbraClient,
  getUmbraRelayer,
  type IUmbraClient,
  type IUmbraSigner,
} from "@umbra-privacy/sdk";
// v5 moved each op to its own subpath. "UTXO" is now "Stealth Pool Note";
// the zk-prover lives in @umbra-privacy/sdk/zk-prover.
import { getUserRegistrationFunction } from "@umbra-privacy/sdk/registration";
import {
  getATAIntoETADirectDepositorFunction,
  getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction,
  getETAIntoSelfBurnableStealthPoolNoteCreatorFunction,
} from "@umbra-privacy/sdk/deposit";
import { getEncryptedBalanceQuerierFunction } from "@umbra-privacy/sdk/query";
import { getETAIntoATAWithdrawerFunction } from "@umbra-privacy/sdk/withdrawal";
import {
  getBurnableStealthPoolNoteScannerFunction,
  getSelfBurnableStealthPoolNoteIntoATABurnerFunction,
} from "@umbra-privacy/sdk/burn";
import {
  createAssociatedTokenAccountIdempotent,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  createTransferInstruction,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import type { U64 } from "@umbra-privacy/sdk/types";
import {
  createShardedUtxoDataStore,
  createShardedNullifierStore,
} from "@umbra-privacy/sdk/store-adapters";
import {
  getETAIntoStealthPoolNoteCreatorProver,
  getUserRegistrationProver,
  getClaimSelfClaimableUtxoIntoPublicBalanceProver,
} from "@umbra-privacy/sdk/zk-prover";
import { env } from "@/lib/env";
import { getConnection, getStablecoinMint, getTreasury } from "@/lib/solana";
import { shortAddr } from "@/lib/log-redact";
import {
  createPostgresStorageBackend,
  storeNamespace,
} from "@/lib/umbra-store";
import { assertMasterSeedSchemeUnchanged } from "@/lib/umbra-master-seed-scheme";

export type UmbraSubject = "agent" | "merchant";

// Bumping `v1` rotates every subject key. Trailing pipe stops HMAC prefix
// collisions across IDs.
const DOMAIN_SEPARATOR_PREFIX = "umbra/v1/" as const;

function buildDomainSeparator(subject: UmbraSubject): string {
  return `${DOMAIN_SEPARATOR_PREFIX}${subject}-signing-key|`;
}

function deriveSeed(subject: UmbraSubject, subjectId: string): Uint8Array {
  const mac = createHmac("sha256", env.UMBRA_AGENT_SEED_SECRET);
  mac.update(buildDomainSeparator(subject));
  mac.update(subjectId);
  return mac.digest();
}

function deriveKeypair(subject: UmbraSubject, subjectId: string): Keypair {
  return Keypair.fromSeed(deriveSeed(subject, subjectId));
}

/** Pure derivation of the Umbra-side base58 pubkey. No I/O, safe inside a DB batch. */
export function deriveSubjectEtaAddress(
  subject: UmbraSubject,
  subjectId: string,
): string {
  return deriveKeypair(subject, subjectId).publicKey.toBase58();
}

export const deriveAgentEtaAddress = (agentId: string) =>
  deriveSubjectEtaAddress("agent", agentId);
export const deriveMerchantEtaAddress = (merchantId: string) =>
  deriveSubjectEtaAddress("merchant", merchantId);

async function getSubjectSigner(
  subject: UmbraSubject,
  subjectId: string,
): Promise<IUmbraSigner> {
  // INVARIANT: Umbra derives all decryption keys from this signer's ed25519
  // SIGNATURE. Keep signing deterministic or every encrypted balance is lost.
  return createSignerFromPrivateKeyBytes(
    deriveKeypair(subject, subjectId).secretKey,
  );
}

// Default: same URL as HTTP but wss://. Env override for proxies.
function resolveRpcSubscriptionsUrl(): string {
  if (env.UMBRA_RPC_SUBSCRIPTIONS_URL) return env.UMBRA_RPC_SUBSCRIPTIONS_URL;
  return env.HELIUS_RPC_URL.replace(/^https?:\/\//, "wss://");
}

/**
 * Per-subject Umbra client. Not cached — derivation is cheap.
 *
 * `withStore` attaches a durable Postgres-backed SDK store (scan progress +
 * nullifier lifecycle). It is OPT-IN rather than default because building it
 * costs a second client construction plus a manifest read, and only the scan/burn
 * paths benefit — a balance query or a note creation gains nothing. Keeping it off
 * the x402 hot path matters: `getEncryptedBalance` runs on every payment.
 */
export async function buildSubjectUmbraClient(
  subject: UmbraSubject,
  subjectId: string,
  opts: { withStore?: boolean } = {},
): Promise<IUmbraClient> {
  // Fail loudly if an SDK bump changed the consent message: the master seed, and so every
  // viewing key, derives from a signature over it. Drift leaves the ETA address identical
  // and every balance reading as EMPTY instead of erroring. Memoised, so ~free per call.
  assertMasterSeedSchemeUnchanged();
  const signer = await getSubjectSigner(subject, subjectId);
  const args = {
    signer,
    network: env.UMBRA_NETWORK,
    rpcUrl: env.HELIUS_RPC_URL,
    rpcSubscriptionsUrl: resolveRpcSubscriptionsUrl(),
    indexerApiEndpoint: env.UMBRA_INDEXER_URL,
  };
  if (!opts.withStore) return getUmbraClient(args);

  // The sharded stores need a client to derive their at-rest encryption keys, and
  // the client takes the stores as deps — so bootstrap one without them first.
  // Cheap: the signer is an in-memory keypair, so the extra signMessage is a
  // local ed25519 sign, and no network call happens until the client is used.
  const bootstrap = await getUmbraClient(args);
  const backend = createPostgresStorageBackend(storeNamespace(subject, subjectId));
  const [utxoDataStore, nullifierStore] = await Promise.all([
    createShardedUtxoDataStore(bootstrap, backend),
    createShardedNullifierStore(bootstrap, backend),
  ]);
  return getUmbraClient(args, { utxoDataStore, nullifierStore });
}

/** Idempotent. Both flags required: `confidential` for deposits, `anonymous`
 *  for the mixer (Umbra error 18003 without them). */
export async function registerSubjectOnUmbra(
  subject: UmbraSubject,
  subjectId: string,
): Promise<string[]> {
  console.info(`[umbra/register] ${subject}=${subjectId} → calling SDK`);
  const startedAt = Date.now();
  const client = await buildSubjectUmbraClient(subject, subjectId);
  const register = getUserRegistrationFunction(
    { client },
    { zkProver: getUserRegistrationProver() },
  );
  const signatures = await register({ confidential: true, anonymous: true });
  const sigs = signatures.map((s) => String(s));
  console.info(
    `[umbra/register] ${subject}=${subjectId} ✓ took=${Date.now() - startedAt}ms ` +
      `txs=${sigs.length} sigs=[${sigs.join(",") || "idempotent no-op"}]`,
  );
  return sigs;
}

// Hysteresis so calling this per-op doesn't top off pennies: refill only below the
// threshold, fill to the target. THRESHOLD ≫ one op's gas. Tune after the devnet probe.
const SUBJECT_SOL_REFILL_TARGET = 0.05 * LAMPORTS_PER_SOL; // fill up to here
const SUBJECT_SOL_REFILL_THRESHOLD = 0.02 * LAMPORTS_PER_SOL; // only refill below here

/**
 * Hard floor on treasury SOL. Sign-in is free and unlimited (any wallet is an
 * identity) and every new subject costs a refill, so without a floor the faucet is
 * an unbounded sybil drain — and an empty treasury breaks onboarding, gas AND
 * cash-out for everyone. Set below the monitor's 0.5 SOL alert threshold so the
 * page fires before funding hard-stops. The dUSDC airdrop has AIRDROP_CAP_USDC;
 * this is its SOL counterpart.
 */
const TREASURY_MIN_RESERVE_LAMPORTS = 0.25 * LAMPORTS_PER_SOL;

/** Thrown when funding would take the treasury below its reserve floor. */
export class TreasuryReserveError extends Error {
  constructor(balance: number, requested: number) {
    super(
      `treasury reserve floor reached: balance=${balance} requested=${requested} ` +
        `floor=${TREASURY_MIN_RESERVE_LAMPORTS} — refill the treasury`,
    );
    this.name = "TreasuryReserveError";
  }
}

/** Top up subject from treasury so it can pay its own gas. Idempotent; only acts
 *  when the balance falls below the low watermark. */
export async function fundSubjectAddressIfNeeded(
  etaAddress: string,
): Promise<void> {
  const connection = getConnection();
  const recipient = new PublicKey(etaAddress);
  const balance = await connection.getBalance(recipient);
  if (balance >= SUBJECT_SOL_REFILL_THRESHOLD) {
    return;
  }

  const treasury = getTreasury();
  const lamports = SUBJECT_SOL_REFILL_TARGET - balance;

  // Global drain guard — see TREASURY_MIN_RESERVE_LAMPORTS. Fail loudly rather than
  // half-provisioning: every caller either surfaces this or treats it as best-effort.
  const treasuryBalance = await connection.getBalance(treasury.publicKey);
  if (treasuryBalance - lamports < TREASURY_MIN_RESERVE_LAMPORTS) {
    console.error(
      `[umbra/sol-fund] REFUSING to fund ${shortAddr(etaAddress)}: treasury=${treasuryBalance} ` +
        `- ${lamports} would breach the ${TREASURY_MIN_RESERVE_LAMPORTS} reserve floor`,
    );
    throw new TreasuryReserveError(treasuryBalance, lamports);
  }

  console.info(
    `[umbra/sol-fund] address=${shortAddr(etaAddress)} balance=${balance} ` +
      `< threshold=${SUBJECT_SOL_REFILL_THRESHOLD} → topping to ${SUBJECT_SOL_REFILL_TARGET} ` +
      `(${lamports} lamports from treasury)`,
  );
  const sig = await sendSolFromTreasury(connection, recipient, lamports, treasury);
  console.info(`[umbra/sol-fund] address=${shortAddr(etaAddress)} ✓ sig=${sig}`);
}

async function sendSolFromTreasury(
  connection: Connection,
  to: PublicKey,
  lamports: number,
  treasury: Keypair,
): Promise<string> {
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: treasury.publicKey,
      toPubkey: to,
      lamports,
    }),
  );
  return sendAndConfirmTransaction(connection, tx, [treasury]);
}

/** Airdrop test stablecoin from treasury into an agent's public ATA (devnet/
 *  staging only — the policy guard in lib/airdrop hard-blocks mainnet; callers
 *  MUST gate on it). Treasury pays + signs. This only lands funds in the ATA;
 *  the normal Helius deposit path sweeps ATA→ETA. Returns the transfer sig. */
export async function airdropStablecoinToAgentAta(
  etaAddress: string,
  amountMicros: bigint,
): Promise<string> {
  const connection = getConnection();
  const mint = getStablecoinMint();
  const treasury = getTreasury();
  const owner = new PublicKey(etaAddress);
  const treasuryAta = getAssociatedTokenAddressSync(
    mint,
    treasury.publicKey,
    true,
  );
  const agentAta = getAssociatedTokenAddressSync(mint, owner, true);
  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      treasury.publicKey, // payer
      agentAta,
      owner,
      mint,
      TOKEN_PROGRAM_ID,
    ),
    createTransferInstruction(
      treasuryAta,
      agentAta,
      treasury.publicKey,
      amountMicros,
      [],
      TOKEN_PROGRAM_ID,
    ),
  );
  const sig = await sendAndConfirmTransaction(connection, tx, [treasury]);
  console.info(
    `[umbra/airdrop] agentAta=${shortAddr(agentAta.toBase58())} ` +
      `amount=${amountMicros} ✓ sig=${sig}`,
  );
  return sig;
}

// We flatten v5's nested `result.callback` to the shape callers already use.
// Only `callbackStatus === "finalized"` is a confirmed success.
type CallbackStatus = "finalized" | "pruned" | "timed-out";

export interface MixerSettlement {
  queueSignature: string;
  callbackSignature: string | null;
  callbackStatus: CallbackStatus | null;
}

function adaptSettlement(result: {
  queueSignature: unknown;
  callback?: { status: CallbackStatus; signature?: unknown };
}): MixerSettlement {
  return {
    queueSignature: String(result.queueSignature),
    callbackSignature:
      result.callback?.signature != null
        ? String(result.callback.signature)
        : null,
    callbackStatus: result.callback?.status ?? null,
  };
}

/**
 * Move a subject's public ATA balance into its own encrypted ETA (step 2 of any
 * deposit). Subject signs and pays gas. Only `callbackStatus = 'finalized'`
 * confirms the credit landed.
 */
export async function selfDepositAtaIntoEta(input: {
  subject: UmbraSubject;
  subjectId: string;
  amountMicros: bigint;
}): Promise<MixerSettlement> {
  const mintBase58 = getStablecoinMint().toBase58();
  const subjectPubkey = deriveKeypair(input.subject, input.subjectId).publicKey;
  const startedAt = Date.now();
  const client = await buildSubjectUmbraClient(input.subject, input.subjectId);
  const deposit = getATAIntoETADirectDepositorFunction({ client });
  const result = await deposit(
    address(subjectPubkey.toBase58()),
    address(mintBase58),
    input.amountMicros as U64,
  );
  const settlement = adaptSettlement(result);
  console.info(
    `[umbra/self-deposit] ${input.subject}=${input.subjectId} took=${Date.now() - startedAt}ms ` +
      `queueSig=${settlement.queueSignature} ` +
      `callbackSig=${settlement.callbackSignature ?? "(none)"} ` +
      `callbackStatus=${settlement.callbackStatus ?? "(none)"}`,
  );
  return settlement;
}

/** On-chain USDC balance of a subject's deposit ATA, in micros (missing ATA → 0n).
 *  T0-5 re-sweep guard: only re-sweep while funds are still in the ATA. */
export async function getDepositAtaBalanceMicros(
  etaAddress: string,
): Promise<bigint> {
  const connection = getConnection();
  const owner = new PublicKey(etaAddress);
  const ata = getAssociatedTokenAddressSync(getStablecoinMint(), owner, true);
  try {
    const res = await connection.getTokenAccountBalance(ata);
    return BigInt(res.value.amount);
  } catch {
    return 0n;
  }
}

/** Subject's readable encrypted balance, or null. CAVEAT: a just-credited balance
 *  briefly reads as null (not yet shared-mode), so null means "unreadable now",
 *  NOT "zero". Callers treat null as 0 — fail-safe, but can under-report. */
export async function getEncryptedBalance(
  subject: UmbraSubject,
  subjectId: string,
): Promise<bigint | null> {
  const client = await buildSubjectUmbraClient(subject, subjectId);
  const query = getEncryptedBalanceQuerierFunction({ client });
  const mintAddr = address(getStablecoinMint().toBase58());
  const result = await query([mintAddr]);
  const entry = result.get(mintAddr);
  if (!entry) return null;
  if (entry.state === "shared") return BigInt(entry.balance);
  return null;
}

/**
 * Mixer hop: debit sender's encrypted balance, drop a note addressed to the
 * recipient (who must already be Umbra-registered). Only `callbackStatus =
 * 'finalized'` confirms the credit. Receiver-side claim runs in the claim daemon.
 */
export async function createReceiverClaimableUtxo(input: {
  fromSubject: UmbraSubject;
  fromSubjectId: string;
  recipientEtaAddress: string;
  amountMicros: bigint;
  /**
   * Fired the moment the queue transaction is accepted by the cluster, BEFORE the
   * MPC callback is awaited. Callers use it to tell a thrown error apart from a
   * silent settlement: if this fired, the encrypted-balance debit may already have
   * landed, so the caller must NOT roll back (revert the cap / free the idempotency
   * key). Without it, a throw is indistinguishable from "nothing happened".
   */
  onQueueSubmitted?: (queueSignature: string) => void;
}): Promise<MixerSettlement & { createProofAccountSignature: string }> {
  const mintBase58 = getStablecoinMint().toBase58();
  // Privacy: never log the full recipient or the amount.
  console.info(
    `[umbra/utxo-create] → SDK call from=${input.fromSubject}=${input.fromSubjectId} ` +
      `recipient=${shortAddr(input.recipientEtaAddress)} mint=${mintBase58}`,
  );
  const startedAt = Date.now();
  const client = await buildSubjectUmbraClient(
    input.fromSubject,
    input.fromSubjectId,
  );
  const zkProver = getETAIntoStealthPoolNoteCreatorProver();
  const createNote = getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction(
    { client },
    {
      zkProver,
      hooks: {
        queueComputation: {
          // Fires the moment the queue tx is accepted, before the MPC callback is
          // awaited — see `onQueueSubmitted`.
          onPostSend: async ({ signature }) => {
            input.onQueueSubmitted?.(String(signature));
          },
        },
      },
    },
  );
  const result = await createNote({
    amount: input.amountMicros as U64,
    destinationAddress: address(input.recipientEtaAddress),
    mint: address(mintBase58),
  });
  const settlement = adaptSettlement(result);
  const createProofAccountSignature = String(
    result.populateProofAccountSignature,
  );
  console.info(
    `[umbra/utxo-create] ${input.fromSubject}=${input.fromSubjectId} ` +
      `took=${Date.now() - startedAt}ms ` +
      `proofSig=${createProofAccountSignature} ` +
      `queueSig=${settlement.queueSignature} ` +
      `callbackSig=${settlement.callbackSignature ?? "(none)"} ` +
      `callbackStatus=${settlement.callbackStatus ?? "(none)"}`,
  );
  return { ...settlement, createProofAccountSignature };
}

/**
 * Create the payout wallet's USDC ATA (idempotent; withdrawer won't). Treasury
 * pays rent. MUST run BEFORE withdraw — failure here means nothing was debited,
 * so it's safely retryable. Assumes a legacy SPL mint (Token-2022 needs its program id).
 */
export async function ensureDestinationAta(destinationOwner: string): Promise<void> {
  await createAssociatedTokenAccountIdempotent(
    getConnection(),
    getTreasury(),
    getStablecoinMint(),
    new PublicKey(destinationOwner),
  );
}

/**
 * Cash-out STEP A: Umbra withdraw ETA → the subject's OWN ATA. The SDK's withdrawer
 * can only pay the signer's own ATA (the `destinationAddress` param is non-functional
 * in rc.6 and removed in rc.9 — devnet-verified). Step B (`sweepOwnAtaToPayout`)
 * delivers to the external payout wallet. Signer pays gas; only `finalized` confirms.
 */
export async function withdrawEtaIntoOwnAta(input: {
  subject: UmbraSubject;
  subjectId: string;
  amountMicros: bigint;
}): Promise<MixerSettlement> {
  const mint = getStablecoinMint();
  const ownPubkey = deriveKeypair(input.subject, input.subjectId).publicKey;
  const startedAt = Date.now();

  const client = await buildSubjectUmbraClient(input.subject, input.subjectId);
  const withdraw = getETAIntoATAWithdrawerFunction({ client });
  // rc.6 ignores the first arg (funds always go to the signer's ATA); pass the
  // subject's own address so it's a valid, honest value.
  const result = await withdraw(
    address(ownPubkey.toBase58()),
    address(mint.toBase58()),
    input.amountMicros as U64,
  );
  const settlement = adaptSettlement(result);
  console.info(
    `[umbra/withdraw-A] ${input.subject}=${input.subjectId} → own ATA ` +
      `took=${Date.now() - startedAt}ms queueSig=${settlement.queueSignature} ` +
      `callbackStatus=${settlement.callbackStatus ?? "(none)"}`,
  );
  return settlement;
}

/**
 * Cash-out STEP A (working path) — replaces the direct ETA→ATA withdraw, which
 * finalizes as an Arcium ClaimFailure on devnet rc.6 (never debits). Instead:
 *   1. ETA → self-burnable stealth-pool note (debits the encrypted balance)
 *   2. scan for that note (indexer lag → retry)
 *   3. burn the note into the subject's OWN public ATA
 *      (getClaimSelfClaimableUtxoIntoPublicBalanceProver + relayer)
 * This is the same scan+burn machinery the claim daemon uses, but self-addressed
 * and burning to a PUBLIC ATA. callbackStatus is "finalized" ONLY when the burn
 * actually lands funds in the ATA, so the route's classifyCallback gates correctly.
 */
export async function withdrawEtaIntoOwnAtaViaNote(input: {
  subject: UmbraSubject;
  subjectId: string;
  amountMicros: bigint;
}): Promise<MixerSettlement> {
  if (!env.UMBRA_RELAYER_URL || !env.UMBRA_INDEXER_URL) {
    throw new Error(
      "UMBRA_RELAYER_URL and UMBRA_INDEXER_URL are required for the note-based withdraw",
    );
  }
  const mint = getStablecoinMint();
  const ownPubkey = deriveKeypair(input.subject, input.subjectId).publicKey;
  const startedAt = Date.now();
  // Create-note is an MPC op the subject signs — make sure it has gas.
  await fundSubjectAddressIfNeeded(ownPubkey.toBase58());
  const client = await buildSubjectUmbraClient(input.subject, input.subjectId, {
    withStore: true,
  });

  // 1) ETA → self-burnable note (this debits the encrypted balance).
  const createNote = getETAIntoSelfBurnableStealthPoolNoteCreatorFunction(
    { client },
    { zkProver: getETAIntoStealthPoolNoteCreatorProver() },
  );
  const created = await createNote({
    amount: input.amountMicros as U64,
    destinationAddress: address(ownPubkey.toBase58()),
    mint: address(mint.toBase58()),
  });
  const settlement = adaptSettlement(created);

  // 2) Scan for the freshly-created self note (retry through indexer lag).
  const scan = getBurnableStealthPoolNoteScannerFunction({ client });
  type SelfNote = Awaited<
    ReturnType<typeof scan>
  >["etaToStealthPoolSelfBurnable"][number] & { kind: "self-burnable" };
  let notes: SelfNote[] = [];
  for (let i = 0; i < 12; i++) {
    const s = await scan();
    notes = s.etaToStealthPoolSelfBurnable.map((n) => ({
      ...n,
      kind: "self-burnable" as const,
    }));
    if (notes.length > 0) break;
    await new Promise((r) => setTimeout(r, 5_000));
  }
  if (notes.length === 0) {
    // ETA already debited; funds sit in a note. Not finalized → route keeps the
    // payout pending and reconcile re-burns the note once it indexes.
    console.warn(
      `[umbra/withdraw-A-note] ${input.subject}=${input.subjectId} note not indexed yet — leaving pending`,
    );
    return { ...settlement, callbackStatus: "timed-out" };
  }

  // 3) Burn the note → own public ATA (relayer-submitted, like the claim daemon).
  if (!client.fetchBatchMerkleProof) {
    throw new Error(
      "Umbra client missing fetchBatchMerkleProof — UMBRA_INDEXER_URL unreachable?",
    );
  }
  const relayer = getUmbraRelayer({ apiEndpoint: env.UMBRA_RELAYER_URL });
  const burn = getSelfBurnableStealthPoolNoteIntoATABurnerFunction(
    { client },
    {
      fetchBatchMerkleProof: client.fetchBatchMerkleProof,
      zkProver: getClaimSelfClaimableUtxoIntoPublicBalanceProver(),
      relayer: {
        submitBurn: relayer.submitClaim,
        pollBurnStatus: relayer.pollClaimStatus,
        getRelayerAddress: relayer.getRelayerAddress,
      },
    },
  );
  // NOTE: this burns every self-burnable note the scan returns, not only the one
  // created above — the SDK's result carries no tree/insertion index to match on.
  // That is deliberate recovery (they are all this subject's own funds heading to
  // its own ATA, and stranding them would be worse), but it means the swept amount
  // can exceed the requested gross. The cash-out route reconciles that; see the
  // `overshoot` branch there. Isolating a single note would need deterministic
  // `generationIndex` matching at create time.
  if (notes.length > 1) {
    console.warn(
      `[umbra/withdraw-A-note] ${input.subject}=${input.subjectId} found ${notes.length} ` +
        "self-burnable notes — sweeping residuals from an earlier interrupted cash-out",
    );
  }
  let completed = false;
  for (const note of notes) {
    const res = await burn([note]);
    for (const batch of res.batches.values()) {
      if (batch.status === "completed") completed = true;
    }
  }
  console.info(
    `[umbra/withdraw-A-note] ${input.subject}=${input.subjectId} → own ATA ` +
      `took=${Date.now() - startedAt}ms completed=${completed}`,
  );
  return { ...settlement, callbackStatus: completed ? "finalized" : "timed-out" };
}

/**
 * Cash-out STEP B: sweep the subject's OWN ATA → the external payout wallet's ATA,
 * signed by the subject's derived keypair (gas from its SOL float). Transfers the
 * FULL current ATA balance (resumable/idempotent — the one-open-payout invariant
 * keeps the ATA single-tenant). Returns null if the ATA is empty (nothing to sweep).
 * Ensures the payout ATA exists first (idempotent, treasury pays rent).
 */
export async function sweepOwnAtaToPayout(input: {
  subject: UmbraSubject;
  subjectId: string;
  payoutOwner: string;
}): Promise<{ signature: string; amountMicros: bigint } | null> {
  const connection = getConnection();
  const mint = getStablecoinMint();
  const subjectKp = deriveKeypair(input.subject, input.subjectId);
  const ownAta = getAssociatedTokenAddressSync(mint, subjectKp.publicKey, true);

  let amountMicros: bigint;
  try {
    amountMicros = BigInt((await connection.getTokenAccountBalance(ownAta)).value.amount);
  } catch {
    amountMicros = 0n;
  }
  if (amountMicros <= 0n) return null;

  // Signer pays gas — top up first so this works standalone (e.g. from reconcile).
  await fundSubjectAddressIfNeeded(subjectKp.publicKey.toBase58());
  await ensureDestinationAta(input.payoutOwner);
  const payoutAta = getAssociatedTokenAddressSync(mint, new PublicKey(input.payoutOwner), true);

  const tx = new Transaction().add(
    createTransferInstruction(
      ownAta,
      payoutAta,
      subjectKp.publicKey,
      amountMicros,
      [],
      TOKEN_PROGRAM_ID,
    ),
  );
  const signature = await sendAndConfirmTransaction(connection, tx, [subjectKp]);
  console.info(
    `[umbra/withdraw-B] ${input.subject}=${input.subjectId} swept ${amountMicros} ` +
      `→ ${shortAddr(input.payoutOwner)} sig=${signature}`,
  );
  return { signature, amountMicros };
}

/** Subject's own-ATA balance in micros (the transient cash-out holding spot). */
export async function getOwnAtaBalanceMicros(input: {
  subject: UmbraSubject;
  subjectId: string;
}): Promise<bigint> {
  return getDepositAtaBalanceMicros(
    deriveSubjectEtaAddress(input.subject, input.subjectId),
  );
}

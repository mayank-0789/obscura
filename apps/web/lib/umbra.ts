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
  type IUmbraClient,
  type IUmbraSigner,
} from "@umbra-privacy/sdk";
// v5 splits the single barrel into operation subpaths; the receiver-claimable
// "UTXO" model is now the receiver-burnable "Stealth Pool Note" model, and the
// web-zk-prover package is folded into @umbra-privacy/sdk/zk-prover.
import { getUserRegistrationFunction } from "@umbra-privacy/sdk/registration";
import {
  getATAIntoETADirectDepositorFunction,
  getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction,
} from "@umbra-privacy/sdk/deposit";
import { getEncryptedBalanceQuerierFunction } from "@umbra-privacy/sdk/query";
import { getETAIntoATAWithdrawerFunction } from "@umbra-privacy/sdk/withdrawal";
import { createAssociatedTokenAccountIdempotent } from "@solana/spl-token";
import type { U64 } from "@umbra-privacy/sdk/types";
import {
  getETAIntoStealthPoolNoteCreatorProver,
  getUserRegistrationProver,
} from "@umbra-privacy/sdk/zk-prover";
import { env } from "@/lib/env";
import { getConnection, getStablecoinMint, getTreasury } from "@/lib/solana";
import { shortAddr } from "@/lib/log-redact";

export type UmbraSubject = "agent" | "merchant";

// `v1` bump rotates every subject key. Trailing pipe is a delimiter that
// prevents HMAC prefix collisions across IDs.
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
  // INVARIANT (do not break): Umbra derives its master seed (which derives all
  // viewing/decryption keys) by hashing this signer's `signMessage` SIGNATURE,
  // not the keypair bytes. It works across restarts ONLY because ed25519 signing
  // is deterministic (RFC 8032) → same derived key ⇒ same signature ⇒ same seed.
  // Never wrap this signer with non-deterministic signing, or every subject's
  // derived keys silently change and their encrypted balances become unreadable.
  return createSignerFromPrivateKeyBytes(
    deriveKeypair(subject, subjectId).secretKey,
  );
}

// Most providers mirror HTTP at wss:// on the same path; env override for proxies.
function resolveRpcSubscriptionsUrl(): string {
  if (env.UMBRA_RPC_SUBSCRIPTIONS_URL) return env.UMBRA_RPC_SUBSCRIPTIONS_URL;
  return env.HELIUS_RPC_URL.replace(/^https?:\/\//, "wss://");
}

/** Per-subject Umbra client. Not cached — derivation is cheap. */
export async function buildSubjectUmbraClient(
  subject: UmbraSubject,
  subjectId: string,
): Promise<IUmbraClient> {
  const signer = await getSubjectSigner(subject, subjectId);
  return getUmbraClient({
    signer,
    network: env.UMBRA_NETWORK,
    rpcUrl: env.HELIUS_RPC_URL,
    rpcSubscriptionsUrl: resolveRpcSubscriptionsUrl(),
    indexerApiEndpoint: env.UMBRA_INDEXER_URL,
  });
}

/**
 * Idempotent — SDK skips already-completed steps. Both flags required:
 * `confidential` for direct deposits, `anonymous` for the mixer (Umbra
 * error 18003 fires on either side without it).
 */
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

const SUBJECT_UMBRA_SOL_TARGET = 0.05 * LAMPORTS_PER_SOL;

/** Top up subject from treasury so it can pay its own registration fees. Idempotent. */
export async function fundSubjectAddressIfNeeded(
  etaAddress: string,
): Promise<void> {
  const connection = getConnection();
  const recipient = new PublicKey(etaAddress);
  const balance = await connection.getBalance(recipient);
  if (balance >= SUBJECT_UMBRA_SOL_TARGET) {
    console.info(
      `[umbra/sol-fund] address=${shortAddr(etaAddress)} balance=${balance} ` +
        `≥ target=${SUBJECT_UMBRA_SOL_TARGET} — skip`,
    );
    return;
  }

  const treasury = getTreasury();
  const lamports = SUBJECT_UMBRA_SOL_TARGET - balance;
  console.info(
    `[umbra/sol-fund] address=${shortAddr(etaAddress)} balance=${balance} ` +
      `target=${SUBJECT_UMBRA_SOL_TARGET} → sending ${lamports} lamports from treasury`,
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

// v5 nests the callback signature/status under `result.callback`. We keep the
// flat `{ queueSignature, callbackSignature, callbackStatus }` shape that callers
// (Dodo webhook, x402/sign route) already consume, so the migration stays inside
// this module. Only `callbackStatus === "finalized"` is a confirmed success.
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
 * Self-deposit a subject's public stablecoin ATA balance into its own ETA
 * (Arcium MPC; only `callbackStatus = 'finalized'` confirms the credit landed).
 *
 * This is step 2 of any deposit. The direct-deposit path calls this alone after
 * a dev sends USDC straight to the subject's ATA; the legacy treasury path above
 * calls it after its SPL transfer. The subject signs (and pays gas) itself.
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

/**
 * Subject's encrypted (shared-mode) balance, or null when not registered/funded.
 * CAVEAT: a freshly-credited balance can briefly be in `mxe` mode (decryptable
 * only after conversion to shared mode), which we return as null here. So `null`
 * means "no readable shared balance right now", NOT "definitely zero funds" —
 * callers (e.g. the cash-out balance gate) treat it as 0, which is fail-safe
 * (rejects rather than over-withdraws) but can briefly under-report just-claimed
 * funds until they convert to shared mode.
 */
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
 * Sender-side mixer hop: debit sender's encrypted balance, insert a
 * receiver-burnable Stealth Pool Note addressed to recipient. Recipient must
 * already be Umbra-registered. Only `callbackStatus = 'finalized'` confirms
 * on-chain credit. (Receiver-side scan + burn live self-contained in the
 * claim-daemon cron route.)
 */
export async function createReceiverClaimableUtxo(input: {
  fromSubject: UmbraSubject;
  fromSubjectId: string;
  recipientEtaAddress: string;
  amountMicros: bigint;
}): Promise<MixerSettlement & { createProofAccountSignature: string }> {
  const mintBase58 = getStablecoinMint().toBase58();
  // Privacy: never log full recipient ETA or exact amount (mixer threat model).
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
    { zkProver },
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
 * Idempotently create the payout wallet's USDC ATA (the withdrawer does NOT
 * auto-create it). Treasury/gas wallet pays the rent. MUST run BEFORE the withdraw
 * — and crucially, a failure here means NO debit has occurred, so the caller can
 * treat it as a retryable failure rather than an uncertain (possibly-debited) one.
 * USDC/dUSDC are legacy SPL Token-program mints, so the default ATA derivation is
 * correct; if a Token-2022 mint is ever configured this must pass its program id.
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
 * Merchant cash-out (EXIT): withdraw `amountMicros` from the merchant's ETA to
 * the payout wallet's USDC ATA. One-hop, arbitrary recipient (Arcium MPC
 * queue→callback; only `callbackStatus = 'finalized'` confirms the funds landed).
 * The merchant ETA keypair signs and pays gas — no relayer, no ZK. The destination
 * ATA must already exist (call `ensureDestinationAta` first).
 */
export async function withdrawEtaIntoAta(input: {
  subject: UmbraSubject;
  subjectId: string;
  // base58 owner (the payout wallet); the SDK derives + targets its ATA.
  destinationOwner: string;
  amountMicros: bigint;
}): Promise<MixerSettlement> {
  const mint = getStablecoinMint();
  const ownerPubkey = new PublicKey(input.destinationOwner);
  const startedAt = Date.now();

  const client = await buildSubjectUmbraClient(input.subject, input.subjectId);
  const withdraw = getETAIntoATAWithdrawerFunction({ client });
  const result = await withdraw(
    address(ownerPubkey.toBase58()),
    address(mint.toBase58()),
    input.amountMicros as U64,
  );
  const settlement = adaptSettlement(result);
  console.info(
    `[umbra/withdraw] ${input.subject}=${input.subjectId} → ${shortAddr(input.destinationOwner)} ` +
      `took=${Date.now() - startedAt}ms ` +
      `queueSig=${settlement.queueSignature} ` +
      `callbackSig=${settlement.callbackSignature ?? "(none)"} ` +
      `callbackStatus=${settlement.callbackStatus ?? "(none)"}`,
  );
  return settlement;
}

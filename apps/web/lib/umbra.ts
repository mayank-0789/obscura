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
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
  getAssociatedTokenAddress,
} from "@solana/spl-token";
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
 * Fund a subject's encrypted balance from the treasury.
 *
 * The treasury is registered on Umbra under the legacy (v4) key pipeline, so it
 * fails v5's `assertUserAccountKeyConsistency` and can no longer act as an Umbra
 * depositor directly. Instead we (1) move the stablecoin to the subject's own
 * token account with a plain SPL transfer — an ordinary token move with no Umbra
 * key check — then (2) have the subject self-deposit ATA → its own ETA. The
 * subject is registered under the current (v5) scheme, so its key check passes.
 *
 * Only `callbackStatus = 'finalized'` is a confirmed success; other states are
 * uncertain.
 */
export async function depositTreasuryToEncryptedAccount(input: {
  subject: UmbraSubject;
  subjectId: string;
  amountMicros: bigint;
}): Promise<MixerSettlement> {
  const mint = getStablecoinMint();
  const mintBase58 = mint.toBase58();
  const treasury = getTreasury();
  const subjectPubkey = deriveKeypair(input.subject, input.subjectId).publicKey;

  // Step 1: plain SPL transfer treasury → subject's stablecoin ATA. An ordinary
  // token transfer (no Umbra account / key-consistency check), so the treasury's
  // legacy registration is irrelevant here.
  const connection = getConnection();
  const treasuryAta = await getAssociatedTokenAddress(
    mint,
    treasury.publicKey,
    false,
    TOKEN_PROGRAM_ID,
  );
  const subjectAta = await getAssociatedTokenAddress(
    mint,
    subjectPubkey,
    false,
    TOKEN_PROGRAM_ID,
  );
  // Privacy: never log the exact deposit amount (it's the user's top-up size).
  console.info(
    `[umbra/deposit] SPL transfer treasury → ${input.subject}=${input.subjectId} ` +
      `mint=${mintBase58}`,
  );
  const transferTx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      treasury.publicKey,
      subjectAta,
      subjectPubkey,
      mint,
      TOKEN_PROGRAM_ID,
    ),
    createTransferInstruction(
      treasuryAta,
      subjectAta,
      treasury.publicKey,
      input.amountMicros,
      [],
      TOKEN_PROGRAM_ID,
    ),
  );
  const transferSig = await sendAndConfirmTransaction(connection, transferTx, [
    treasury,
  ]);
  console.info(`[umbra/deposit] transfer sig=${transferSig}`);

  // Step 2: subject self-deposits ATA → its own ETA. Extracted so the direct
  // -deposit watcher can reuse just this leg (the dev funds the ATA directly,
  // so there's no treasury transfer to do).
  return selfDepositAtaIntoEta(input);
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

/** Subject's encrypted balance, or null when not registered/funded. */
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

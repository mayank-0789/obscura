import "dotenv/config";
import { createHmac } from "node:crypto";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddress,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
} from "@solana/spl-token";
import { address } from "@solana/kit";
import {
  createSignerFromPrivateKeyBytes,
  getUmbraClient,
  getUmbraRelayer,
} from "@umbra-privacy/sdk";
import { getUserRegistrationFunction } from "@umbra-privacy/sdk/registration";
import {
  getATAIntoETADirectDepositorFunction,
  getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction,
} from "@umbra-privacy/sdk/deposit";
import { getEncryptedBalanceQuerierFunction } from "@umbra-privacy/sdk/query";
import {
  getBurnableStealthPoolNoteScannerFunction,
  getReceiverBurnableStealthPoolNoteIntoETABurnerFunction,
} from "@umbra-privacy/sdk/burn";
import {
  getUserRegistrationProver,
  getETAIntoStealthPoolNoteCreatorProver,
  getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver,
} from "@umbra-privacy/sdk/zk-prover";
import { createU64 } from "@umbra-privacy/sdk/types";

/**
 * A/B test for the claim timeout.
 *
 * HYPOTHESIS: the claim only fails when the destination ETA has no balance yet, because
 * the SDK then picks the on-chain instruction ClaimIntoNewSharedBalance instead of
 * ClaimIntoExistingSharedBalance. The Umbra program exposes both
 * (CLAIM_INTO_NEW_SHARED_BALANCE_V / CLAIM_INTO_EXISTING_SHARED_BALANCE_V).
 *
 * Evidence that motivated it: after the failing run the AGENT's ETA read "shared" (it had
 * taken a deposit first) while the MERCHANT's read "uninitialized" (it never had one), and
 * the on-chain log for the stuck claim was literally "Instruction:
 * ClaimIntoNewSharedBalanceV18".
 *
 * VARIANT A (control)   register merchant, pay it a note, claim.       ETA uninitialized -> NEW
 * VARIANT B (treatment) register merchant, DEPOSIT into it, pay, claim. ETA shared      -> EXISTING
 *
 * If B claims and A does not, the NEW-balance path is the bug — and since production never
 * seeds a merchant ETA, EVERY merchant's first-ever payment would be affected.
 *
 * Run:  VARIANT=A npx tsx scripts/devnet-claim-ab.ts
 *       VARIANT=B npx tsx scripts/devnet-claim-ab.ts
 */

const RPC = process.env.HELIUS_RPC_URL!;
const INDEXER = process.env.UMBRA_INDEXER_URL!;
const RELAYER = process.env.UMBRA_RELAYER_URL!;
const MINT = process.env.STABLECOIN_MINT!;
const NETWORK = (process.env.UMBRA_NETWORK ?? "devnet") as "devnet" | "mainnet" | "localnet";
const SEED = process.env.UMBRA_AGENT_SEED_SECRET!;
const VARIANT = (process.env.VARIANT ?? "A").toUpperCase();
const TAG = process.env.AB_TAG ?? "ab";

const AGENT_DEPOSIT = 60_000_000n; // 60 dUSDC
const MERCHANT_SEED_DEPOSIT = 3_000_000n; // 3 dUSDC — only in variant B
const PAY = 20_000_000n; // 20 dUSDC
const SOL_FLOAT = Math.round(0.05 * LAMPORTS_PER_SOL);

const conn = new Connection(RPC, "confirmed");
const treasury = Keypair.fromSecretKey(
  new Uint8Array(JSON.parse(process.env.TREASURY_SECRET_KEY!)),
);
const mintPk = new PublicKey(MINT);
const usd = (m: bigint | null) => (m == null ? "(none)" : (Number(m) / 1e6).toFixed(6));

function derive(subject: "agent" | "merchant", id: string): Keypair {
  const mac = createHmac("sha256", SEED);
  mac.update(`umbra/v1/${subject}-signing-key|`);
  mac.update(id);
  return Keypair.fromSeed(mac.digest());
}

async function umbra(kp: Keypair) {
  const signer = await createSignerFromPrivateKeyBytes(kp.secretKey);
  return getUmbraClient({
    signer,
    network: NETWORK,
    rpcUrl: RPC,
    rpcSubscriptionsUrl:
      process.env.UMBRA_RPC_SUBSCRIPTIONS_URL ?? RPC.replace(/^https?:\/\//, "wss://"),
    indexerApiEndpoint: INDEXER,
  });
}

async function etaState(kp: Keypair) {
  const c = await umbra(kp);
  const r = await getEncryptedBalanceQuerierFunction({ client: c })([address(MINT)]);
  const e = r.get(address(MINT)) as { state: string; balance?: bigint } | undefined;
  return { state: e?.state ?? "(none)", balance: e?.state === "shared" ? e.balance! : null };
}

async function fundSol(to: PublicKey) {
  const bal = await conn.getBalance(to);
  if (bal >= SOL_FLOAT) return;
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: treasury.publicKey,
      toPubkey: to,
      lamports: SOL_FLOAT - bal,
    }),
  );
  await sendAndConfirmTransaction(conn, tx, [treasury]);
}

async function register(kp: Keypair, label: string) {
  const c = await umbra(kp);
  const reg = getUserRegistrationFunction({ client: c }, { zkProver: getUserRegistrationProver() });
  const t = Date.now();
  await reg();
  console.log(`  registered ${label} (${Date.now() - t}ms)`);
}

/** treasury -> subject ATA -> subject ETA. Leaves the ETA in "shared" state. */
async function depositInto(kp: Keypair, amount: bigint, label: string) {
  const ata = await getAssociatedTokenAddress(mintPk, kp.publicKey, false, TOKEN_PROGRAM_ID);
  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      treasury.publicKey, ata, kp.publicKey, mintPk, TOKEN_PROGRAM_ID,
    ),
    createTransferInstruction(
      await getAssociatedTokenAddress(mintPk, treasury.publicKey, false, TOKEN_PROGRAM_ID),
      ata, treasury.publicKey, amount, [], TOKEN_PROGRAM_ID,
    ),
  );
  await sendAndConfirmTransaction(conn, tx, [treasury]);

  const c = await umbra(kp);
  const dep = getATAIntoETADirectDepositorFunction({ client: c });
  const t = Date.now();
  const res = await dep(address(kp.publicKey.toBase58()), address(MINT), createU64({ value: amount }));
  console.log(
    `  deposited ${usd(amount)} into ${label} — status=${res.callback?.status ?? "(none)"} (${Date.now() - t}ms)`,
  );
}

async function main() {
  const agentId = `${TAG}-agent-${VARIANT}`;
  const merchantId = `${TAG}-merchant-${VARIANT}`;
  const agent = derive("agent", agentId);
  const merchant = derive("merchant", merchantId);

  console.log(`======== CLAIM A/B — VARIANT ${VARIANT} ========`);
  console.log(VARIANT === "B"
    ? "treatment: merchant ETA is INITIALISED before the claim (expect EXISTING-balance path)"
    : "control:   merchant ETA is UNINITIALISED before the claim (expect NEW-balance path)");
  console.log(`agent    ${agent.publicKey.toBase58()}  (${agentId})`);
  console.log(`merchant ${merchant.publicKey.toBase58()}  (${merchantId})\n`);

  await fundSol(agent.publicKey);
  await fundSol(merchant.publicKey);
  await register(agent, "agent");
  await register(merchant, "merchant");

  await depositInto(agent, AGENT_DEPOSIT, "agent");
  if (VARIANT === "B") {
    await depositInto(merchant, MERCHANT_SEED_DEPOSIT, "merchant  <-- THE VARIABLE UNDER TEST");
  }

  const before = await etaState(merchant);
  console.log(`\n  merchant ETA BEFORE claim: state=${before.state} balance=${usd(before.balance)}`);
  console.log(`  => SDK should choose the ${before.state === "shared" ? "EXISTING" : "NEW"}-balance claim instruction`);

  // agent pays the merchant a mixer note
  const ac = await umbra(agent);
  const createNote = getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction(
    { client: ac },
    { zkProver: getETAIntoStealthPoolNoteCreatorProver() },
  );
  let t = Date.now();
  const payRes = await createNote({
    destinationAddress: address(merchant.publicKey.toBase58()),
    mint: address(MINT),
    amount: createU64({ value: PAY }),
  });
  console.log(`\n  paid ${usd(PAY)} — status=${payRes.callback?.status ?? "(none)"} (${Date.now() - t}ms)`);

  // merchant claims
  const mc = await umbra(merchant);
  if (!mc.fetchBatchMerkleProof) throw new Error("indexer unreachable");
  const relayer = getUmbraRelayer({ apiEndpoint: RELAYER });
  const burn = getReceiverBurnableStealthPoolNoteIntoETABurnerFunction(
    { client: mc },
    {
      fetchBatchMerkleProof: mc.fetchBatchMerkleProof,
      zkProver: getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver(),
      relayer: {
        submitBurn: relayer.submitClaim,
        pollBurnStatus: relayer.pollClaimStatus,
        getRelayerAddress: relayer.getRelayerAddress,
      },
    },
  );

  let notes: unknown[] = [];
  for (let i = 0; i < 10 && notes.length === 0; i++) {
    const s = await getBurnableStealthPoolNoteScannerFunction({ client: mc })();
    notes = (s.etaToStealthPoolReceiverBurnable ?? []).map((n) => ({ ...n, kind: "receiver-burnable" as const }));
    if (notes.length === 0) await new Promise((r) => setTimeout(r, 5000));
  }
  console.log(`  claimable notes: ${notes.length}`);

  t = Date.now();
  let claimOutcome = "(none)";
  try {
    const res = await burn(notes as never);
    for (const b of res.batches.values()) {
      claimOutcome = `${b.status}${b.failureReason ? ` reason=${b.failureReason}` : ""}`;
    }
  } catch (e) {
    claimOutcome = `THREW: ${(e as Error).message.slice(0, 180)}`;
  }
  console.log(`  claim outcome: ${claimOutcome} (${Date.now() - t}ms)`);

  const after = await etaState(merchant);
  console.log(`\n  merchant ETA AFTER claim: state=${after.state} balance=${usd(after.balance)}`);

  const gained =
    after.state === "shared" && (after.balance ?? 0n) > (before.balance ?? 0n);
  console.log(
    `\n  RESULT VARIANT ${VARIANT}: ${gained ? "✅ CLAIM LANDED" : "❌ CLAIM DID NOT LAND"}`,
  );
}

main().catch((e) => {
  console.error("AB FAILED:", e);
  process.exit(1);
});

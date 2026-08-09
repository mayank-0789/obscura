import "dotenv/config";
import { createHmac, randomUUID } from "node:crypto";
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
import { getETAIntoSelfBurnableStealthPoolNoteCreatorFunction } from "@umbra-privacy/sdk/deposit";
import { getClaimSelfClaimableUtxoIntoPublicBalanceProver } from "@umbra-privacy/sdk/zk-prover";
import { getSelfBurnableStealthPoolNoteIntoATABurnerFunction } from "@umbra-privacy/sdk/burn";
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

// End-to-end devnet money-flow probe (no UI, no DB, no Redis) — drives the real
// Umbra ops exactly like lib/umbra.ts and measures the actual dUSDC + SOL deltas at
// each boundary, so we get MEASURED fees + gas, not guesses.

const RPC = process.env.HELIUS_RPC_URL!;
const NETWORK = (process.env.UMBRA_NETWORK ?? "devnet") as
  | "devnet"
  | "mainnet"
  | "localnet";
const MINT = process.env.STABLECOIN_MINT!;
const DECIMALS = Number(process.env.STABLECOIN_DECIMALS ?? "6");
const INDEXER = process.env.UMBRA_INDEXER_URL;
const RELAYER = process.env.UMBRA_RELAYER_URL!;
const WSS =
  process.env.UMBRA_RPC_SUBSCRIPTIONS_URL ||
  RPC.replace(/^https?:\/\//, "wss://");

const DEPOSIT = 100_000_000n; // 100 dUSDC (6-dec)
const PAY = 50_000_000n; // 50 dUSDC
const WITHDRAW = 40_000_000n; // 40 dUSDC (leaves headroom over the ~0.35% fee)
const SOL_FLOAT = Math.round(0.05 * LAMPORTS_PER_SOL);

const conn = new Connection(RPC, "confirmed");
const treasury = Keypair.fromSecretKey(
  new Uint8Array(JSON.parse(process.env.TREASURY_SECRET_KEY!)),
);
const mintPk = new PublicKey(MINT);

const usd = (m: bigint | null) =>
  m == null ? "(unreadable)" : (Number(m) / 10 ** DECIMALS).toFixed(DECIMALS);
const sol = (l: number) => (l / LAMPORTS_PER_SOL).toFixed(6);

function derive(kind: "agent" | "merchant", id: string): Keypair {
  const mac = createHmac("sha256", process.env.UMBRA_AGENT_SEED_SECRET!);
  mac.update(`umbra/v1/${kind}-signing-key|`);
  mac.update(id);
  return Keypair.fromSeed(mac.digest());
}

async function client(kp: Keypair) {
  const signer = await createSignerFromPrivateKeyBytes(kp.secretKey);
  return getUmbraClient({
    signer,
    network: NETWORK,
    rpcUrl: RPC,
    rpcSubscriptionsUrl: WSS,
    indexerApiEndpoint: INDEXER,
  });
}

async function etaBalance(kp: Keypair): Promise<bigint | null> {
  const c = await client(kp);
  const q = getEncryptedBalanceQuerierFunction({ client: c });
  const m = address(MINT);
  const r = await q([m]);
  const e = r.get(m);
  return e && e.state === "shared" ? BigInt(e.balance) : null;
}

async function ataBalance(owner: PublicKey): Promise<bigint> {
  const ata = await getAssociatedTokenAddress(
    mintPk,
    owner,
    false,
    TOKEN_PROGRAM_ID,
  );
  try {
    const r = await conn.getTokenAccountBalance(ata);
    return BigInt(r.value.amount);
  } catch {
    return 0n;
  }
}

async function fundSol(to: PublicKey, label: string) {
  const bal = await conn.getBalance(to);
  if (bal >= SOL_FLOAT) return;
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: treasury.publicKey,
      toPubkey: to,
      lamports: SOL_FLOAT - bal,
    }),
  );
  const sig = await sendAndConfirmTransaction(conn, tx, [treasury]);
  console.log(`  funded ${label} SOL → 0.05  (${sig.slice(0, 16)}…)`);
}

async function register(kp: Keypair, label: string) {
  const c = await client(kp);
  const reg = getUserRegistrationFunction(
    { client: c },
    { zkProver: getUserRegistrationProver() },
  );
  const t = Date.now();
  const sigs = await reg({ confidential: true, anonymous: true });
  console.log(
    `  registered ${label} (${Date.now() - t}ms, ${sigs.length} tx, idempotent if already)`,
  );
}

function row(label: string, v: string) {
  console.log(`    ${label.padEnd(34)} ${v}`);
}

async function main() {
  // Stable ids make a failed run re-inspectable: randomUUID() throws the identity away,
  // so when a step fails you can never query the account again to see what state it is in.
  const agentId = process.env.PROBE_AGENT_ID ?? randomUUID();
  const merchantId = process.env.PROBE_MERCHANT_ID ?? randomUUID();
  const agent = derive("agent", agentId);
  const merchant = derive("merchant", merchantId);
  const payout = Keypair.generate(); // fresh cash-out destination

  console.log("============ OBSCURA DEVNET PROBE ============");
  console.log(`mint ${MINT} (${DECIMALS}-dec)  network ${NETWORK}`);
  console.log(`agent    ${agent.publicKey.toBase58()}`);
  console.log(`merchant ${merchant.publicKey.toBase58()}`);
  console.log(`payout   ${payout.publicKey.toBase58()}`);

  // ---- Provision ----
  console.log("\n[provision] fund SOL + register agent & merchant");
  await fundSol(agent.publicKey, "agent");
  await fundSol(merchant.publicKey, "merchant");
  await register(agent, "agent");
  await register(merchant, "merchant");

  // ============ DEPOSIT (top-up) ============
  console.log(`\n[1/4 DEPOSIT] treasury → agent ATA → agent ETA  (${usd(DEPOSIT)})`);
  const agentAta = await getAssociatedTokenAddress(
    mintPk,
    agent.publicKey,
    false,
    TOKEN_PROGRAM_ID,
  );
  // treasury → agent ATA (plain SPL transfer; sender pays gas)
  const tIn = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      treasury.publicKey,
      agentAta,
      agent.publicKey,
      mintPk,
      TOKEN_PROGRAM_ID,
    ),
    createTransferInstruction(
      await getAssociatedTokenAddress(mintPk, treasury.publicKey, false, TOKEN_PROGRAM_ID),
      agentAta,
      treasury.publicKey,
      DEPOSIT,
      [],
      TOKEN_PROGRAM_ID,
    ),
  );
  await sendAndConfirmTransaction(conn, tIn, [treasury]);
  const ataAfterTransfer = await ataBalance(agent.publicKey);
  row("agent ATA after transfer", usd(ataAfterTransfer));

  // sweep ATA → ETA (agent self-deposits; agent pays gas)
  const agentSolBeforeSweep = await conn.getBalance(agent.publicKey);
  const ac = await client(agent);
  const deposit = getATAIntoETADirectDepositorFunction({ client: ac });
  let t = Date.now();
  const depRes = await deposit(
    address(agent.publicKey.toBase58()),
    address(MINT),
    createU64({ value: DEPOSIT }),
  );
  const agentSolAfterSweep = await conn.getBalance(agent.publicKey);
  const etaAfterDeposit = await etaBalance(agent);
  row("sweep callbackStatus", String(depRes.callback?.status ?? "(none)"));
  row("sweep took", `${Date.now() - t}ms`);
  row("agent ETA after deposit", usd(etaAfterDeposit));
  row("→ DEPOSIT FEE (dUSDC)", usd(DEPOSIT - (etaAfterDeposit ?? 0n)));
  row("→ sweep gas (SOL)", sol(agentSolBeforeSweep - agentSolAfterSweep));

  // ============ PAY (spend) ============
  console.log(`\n[2/4 PAY] agent ETA → merchant note  (${usd(PAY)})`);
  const etaBeforePay = await etaBalance(agent);
  const agentSolBeforePay = await conn.getBalance(agent.publicKey);
  const createNote = getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction(
    { client: ac },
    { zkProver: getETAIntoStealthPoolNoteCreatorProver() },
  );
  t = Date.now();
  const payRes = await createNote({
    amount: createU64({ value: PAY }),
    destinationAddress: address(merchant.publicKey.toBase58()),
    mint: address(MINT),
  });
  const etaAfterPay = await etaBalance(agent);
  const agentSolAfterPay = await conn.getBalance(agent.publicKey);
  row("pay callbackStatus", String(payRes.callback?.status ?? "(none)"));
  row("pay took", `${Date.now() - t}ms`);
  row("agent ETA after pay", usd(etaAfterPay));
  row(
    "→ agent debited (dUSDC)",
    usd((etaBeforePay ?? 0n) - (etaAfterPay ?? 0n)),
  );
  row("→ SPEND FEE = debited − paid", usd((etaBeforePay ?? 0n) - (etaAfterPay ?? 0n) - PAY));
  row("→ pay gas (SOL)", sol(agentSolBeforePay - agentSolAfterPay));

  // ============ CLAIM ============
  console.log(`\n[3/4 CLAIM] merchant burns note → merchant ETA`);
  const merchantSolBeforeClaim = await conn.getBalance(merchant.publicKey);
  const mc = await client(merchant);
  const scan = getBurnableStealthPoolNoteScannerFunction({ client: mc });
  const scanResult = await scan();
  const notes = scanResult.etaToStealthPoolReceiverBurnable.map((n: unknown) => ({
    ...(n as object),
    kind: "receiver-burnable" as const,
  }));
  row("burnable notes found", String(notes.length));
  if (notes.length > 0 && mc.fetchBatchMerkleProof) {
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
    t = Date.now();
    const burnRes = await burn(notes as never);
    const batches = [...burnRes.batches.values()];
    row("claim took", `${Date.now() - t}ms`);
    row("claim batches", batches.map((b) => b.status).join(","));
  }
  const merchantEtaAfterClaim = await etaBalance(merchant);
  const merchantSolAfterClaim = await conn.getBalance(merchant.publicKey);
  row("merchant ETA after claim", usd(merchantEtaAfterClaim));
  row("→ CLAIM FEE = paid − claimed", usd(PAY - (merchantEtaAfterClaim ?? 0n)));
  row("→ merchant claim gas (SOL)", sol(merchantSolBeforeClaim - merchantSolAfterClaim) + " (≈0 = relayer-paid)");

  // ============ WITHDRAW (cash-out) ============
  console.log(`\n[4/4 WITHDRAW] merchant ETA → payout ATA  (${usd(WITHDRAW)})`);
  // ensure the payout dUSDC ATA exists (treasury pays rent), like ensureDestinationAta
  const payoutAta = await getAssociatedTokenAddress(mintPk, payout.publicKey, false, TOKEN_PROGRAM_ID);
  await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(
        treasury.publicKey, payoutAta, payout.publicKey, mintPk, TOKEN_PROGRAM_ID,
      ),
    ),
    [treasury],
  );
  const merchantEtaBeforeWd = await etaBalance(merchant);
  const merchantSolBeforeWd = await conn.getBalance(merchant.publicKey);

  // STEP A: ETA → self-burnable note → scan → burn into the merchant's OWN ATA.
  //
  // This mirrors lib/umbra.ts:withdrawEtaIntoOwnAtaViaNote, which is what
  // app/api/merchants/me/cashout actually calls. This probe used to call
  // getETAIntoATAWithdrawerFunction directly — a path production ABANDONED on
  // 2026-06-29 (commit 73121e0) because it "finalizes as an Arcium ClaimFailure on
  // devnet rc.6 and never debits". The probe was last touched 2026-06-26 and was never
  // brought along, so for six weeks it reported a red herring (#19004) that had nothing
  // to do with the product. Keep this in step with production.
  const wdCreateNote = getETAIntoSelfBurnableStealthPoolNoteCreatorFunction(
    { client: mc },
    { zkProver: getETAIntoStealthPoolNoteCreatorProver() },
  );
  const wdRes = await wdCreateNote({
    amount: createU64({ value: WITHDRAW }),
    destinationAddress: address(merchant.publicKey.toBase58()),
    mint: address(MINT),
  });
  // A2) scan for that self-note (indexer lag → retry), A3) burn it into the OWN ATA.
  const wdScan = getBurnableStealthPoolNoteScannerFunction({ client: mc });
  let selfNotes: unknown[] = [];
  for (let i = 0; i < 12 && selfNotes.length === 0; i++) {
    const sc = await wdScan();
    selfNotes = (sc.etaToStealthPoolSelfBurnable ?? []).map((n) => ({
      ...n,
      kind: "self-burnable" as const,
    }));
    if (selfNotes.length === 0) await new Promise((r) => setTimeout(r, 5_000));
  }
  row("step-A self-notes found", String(selfNotes.length));
  if (selfNotes.length > 0) {
    if (!mc.fetchBatchMerkleProof) throw new Error("indexer unreachable");
    const wdRelayer = getUmbraRelayer({ apiEndpoint: RELAYER });
    const burnToAta = getSelfBurnableStealthPoolNoteIntoATABurnerFunction(
      { client: mc },
      {
        fetchBatchMerkleProof: mc.fetchBatchMerkleProof,
        zkProver: getClaimSelfClaimableUtxoIntoPublicBalanceProver(),
        relayer: {
          submitBurn: wdRelayer.submitClaim,
          pollBurnStatus: wdRelayer.pollClaimStatus,
          getRelayerAddress: wdRelayer.getRelayerAddress,
        },
      },
    );
    for (const note of selfNotes) {
      const r = await burnToAta([note] as never);
      for (const b of r.batches.values()) {
        row("step-A burn status", `${b.status}${b.failureReason ? ` (${b.failureReason})` : ""}`);
      }
    }
  }

  const merchantAta = await getAssociatedTokenAddress(mintPk, merchant.publicKey, false, TOKEN_PROGRAM_ID);
  const ownAtaAfterA = await ataBalance(merchant.publicKey);
  const merchantEtaAfterWd = await etaBalance(merchant);
  row("step-A callbackStatus", String(wdRes.callback?.status ?? "(none)"));
  row("step-A took", `${Date.now() - t}ms`);
  row("merchant OWN ATA after A", usd(ownAtaAfterA));
  row("→ merchant ETA debited (gross)", usd((merchantEtaBeforeWd ?? 0n) - (merchantEtaAfterWd ?? 0n)));
  row("→ WITHDRAW FEE = debited − ownATA", usd((merchantEtaBeforeWd ?? 0n) - (merchantEtaAfterWd ?? 0n) - ownAtaAfterA));

  // STEP B: merchant-signed SPL sweep own ATA → payout wallet (delivers to the real wallet).
  t = Date.now();
  const sigB = await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      createTransferInstruction(merchantAta, payoutAta, merchant.publicKey, ownAtaAfterA, [], TOKEN_PROGRAM_ID),
    ),
    [merchant],
  );
  const payoutReceived = await ataBalance(payout.publicKey);
  const ownAtaAfterB = await ataBalance(merchant.publicKey);
  const merchantSolAfterWd = await conn.getBalance(merchant.publicKey);
  row("step-B sweep sig", sigB.slice(0, 20) + "…");
  row("step-B took", `${Date.now() - t}ms`);
  row("payout ATA received", usd(payoutReceived));
  row("merchant OWN ATA after B", usd(ownAtaAfterB));
  row("→ withdraw gas (SOL, A+B)", sol(merchantSolBeforeWd - merchantSolAfterWd));
  row(
    "→ RESULT",
    payoutReceived === ownAtaAfterA && payoutReceived > 0n
      ? "PASS — payout wallet received the full withdrawn amount"
      : "CHECK — payout != own-ATA-after-A",
  );

  console.log("\n============ DONE ============");
  process.exit(0);
}

main().catch((e) => {
  console.error("PROBE FAILED:", e);
  process.exit(1);
});

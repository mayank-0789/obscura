import "dotenv/config";
import { createHmac } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { address } from "@solana/kit";
import { createSignerFromPrivateKeyBytes, getUmbraClient } from "@umbra-privacy/sdk";
import { getTransferorFunction } from "@umbra-privacy/sdk/transfer";
import { getEncryptedBalanceQuerierFunction } from "@umbra-privacy/sdk/query";
import { createU64 } from "@umbra-privacy/sdk/types";

/**
 * Does DIRECT ETA -> ETA transfer still work while claims are dead?
 *
 * Our payment flow is agent -> stealth-pool note -> merchant CLAIMS it into their ETA. The
 * claim leg has been unanswered by Arcium since 2026-07-29, so merchants cannot receive.
 *
 * A direct transfer is a different instruction family entirely —
 * TRANSFER_FROM_SHARED_BALANCE_TO_{NEW,EXISTING}_SHARED_BALANCE_V rather than
 * ClaimInto*SharedBalance — so it may be unaffected. If it works it is a viable fallback:
 * money keeps moving and amounts stay encrypted.
 *
 * The cost is the reason we did not choose it originally: a direct transfer names both
 * accounts in one instruction, so the payer<->payee LINK becomes visible on-chain. Amounts
 * stay hidden; who-paid-whom does not. That is a real privacy regression and must be a
 * deliberate, reversible choice — not a silent default.
 */

const RPC = process.env.HELIUS_RPC_URL!;
const INDEXER = process.env.UMBRA_INDEXER_URL!;
const MINT = process.env.STABLECOIN_MINT!;
const NETWORK = (process.env.UMBRA_NETWORK ?? "devnet") as "devnet" | "mainnet" | "localnet";
const SEED = process.env.UMBRA_AGENT_SEED_SECRET!;
const AGENT_ID = process.env.PROBE_AGENT_ID!;
const MERCHANT_ID = process.env.PROBE_MERCHANT_ID!;
const AMOUNT = BigInt(process.env.TRANSFER_MICROS ?? "3000000");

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

async function eta(kp: Keypair) {
  const c = await umbra(kp);
  const r = await getEncryptedBalanceQuerierFunction({ client: c })([address(MINT)]);
  const e = r.get(address(MINT)) as { state: string; balance?: bigint } | undefined;
  return { state: e?.state ?? "(none)", balance: e?.state === "shared" ? e.balance! : null };
}

async function main() {
  const agent = derive("agent", AGENT_ID);
  const merchant = derive("merchant", MERCHANT_ID);
  console.log("======== DIRECT ETA -> ETA TRANSFER PROBE ========");
  console.log(`agent    ${agent.publicKey.toBase58()}`);
  console.log(`merchant ${merchant.publicKey.toBase58()}`);

  const a0 = await eta(agent);
  const m0 = await eta(merchant);
  console.log(`\n  agent    BEFORE  state=${a0.state} balance=${usd(a0.balance)}`);
  console.log(`  merchant BEFORE  state=${m0.state} balance=${usd(m0.balance)}`);
  if (a0.state !== "shared" || (a0.balance ?? 0n) < AMOUNT) {
    throw new Error(`agent needs a shared balance of at least ${usd(AMOUNT)}`);
  }

  const client = await umbra(agent);
  const transfer = getTransferorFunction({ client });
  const t0 = Date.now();
  let outcome = "(none)";
  try {
    const res = await transfer({
      receiverAddress: address(merchant.publicKey.toBase58()),
      mint: address(MINT),
      transferAmount: createU64({ value: AMOUNT }),
    });
    outcome = JSON.stringify(res, (k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 300);
  } catch (e) {
    outcome = `THREW — ${(e as Error).message.slice(0, 240)}`;
  }
  console.log(`\n  transfer ${usd(AMOUNT)} -> outcome after ${Date.now() - t0}ms:`);
  console.log(`  ${outcome}`);

  const a1 = await eta(agent);
  const m1 = await eta(merchant);
  console.log(`\n  agent    AFTER   state=${a1.state} balance=${usd(a1.balance)}`);
  console.log(`  merchant AFTER   state=${m1.state} balance=${usd(m1.balance)}`);

  const credited = (m1.balance ?? 0n) > (m0.balance ?? 0n);
  console.log(
    `\n  RESULT: ${credited ? "✅ DIRECT TRANSFER WORKS — viable fallback while claims are down" : "❌ direct transfer did NOT credit the merchant"}`,
  );
}

main().catch((e) => {
  console.error("TRANSFER PROBE FAILED:", e);
  process.exit(1);
});

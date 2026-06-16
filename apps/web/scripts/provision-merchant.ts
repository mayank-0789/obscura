import "dotenv/config";
import { randomUUID, createHmac } from "node:crypto";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createSignerFromPrivateKeyBytes, getUmbraClient } from "@umbra-privacy/sdk";
import { getUserRegistrationFunction } from "@umbra-privacy/sdk/registration";
import { getUserRegistrationProver } from "@umbra-privacy/sdk/zk-prover";

// Provision a fresh v5-registered merchant and insert its DB row so the claim
// daemon will process it. Mirrors lib/merchants.ts provisionMerchant + lib/umbra
// registration, standalone (no "server-only" constraint).
//   pnpm --filter web exec tsx scripts/provision-merchant.ts <ownerUserId>
function deriveMerchantKeypair(merchantId: string): Keypair {
  const mac = createHmac("sha256", process.env.UMBRA_AGENT_SEED_SECRET!);
  mac.update("umbra/v1/merchant-signing-key|");
  mac.update(merchantId);
  return Keypair.fromSeed(mac.digest());
}

async function main() {
  const ownerUserId = process.argv[2];
  if (!ownerUserId) throw new Error("usage: tsx scripts/provision-merchant.ts <ownerUserId>");

  const rpcUrl = process.env.HELIUS_RPC_URL!;
  const network = (process.env.UMBRA_NETWORK ?? "devnet") as "devnet" | "mainnet" | "localnet";
  const indexerApiEndpoint = process.env.UMBRA_INDEXER_URL;
  const rpcSubscriptionsUrl =
    process.env.UMBRA_RPC_SUBSCRIPTIONS_URL ?? rpcUrl.replace(/^https?:\/\//, "wss://");

  const merchantId = randomUUID();
  const merchant = deriveMerchantKeypair(merchantId);
  const eta = merchant.publicKey.toBase58();
  console.log(`new merchant id   ${merchantId}`);
  console.log(`merchant ETA      ${eta}`);
  console.log(`owner user        ${ownerUserId}`);

  // Fund ~0.05 SOL for the merchant's registration transaction fees.
  const conn = new Connection(rpcUrl, "confirmed");
  const treasury = Keypair.fromSecretKey(new Uint8Array(JSON.parse(process.env.TREASURY_SECRET_KEY!)));
  const target = Math.round(0.05 * LAMPORTS_PER_SOL);
  const bal = await conn.getBalance(merchant.publicKey);
  if (bal < target) {
    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: treasury.publicKey, toPubkey: merchant.publicKey, lamports: target - bal }),
    );
    const sig = await sendAndConfirmTransaction(conn, tx, [treasury]);
    console.log(`funded SOL sig    ${sig}`);
  }

  // Register on Umbra under the current (v5) scheme.
  const signer = await createSignerFromPrivateKeyBytes(merchant.secretKey);
  const client = await getUmbraClient({ signer, network, rpcUrl, rpcSubscriptionsUrl, indexerApiEndpoint });
  const register = getUserRegistrationFunction({ client }, { zkProver: getUserRegistrationProver() });
  const started = Date.now();
  const sigs = await register({ confidential: true, anonymous: true });
  console.log(`registered v5 in ${Date.now() - started}ms, txs=${sigs.length}`);

  // DB row is inserted by a separate step (postgres resolves from repo root).
  console.log(`\n==> MERCHANT_ID=${merchantId}`);
  console.log(`==> MERCHANT_ETA=${eta}`);
  console.log(`==> OWNER_USER_ID=${ownerUserId}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

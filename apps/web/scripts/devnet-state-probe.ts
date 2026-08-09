import "dotenv/config";
import { createHmac } from "node:crypto";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { address } from "@solana/kit";
import { createSignerFromPrivateKeyBytes, getUmbraClient } from "@umbra-privacy/sdk";
import { getEncryptedBalanceQuerierFunction } from "@umbra-privacy/sdk/query";
import { getBurnableStealthPoolNoteScannerFunction } from "@umbra-privacy/sdk/burn";

/**
 * Diagnostic for the withdraw failure (Umbra program error #19004).
 *
 * The main probe prints "(unreadable)" for a balance, but that collapses FOUR different
 * states — non_existent, uninitialized, mxe, shared — so it cannot distinguish
 * "the claim never landed" from "the claim landed in MXE mode and needs converting".
 * This prints the raw state instead.
 *
 * Uses FIXED ids (not randomUUID) so the same accounts can be re-inspected across runs.
 */

const RPC = process.env.HELIUS_RPC_URL!;
const INDEXER = process.env.UMBRA_INDEXER_URL;
const MINT = address(process.env.STABLECOIN_MINT!);
const NETWORK = (process.env.UMBRA_NETWORK ?? "devnet") as "devnet" | "mainnet" | "localnet";
const SEED = process.env.UMBRA_AGENT_SEED_SECRET!;

// Stable, so re-runs inspect the SAME accounts.
const AGENT_ID = process.env.PROBE_AGENT_ID ?? "state-probe-agent-001";
const MERCHANT_ID = process.env.PROBE_MERCHANT_ID ?? "state-probe-merchant-001";

function derive(subject: "agent" | "merchant", id: string): Keypair {
  const mac = createHmac("sha256", SEED);
  mac.update(`umbra/v1/${subject}-signing-key|`);
  mac.update(id);
  return Keypair.fromSeed(mac.digest());
}

async function clientFor(kp: Keypair) {
  const signer = await createSignerFromPrivateKeyBytes(kp.secretKey);
  return getUmbraClient({
    signer,
    network: NETWORK,
    rpcUrl: RPC,
    rpcSubscriptionsUrl:
      process.env.UMBRA_RPC_SUBSCRIPTIONS_URL ?? RPC.replace(/^https?:\/\//, "wss://"),
    ...(INDEXER ? { indexerApiEndpoint: INDEXER } : {}),
  });
}

async function report(label: string, kp: Keypair) {
  const conn = new Connection(RPC, "confirmed");
  const sol = await conn.getBalance(kp.publicKey);
  const client = await clientFor(kp);

  const result = await getEncryptedBalanceQuerierFunction({ client })([MINT]);
  const entry = result.get(MINT) as { state: string; balance?: bigint } | undefined;

  console.log(`\n── ${label} ── ${kp.publicKey.toBase58()}`);
  console.log(`   SOL              ${(sol / 1e9).toFixed(6)}`);
  console.log(`   ETA state        ${entry?.state ?? "(no entry)"}`);
  if (entry?.state === "shared") {
    console.log(`   ETA balance      ${(Number(entry.balance) / 1e6).toFixed(6)} dUSDC`);
  } else {
    // THIS is the distinction the main probe loses.
    console.log(
      `   ETA balance      NOT CLIENT-READABLE — state "${entry?.state}" is not "shared".`,
    );
    if (entry?.state === "mxe") {
      console.log(
        `   ⚠ MXE mode: the balance exists but is under Arcium MPC encryption.`,
      );
      console.log(
        `     It must be converted to shared encryption before it can be read or spent.`,
      );
      console.log(
        `     See @umbra-privacy/sdk/conversion → prepareConvertToShared / ` +
          `getNetworkEncryptionToSharedEncryptionConverterFunction`,
      );
      console.log(
        `     We never call this anywhere — and lib/umbra.ts:379 returns null here,`,
      );
      console.log(`     so a merchant WITH funds is shown as having none.`);
    }
  }

  try {
    const scan = await getBurnableStealthPoolNoteScannerFunction({ client })();
    console.log(
      `   unclaimed notes  self=${scan.etaToStealthPoolSelfBurnable?.length ?? 0} ` +
        `receiver=${scan.etaToStealthPoolReceiverBurnable?.length ?? 0}`,
    );
  } catch (e) {
    console.log(`   scan failed      ${(e as Error).message.slice(0, 120)}`);
  }
}

async function main() {
  console.log("======== UMBRA ACCOUNT STATE PROBE ========");
  console.log(`network ${NETWORK}  mint ${MINT}`);
  console.log(`indexer ${INDEXER ?? "(unset)"}`);
  console.log(`\nBalance states the SDK can return:`);
  console.log(`  non_existent  — no account`);
  console.log(`  uninitialized — account exists, not initialized`);
  console.log(`  mxe           — funds under MPC encryption, NOT readable client-side`);
  console.log(`  shared        — readable, has a decrypted balance`);

  await report("AGENT", derive("agent", AGENT_ID));
  await report("MERCHANT", derive("merchant", MERCHANT_ID));

  // Also inspect whatever address is passed on argv, e.g. the merchant from a prior run
  // whose id we no longer have (the main probe uses randomUUID).
  const extra = process.argv[2];
  if (extra) {
    console.log(
      `\n── EXTERNAL ${extra} ──\n   (public on-chain state only; no key, so no decryption)`,
    );
    const conn = new Connection(RPC, "confirmed");
    const info = await conn.getAccountInfo(new PublicKey(extra));
    console.log(`   account exists   ${Boolean(info)}`);
    console.log(`   SOL              ${((await conn.getBalance(new PublicKey(extra))) / 1e9).toFixed(6)}`);
  }
}

main().catch((e) => {
  console.error("STATE PROBE FAILED:", e);
  process.exit(1);
});

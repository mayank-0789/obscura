import "dotenv/config";
import { createHmac } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { address } from "@solana/kit";
import {
  createSignerFromPrivateKeyBytes,
  getUmbraClient,
  getUmbraRelayer,
} from "@umbra-privacy/sdk";
import {
  getBurnableStealthPoolNoteScannerFunction,
  getReceiverBurnableStealthPoolNoteIntoETABurnerFunction,
} from "@umbra-privacy/sdk/burn";
import { getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver } from "@umbra-privacy/sdk/zk-prover";
import { getEncryptedBalanceQuerierFunction } from "@umbra-privacy/sdk/query";

/**
 * Does a timed-out claim succeed on RETRY?
 *
 * This matters because devnet-probe.ts runs the claim ONCE and reports a timeout as a
 * hard failure — but production never does that. `api/cron/claim-daemon` burns one note
 * per call, logs a non-completed batch as a warning, and leaves the note unclaimed so the
 * NEXT cron tick re-scans and re-burns it. So a single timeout is expected-and-recovered
 * in production and fatal only in the probe.
 *
 * This replicates the daemon's exact burn setup (one note per call, same deps) and
 * retries, printing the balance state before and after.
 */

const RPC = process.env.HELIUS_RPC_URL!;
const INDEXER = process.env.UMBRA_INDEXER_URL!;
const RELAYER = process.env.UMBRA_RELAYER_URL!;
const MINT = address(process.env.STABLECOIN_MINT!);
const NETWORK = (process.env.UMBRA_NETWORK ?? "devnet") as "devnet" | "mainnet" | "localnet";
const SEED = process.env.UMBRA_AGENT_SEED_SECRET!;
const MERCHANT_ID = process.env.PROBE_MERCHANT_ID!;
const ATTEMPTS = Number(process.env.CLAIM_ATTEMPTS ?? 3);

function derive(subject: "agent" | "merchant", id: string): Keypair {
  const mac = createHmac("sha256", SEED);
  mac.update(`umbra/v1/${subject}-signing-key|`);
  mac.update(id);
  return Keypair.fromSeed(mac.digest());
}

async function main() {
  if (!MERCHANT_ID) throw new Error("PROBE_MERCHANT_ID required");
  const kp = derive("merchant", MERCHANT_ID);
  console.log(`merchant ${MERCHANT_ID}`);
  console.log(`address  ${kp.publicKey.toBase58()}\n`);

  const signer = await createSignerFromPrivateKeyBytes(kp.secretKey);
  const client = await getUmbraClient({
    signer,
    network: NETWORK,
    rpcUrl: RPC,
    rpcSubscriptionsUrl:
      process.env.UMBRA_RPC_SUBSCRIPTIONS_URL ?? RPC.replace(/^https?:\/\//, "wss://"),
    indexerApiEndpoint: INDEXER,
  });

  const readState = async (label: string) => {
    const r = await getEncryptedBalanceQuerierFunction({ client })([MINT]);
    const e = r.get(MINT) as { state: string; balance?: bigint } | undefined;
    const bal =
      e?.state === "shared" ? `${(Number(e.balance) / 1e6).toFixed(6)} dUSDC` : "—";
    console.log(`  ${label.padEnd(18)} state=${e?.state ?? "?"}  balance=${bal}`);
    return e?.state;
  };

  if (!client.fetchBatchMerkleProof) {
    throw new Error("client missing fetchBatchMerkleProof — indexer unreachable?");
  }
  const relayer = getUmbraRelayer({ apiEndpoint: RELAYER });
  const burn = getReceiverBurnableStealthPoolNoteIntoETABurnerFunction(
    { client },
    {
      fetchBatchMerkleProof: client.fetchBatchMerkleProof,
      zkProver: getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver(),
      relayer: {
        submitBurn: relayer.submitClaim,
        pollBurnStatus: relayer.pollClaimStatus,
        getRelayerAddress: relayer.getRelayerAddress,
      },
    },
  );

  await readState("BEFORE");

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const scan = await getBurnableStealthPoolNoteScannerFunction({ client })();
    const notes = (scan.etaToStealthPoolReceiverBurnable ?? []).map((n) => ({
      ...n,
      kind: "receiver-burnable" as const,
    }));
    console.log(`\n── attempt ${attempt}/${ATTEMPTS} — ${notes.length} claimable note(s)`);
    if (notes.length === 0) {
      console.log("   nothing left to claim");
      break;
    }

    // Exactly production's shape: ONE note per burn call.
    for (const note of notes) {
      const t0 = Date.now();
      try {
        const result = await burn([note]);
        for (const batch of result.batches.values()) {
          console.log(
            `   batch ${String(batch.requestId).slice(0, 12)} status=${batch.status} ` +
              `reason=${batch.failureReason ?? "(none)"} took=${Date.now() - t0}ms`,
          );
        }
      } catch (e) {
        console.log(
          `   burn threw after ${Date.now() - t0}ms: ${(e as Error).message.slice(0, 160)}`,
        );
      }
    }

    const state = await readState(`AFTER attempt ${attempt}`);
    if (state === "shared") {
      console.log("\n✅ CLAIM LANDED ON RETRY — a single timeout is recoverable.");
      console.log("   Production's claim-daemon would have self-healed on its next tick.");
      return;
    }
  }

  console.log("\n❌ still not claimed after all attempts — not a transient timeout.");
}

main().catch((e) => {
  console.error("RETRY PROBE FAILED:", e);
  process.exit(1);
});

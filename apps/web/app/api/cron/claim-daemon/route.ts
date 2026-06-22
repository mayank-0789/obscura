import { eq } from "drizzle-orm";
import { getUmbraRelayer } from "@umbra-privacy/sdk";
import {
  getBurnableStealthPoolNoteScannerFunction,
  getReceiverBurnableStealthPoolNoteIntoETABurnerFunction,
} from "@umbra-privacy/sdk/burn";
import { getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver } from "@umbra-privacy/sdk/zk-prover";
import { db, merchants } from "@/lib/db";
import { apiOk } from "@/lib/api";
import { env } from "@/lib/env";
import { cronAuthGuard } from "@/lib/cron-auth";
import { buildSubjectUmbraClient } from "@/lib/umbra";
import { tryAcquireLock, releaseLock } from "@/lib/ratelimit";

// Bounded per tick to stay under the serverless deadline (one Groth16 claim ≈ 30s).
const PER_INVOCATION_MERCHANT_LIMIT = 2;
// Per-merchant lock TTL — covers a slow claim, auto-expires if a run crashes.
const CLAIM_LOCK_TTL_MS = 5 * 60 * 1000;

interface MerchantClaimSummary {
  merchantId: string;
  scanned: number;
  claimedBatches: number;
  failedBatches: number;
  // Benign spent-nullifier rejects (a note we already claimed, re-seen because
  // we keep no persistent cursor). Tracked separately so they don't false-alarm.
  benignRejects: number;
  elapsedMs: number;
  error?: string;
}

// Best-effort: a burn that fails because its nullifier is already spent is a
// benign double-claim — without a persistent cursor, a re-scan re-sees notes we
// already burned. Unknown reasons fail safe (counted as real failures, never
// hidden) so genuine relayer problems still surface to the monitor.
function isSpentNullifierReject(reason: string | null | undefined): boolean {
  if (!reason) return false;
  const r = reason.toLowerCase();
  return (
    r.includes("nullifier") ||
    r.includes("already") ||
    r.includes("spent") ||
    r.includes("double") ||
    r.includes("duplicate")
  );
}

export async function GET(req: Request): Promise<Response> {
  const guard = cronAuthGuard(req);
  if (guard) return guard;

  if (!env.UMBRA_INDEXER_URL || !env.UMBRA_RELAYER_URL) {
    return apiOk({
      ok: false,
      reason:
        "UMBRA_INDEXER_URL and UMBRA_RELAYER_URL must be set for the claim daemon to run",
    });
  }

  const startedAt = Date.now();

  const activeMerchants = await db
    .select({ id: merchants.id })
    .from(merchants)
    .where(eq(merchants.umbraStatus, "active"))
    .limit(PER_INVOCATION_MERCHANT_LIMIT);

  if (activeMerchants.length === 0) {
    return apiOk({
      ok: true,
      merchants: 0,
      summaries: [],
      elapsedMs: Date.now() - startedAt,
    });
  }

  const summaries: MerchantClaimSummary[] = [];
  let skippedLocked = 0;
  for (const m of activeMerchants) {
    // Per-merchant lock: never let two overlapping runs (cron overlap / multiple
    // instances) claim the same merchant's notes concurrently.
    const lockKey = `claim:merchant:${m.id}`;
    const lockToken = await tryAcquireLock(lockKey, CLAIM_LOCK_TTL_MS);
    if (!lockToken) {
      skippedLocked += 1;
      continue;
    }
    try {
      summaries.push(await claimForMerchant(m.id));
    } finally {
      await releaseLock(lockKey, lockToken);
    }
  }

  return apiOk({
    ok: true,
    merchants: activeMerchants.length,
    skippedLocked,
    summaries,
    elapsedMs: Date.now() - startedAt,
  });
}

async function claimForMerchant(
  merchantId: string,
): Promise<MerchantClaimSummary> {
  const startedAt = Date.now();
  try {
    const client = await buildSubjectUmbraClient("merchant", merchantId);
    const scan = getBurnableStealthPoolNoteScannerFunction({ client });
    // The SDK scanner IS idempotent and tracks scan progress — but only via a
    // store adapter passed in `deps`, which we don't wire. Without it the progress
    // lives in this per-invocation client instance, so each cron run effectively
    // re-scans from scratch. That's intentional: the relayer rejects spent-
    // nullifier double-claims (classified as benign below), so correctness holds;
    // the only cost is at most one redundant prove per already-claimed note.
    const scanResult = await scan();
    // Notes addressed to this merchant as receiver, created from a sender's ETA.
    // Our pay flow only ever creates ETA-sourced receiver notes, so the other
    // receiver buckets should always be empty. Warn loudly if not — otherwise
    // those funds would sit unswept with no error.
    const unexpectedReceiver =
      scanResult.ataToStealthPoolReceiverBurnable.length +
      scanResult.networkBalanceToStealthPoolReceiverBurnableWithEncryptedAddress
        .length;
    if (unexpectedReceiver > 0) {
      console.warn(
        `[claim-daemon] merchant=${merchantId}: ${unexpectedReceiver} receiver note(s) ` +
          `in non-ETA buckets (ata/networkBalance) are NOT being swept — investigate`,
      );
    }
    const notes = scanResult.etaToStealthPoolReceiverBurnable.map((n) => ({
      ...n,
      kind: "receiver-burnable" as const,
    }));

    if (notes.length === 0) {
      return {
        merchantId,
        scanned: 0,
        claimedBatches: 0,
        failedBatches: 0,
        benignRejects: 0,
        elapsedMs: Date.now() - startedAt,
      };
    }

    if (!client.fetchBatchMerkleProof) {
      throw new Error(
        "Umbra client missing fetchBatchMerkleProof — UMBRA_INDEXER_URL unreachable?",
      );
    }
    const relayer = getUmbraRelayer({ apiEndpoint: env.UMBRA_RELAYER_URL! });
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
    const result = await burn(notes);

    let claimedBatches = 0;
    let failedBatches = 0;
    let benignRejects = 0;
    for (const batch of result.batches.values()) {
      if (batch.status === "completed") {
        claimedBatches += 1;
      } else if (isSpentNullifierReject(batch.failureReason)) {
        benignRejects += 1;
      } else {
        failedBatches += 1;
        console.warn(
          `[claim-daemon] merchant=${merchantId} batch=${batch.requestId} ` +
            `status=${batch.status} reason=${batch.failureReason ?? "(none)"}`,
        );
      }
    }
    return {
      merchantId,
      scanned: notes.length,
      claimedBatches,
      failedBatches,
      benignRejects,
      elapsedMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      merchantId,
      scanned: 0,
      claimedBatches: 0,
      failedBatches: 0,
      benignRejects: 0,
      elapsedMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

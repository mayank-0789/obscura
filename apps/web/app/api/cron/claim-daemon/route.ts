import { eq, sql } from "drizzle-orm";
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
import {
  tryAcquireLock,
  releaseLock,
  recordHeartbeat,
} from "@/lib/ratelimit";

// Bounded per tick to stay under the serverless deadline (one Groth16 claim ≈ 30s).
const PER_INVOCATION_MERCHANT_LIMIT = 2;
// T1-6: notes are claimed one at a time (not in the SDK's ≤4 batches), so cap how
// many a single merchant drains per tick; the rest are claimed on the next visit
// (the fairness cursor rotates merchants).
const NOTES_PER_MERCHANT_PER_TICK = 8;
// Per-merchant lock TTL — covers a slow claim, auto-expires if a run crashes.
const CLAIM_LOCK_TTL_MS = 5 * 60 * 1000;

interface MerchantClaimSummary {
  merchantId: string;
  scanned: number;
  claimedBatches: number;
  failedBatches: number;
  // Benign spent-nullifier rejects (notes we already claimed, re-seen because
  // we keep no cursor). Tracked separately so they don't false-alarm.
  benignRejects: number;
  elapsedMs: number;
  error?: string;
}

// A burn rejected for an already-spent nullifier is a benign double-claim
// (no cursor, so re-scans re-see burned notes). Unknown reasons fail safe —
// counted as real failures so relayer problems still surface.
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

  // T1-9: stamp liveness up-front — the daemon ran (auth + config OK), independent
  // of whether there's merchant work. Otherwise an idle env (no merchants yet) never
  // records a heartbeat, so the monitor false-alarms "claim-daemon stale" every tick.
  await recordHeartbeat("claim-daemon");

  // T0-4: oldest-swept first (NULL = never swept → first), so the per-tick limit
  // rotates fairly across all merchants instead of starving everyone past the
  // first two. lastClaimSweptAt is stamped after each scan below.
  const activeMerchants = await db
    .select({ id: merchants.id })
    .from(merchants)
    .where(eq(merchants.umbraStatus, "active"))
    .orderBy(sql`${merchants.lastClaimSweptAt} asc nulls first`)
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
    // Per-merchant lock: never let two overlapping runs claim the same
    // merchant's notes concurrently.
    const lockKey = `claim:merchant:${m.id}`;
    const lockToken = await tryAcquireLock(lockKey, CLAIM_LOCK_TTL_MS);
    if (!lockToken) {
      skippedLocked += 1;
      continue;
    }
    try {
      summaries.push(await claimForMerchant(m.id));
      // Advance the fairness cursor regardless, so the next tick rotates to other
      // merchants (persistent failures surface via failedBatches, not by re-pinning).
      await db
        .update(merchants)
        .set({ lastClaimSweptAt: new Date() })
        .where(eq(merchants.id, m.id));
    } finally {
      await releaseLock(lockKey, lockToken);
    }
  }

  // Return non-200 on any failed batch so the scheduler retries/alerts instead of a
  // silently-green 200. (Liveness heartbeat is stamped at the top of the run.)
  const failedBatches = summaries.reduce((n, s) => n + s.failedBatches, 0);

  const payload = {
    ok: failedBatches === 0,
    merchants: activeMerchants.length,
    skippedLocked,
    failedBatches,
    summaries,
    elapsedMs: Date.now() - startedAt,
  };
  if (failedBatches > 0) {
    console.error(
      `[claim-daemon] ${failedBatches} batch(es) failed across ${summaries.length} merchant(s)`,
    );
    return Response.json(payload, { status: 503 });
  }
  return apiOk(payload);
}

async function claimForMerchant(
  merchantId: string,
): Promise<MerchantClaimSummary> {
  const startedAt = Date.now();
  try {
    const client = await buildSubjectUmbraClient("merchant", merchantId);
    const scan = getBurnableStealthPoolNoteScannerFunction({ client });
    // We don't wire a progress store, so each run re-scans from scratch.
    // Intentional: the relayer rejects spent-nullifier double-claims (benign
    // below), so correctness holds; cost is at most one redundant prove per note.
    const scanResult = await scan();
    // Our pay flow only creates ETA-sourced receiver notes, so other receiver
    // buckets should be empty. Warn if not — those funds would sit unswept.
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
    // T1-6: claim ONE note per burn call instead of the SDK's ≤4-note batches. A
    // batch fails wholesale if any note's nullifier is already spent (re-seen during
    // indexer lag), blocking up to 3 fresh notes; isolating each note means a spent
    // one only rejects itself (benign) and never poisons the others. No cross-tree
    // leafIndex matching, so zero risk of skipping a legit note. Bounded per tick.
    const toClaim = notes.slice(0, NOTES_PER_MERCHANT_PER_TICK);
    let claimedBatches = 0;
    let failedBatches = 0;
    let benignRejects = 0;
    for (const note of toClaim) {
      const result = await burn([note]);
      for (const batch of result.batches.values()) {
        if (batch.status === "completed") {
          claimedBatches += 1;
        } else if (isSpentNullifierReject(batch.failureReason)) {
          benignRejects += 1;
        } else {
          failedBatches += 1;
          console.warn(
            `[claim-daemon] merchant=${merchantId} note batch=${batch.requestId} ` +
              `status=${batch.status} reason=${batch.failureReason ?? "(none)"}`,
          );
        }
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

import { eq, sql } from "drizzle-orm";
import { getUmbraRelayer } from "@umbra-privacy/sdk";
import {
  getBurnableStealthPoolNoteScannerFunction,
  getReceiverBurnableStealthPoolNoteIntoETABurnerFunction,
} from "@umbra-privacy/sdk/burn";
import { getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver } from "@umbra-privacy/sdk/zk-prover";
import { db, merchants, claimedNotes } from "@/lib/db";
import type { NewClaimedNote } from "@/lib/db";
import { apiOk } from "@/lib/api";
import { env } from "@/lib/env";
import { cronAuthGuard } from "@/lib/cron-auth";
import { buildSubjectUmbraClient } from "@/lib/umbra";
import {
  noteKey,
  filterUnclaimedNotes,
  isNullifierAlreadyBurnt,
} from "@/lib/claim-ledger";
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
// Per-merchant lock TTL. Must comfortably exceed a merchant's worst-case run —
// NOTES_PER_MERCHANT_PER_TICK burns (~30s each) plus the tree scan — so the lock
// can't expire mid-run and let an overlapping tick double-prove the same notes.
// 8×30s + scan ≈ 5min, so 10min leaves margin. Auto-expires if a run crashes.
const CLAIM_LOCK_TTL_MS = 10 * 60 * 1000;

interface MerchantClaimSummary {
  merchantId: string;
  scanned: number;
  // Notes the scanner re-saw but we skipped via the claimed-note ledger before
  // proving — the whole point of the ledger. Expected to grow each tick.
  alreadyClaimed: number;
  claimedBatches: number;
  failedBatches: number;
  // Notes the chain reports already-burnt that weren't yet in our ledger (a
  // deploy-transition or crash-window orphan). Counted benign (not a failure)
  // and recorded this tick, so each orphan self-heals after one re-prove.
  benignRejects: number;
  elapsedMs: number;
  error?: string;
}

/** The set of note keys we've already claimed for a merchant, so the daemon can
 *  skip them before the ~22s burn proof. */
async function loadClaimedNoteKeys(merchantId: string): Promise<Set<string>> {
  const rows = await db
    .select({
      treeIndex: claimedNotes.treeIndex,
      insertionIndex: claimedNotes.insertionIndex,
    })
    .from(claimedNotes)
    .where(eq(claimedNotes.merchantId, merchantId));
  return new Set(rows.map(noteKey));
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

  // Refuse to run without Redis: the per-merchant lock degrades to a no-op when
  // Redis is unset (tryAcquireLock returns a token unconditionally), so two
  // overlapping ticks would both prove the same notes. Not fund-loss (the second
  // burn hits NullifierAlreadyBurnt and is recorded benign) but wasteful, and it
  // silently breaks the serialization the per-merchant lock is supposed to give.
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) {
    console.error(
      "[claim-daemon] refusing to run: Redis unset, per-merchant lock would no-op",
    );
    return Response.json(
      { ok: false, reason: "Redis required for the claim daemon lock" },
      { status: 503 },
    );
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

  // Return non-200 when work failed so the scheduler retries/alerts instead of a
  // silently-green 200 — either a batch failed for a real reason, OR a merchant's
  // whole run threw (caught below, so its notes went unclaimed this tick). Without
  // counting the latter, a merchant that throws every tick would stall silently at
  // 200. (Liveness heartbeat is stamped at the top of the run.)
  const failedBatches = summaries.reduce((n, s) => n + s.failedBatches, 0);
  const erroredMerchants = summaries.filter((s) => s.error).length;

  const payload = {
    ok: failedBatches === 0 && erroredMerchants === 0,
    merchants: activeMerchants.length,
    skippedLocked,
    failedBatches,
    erroredMerchants,
    summaries,
    elapsedMs: Date.now() - startedAt,
  };
  if (failedBatches > 0 || erroredMerchants > 0) {
    console.error(
      `[claim-daemon] ${failedBatches} batch(es) failed, ${erroredMerchants} merchant(s) errored ` +
        `across ${summaries.length} merchant(s)`,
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
    const client = await buildSubjectUmbraClient("merchant", merchantId, {
      // Durable scan progress + nullifier lifecycle: without it the scanner
      // re-walks the whole tree every tick.
      withStore: true,
    });
    const scan = getBurnableStealthPoolNoteScannerFunction({ client });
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
    const scanned = scanResult.etaToStealthPoolReceiverBurnable.map((n) => ({
      ...n,
      kind: "receiver-burnable" as const,
    }));

    // Skip notes we've already claimed BEFORE the ~22s burn proof. The storeless
    // scanner re-sees every note each tick (claimed + unclaimed), so without this
    // the daemon re-proves every past claim; and since we slice to a per-tick cap
    // below, a backlog of claimed notes at the front would starve new ones. The
    // ledger records a note only after a relayer-confirmed burn, so filtering here
    // can never skip a genuinely-unclaimed note.
    const claimedKeys = await loadClaimedNoteKeys(merchantId);
    const notes = filterUnclaimedNotes(scanned, claimedKeys);
    const alreadyClaimed = scanned.length - notes.length;

    if (notes.length === 0) {
      return {
        merchantId,
        scanned: scanned.length,
        alreadyClaimed,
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
      // Because we burn exactly ONE note per call, result.batches holds exactly
      // one batch, so claimedOnChain and the ledger write below key off THIS note.
      // (If this ever reverts to multi-note batches, a batch mixing completed and
      // failed notes would need per-note status, not this OR-accumulate.)
      let claimedOnChain = false;
      for (const batch of result.batches.values()) {
        if (batch.status === "completed") {
          claimedBatches += 1;
          claimedOnChain = true;
        } else if (isNullifierAlreadyBurnt(batch.failureReason)) {
          // Authoritatively spent on-chain (see isNullifierAlreadyBurnt) → the
          // merchant already has these funds. Record it so we stop re-proving it.
          benignRejects += 1;
          claimedOnChain = true;
        } else {
          failedBatches += 1;
          console.warn(
            `[claim-daemon] merchant=${merchantId} note batch=${batch.requestId} ` +
              `status=${batch.status} reason=${batch.failureReason ?? "(none)"}`,
          );
        }
      }
      // Record when the note is confirmed spent on-chain — either our burn just
      // completed, or the chain reports its nullifier already burnt. Written
      // per-note (not batched) so a crash strands at most this one note in the
      // retry loop, and only ever on positive on-chain confirmation, so a
      // genuinely-unclaimed note is never retired.
      if (claimedOnChain) {
        const entry: NewClaimedNote = {
          merchantId,
          treeIndex: String(note.treeIndex),
          insertionIndex: String(note.insertionIndex),
        };
        await db
          .insert(claimedNotes)
          .values(entry)
          .onConflictDoNothing({
            target: [
              claimedNotes.merchantId,
              claimedNotes.treeIndex,
              claimedNotes.insertionIndex,
            ],
          });
      }
    }
    return {
      merchantId,
      scanned: scanned.length,
      alreadyClaimed,
      claimedBatches,
      failedBatches,
      benignRejects,
      elapsedMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      merchantId,
      scanned: 0,
      alreadyClaimed: 0,
      claimedBatches: 0,
      failedBatches: 0,
      benignRejects: 0,
      elapsedMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

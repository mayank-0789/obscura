import { Connection } from "@solana/web3.js";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { db, transactions, payouts, merchants, agents } from "@/lib/db";
import { apiOk } from "@/lib/api";
import { env } from "@/lib/env";
import { cronAuthGuard } from "@/lib/cron-auth";
import {
  decideReconcileAction,
  decideDepositRecovery,
  decidePayoutRecovery,
  depositAwaitsInitialSweep,
  type ReconcileKind,
} from "@/lib/reconcile";
import { revertCapForPeriod } from "@/lib/budget-ops";
import { eventBroker, merchantPaymentTopic } from "@/lib/event-broker";
import {
  getDepositAtaBalanceMicros,
  getOwnAtaBalanceMicros,
  fundSubjectAddressIfNeeded,
  selfDepositAtaIntoEta,
  sweepOwnAtaToPayout,
} from "@/lib/umbra";
import { classifyCallback } from "@/lib/settlement";
import { tryAcquireLock, releaseLock } from "@/lib/ratelimit";
import { resumeStrandedAgentProvisioning } from "@/lib/agent-provisioning";
import { reconcileWatchedAddresses } from "@/lib/helius";

const MIN_AGE_SECONDS = 120;
// Past this age still-unprovable, a pending row is dead-lettered to `uncertain`
// (manual review) instead of staying pending forever.
const DEAD_LETTER_AFTER_HOURS = 24;
const BATCH_LIMIT = 50;
// Re-sweep is a ~30s MPC op, so bound it per tick (mirrors the claim-daemon limit).
const RESWEEP_LIMIT = 2;
const RESWEEP_LOCK_TTL_MS = 5 * 60 * 1000;

interface PendingRow {
  id: string;
  agentId: string;
  kind: string;
  amountUsdg: bigint;
  counterparty: string;
  merchantHost: string | null;
  queueSignature: string | null;
  solanaSig: string | null;
  chargePeriodStart: Date | null;
  createdAt: Date;
}

// A confirmed spend is the merchant's payment — push the live SSE event the
// Helius webhook used to (it can't: a mixer spend emits no observable transfer).
// Same-process singleton broker, so this reaches the merchant's open stream.
async function publishMerchantPayment(row: PendingRow, signature: string) {
  if (row.kind !== "spend") return;
  const [merchantRow] = await db
    .select({ etaAddress: merchants.etaAddress })
    .from(merchants)
    .where(eq(merchants.etaAddress, row.counterparty))
    .limit(1);
  const topicKey = merchantRow?.etaAddress ?? row.counterparty;
  eventBroker.publish(merchantPaymentTopic(topicKey), {
    kind: "payment",
    transactionId: row.id,
    amountUsdg: row.amountUsdg.toString(),
    counterparty: row.counterparty,
    merchantHost: row.merchantHost,
    solanaSig: signature,
    createdAt: row.createdAt.toISOString(),
    confirmedAt: new Date().toISOString(),
  });
}

export async function GET(req: Request): Promise<Response> {
  const guard = cronAuthGuard(req);
  if (guard) return guard;

  const connection = new Connection(env.HELIUS_RPC_URL, "confirmed");
  const startedAt = Date.now();

  const candidates = (await db
    .select({
      id: transactions.id,
      agentId: transactions.agentId,
      kind: transactions.kind,
      amountUsdg: transactions.amountUsdg,
      counterparty: transactions.counterparty,
      merchantHost: transactions.merchantHost,
      queueSignature: transactions.queueSignature,
      solanaSig: transactions.solanaSig,
      chargePeriodStart: transactions.chargePeriodStart,
      createdAt: transactions.createdAt,
    })
    .from(transactions)
    .where(
      // No upper age bound and queue_signature may be NULL: aged-out and
      // orphan rows must stay reachable so they get dead-lettered. Oldest first.
      and(
        eq(transactions.status, "pending"),
        inArray(transactions.kind, ["spend", "deposit"]),
        lt(transactions.createdAt, sql`now() - interval '${sql.raw(`${MIN_AGE_SECONDS} seconds`)}'`),
      ),
    )
    .orderBy(asc(transactions.createdAt))
    .limit(BATCH_LIMIT)) as PendingRow[];

  let confirmed = 0;
  let failed = 0;
  let skipped = 0;
  let deadLettered = 0;
  let resweepable = 0;

  for (const row of candidates) {
   // Per-row isolation: one bad row must not abort the whole tick. Without this a
   // single DB error throws out of GET and also skips the payout recovery, deposit
   // sweeps and re-sweeps that run after this loop. (reconcilePayouts and the sweep
   // helpers already guard per row; this brings the main loop in line.)
   try {
    // Orphan pending: inserted but no queue signature, so no on-chain handle.
    // Once aged out, dead-letter to uncertain. Never revert — the mixer call may have fired.
    if (!row.queueSignature) {
      const agedOut =
        row.createdAt.getTime() <
        Date.now() - DEAD_LETTER_AFTER_HOURS * 60 * 60 * 1000;
      if (!agedOut) {
        skipped += 1;
        continue;
      }
      const flipped = await db
        .update(transactions)
        .set({
          status: "uncertain",
          memo: sql`COALESCE(${transactions.memo}, ${`reconciler: orphan pending (no queue signature) after ${DEAD_LETTER_AFTER_HOURS}h — manual review`})`,
        })
        .where(
          and(eq(transactions.id, row.id), eq(transactions.status, "pending")),
        )
        .returning({ id: transactions.id });
      if (flipped.length === 0) {
        skipped += 1;
      } else {
        console.warn(
          `[cron/reconcile] tx=${row.id} orphan pending (no queue sig) aged out → marked uncertain (manual review)`,
        );
        deadLettered += 1;
      }
      continue;
    }

    let txInfo: Awaited<ReturnType<typeof connection.getTransaction>> = null;
    try {
      txInfo = await connection.getTransaction(row.queueSignature, {
        maxSupportedTransactionVersion: 0,
      });
    } catch (err) {
      console.warn(
        `[cron/reconcile] tx=${row.id} sig=${row.queueSignature.slice(0, 8)}… RPC failed:`,
        err instanceof Error ? err.message : err,
      );
      skipped += 1;
      continue;
    }

    const agedOut =
      row.createdAt.getTime() <
      Date.now() - DEAD_LETTER_AFTER_HOURS * 60 * 60 * 1000;
    const action = decideReconcileAction(row.kind as ReconcileKind, txInfo, {
      agedOut,
    });

    if (action === "leave_pending") {
      skipped += 1;
      continue;
    }

    // T0-1: queue tx on-chain without error — the same signal the merchant SDK
    // trusts to grant the call. Confirm here, since Helius can't see a mixer spend.
    if (action === "confirm") {
      const sig = row.solanaSig ?? row.queueSignature;
      const flipped = await db
        .update(transactions)
        .set({
          status: "confirmed",
          confirmedAt: new Date(),
          ...(row.solanaSig ? {} : { solanaSig: row.queueSignature }),
        })
        .where(and(eq(transactions.id, row.id), eq(transactions.status, "pending")))
        .returning({ id: transactions.id });
      if (flipped.length === 0) {
        skipped += 1;
        continue;
      }
      await publishMerchantPayment(row, sig);
      console.log(
        `[cron/reconcile] tx=${row.id} kind=${row.kind} sig=${row.queueSignature.slice(0, 8)}… queue tx on-chain → confirmed`,
      );
      confirmed += 1;
      continue;
    }

    if (action === "dead_letter") {
      // Aged out, settlement unprovable. Mark uncertain for manual review —
      // never revert the cap (the spend may have settled).
      const flipped = await db
        .update(transactions)
        .set({
          status: "uncertain",
          memo: sql`COALESCE(${transactions.memo}, ${`reconciler: settlement unverified after ${DEAD_LETTER_AFTER_HOURS}h — manual review`})`,
        })
        .where(
          and(eq(transactions.id, row.id), eq(transactions.status, "pending")),
        )
        .returning({ id: transactions.id });
      if (flipped.length === 0) {
        skipped += 1;
      } else {
        console.warn(
          `[cron/reconcile] tx=${row.id} sig=${row.queueSignature.slice(0, 8)}… aged out → marked uncertain (manual review)`,
        );
        deadLettered += 1;
      }
      continue;
    }

    // resweep — errored deposit sweep: funds still in the ATA, so recoverable, not
    // terminal. Mark uncertain (T1-10); recoverStrandedDeposits re-runs the sweep.
    if (action === "resweep") {
      const flipped = await db
        .update(transactions)
        .set({
          status: "uncertain",
          memo: sql`COALESCE(${transactions.memo}, 'reconciler: deposit sweep queue tx errored — funds in agent ATA, re-sweepable')`,
        })
        .where(and(eq(transactions.id, row.id), eq(transactions.status, "pending")))
        .returning({ id: transactions.id });
      if (flipped.length === 0) {
        skipped += 1;
      } else {
        console.warn(
          `[cron/reconcile] tx=${row.id} deposit sweep errored → uncertain (funds in agent ATA, re-sweepable)`,
        );
        resweepable += 1;
      }
      continue;
    }

    // fail_and_revert — a spend whose queue tx errored on-chain.
    // WHERE status='pending' on the flip kills the two-reconciler double-revert race.
    const flipped = await db
      .update(transactions)
      .set({
        status: "failed",
        memo: sql`COALESCE(${transactions.memo}, 'reconciler: queue tx failed on chain')`,
      })
      .where(
        and(
          eq(transactions.id, row.id),
          eq(transactions.status, "pending"),
        ),
      )
      .returning({ id: transactions.id });

    if (flipped.length === 0) {
      skipped += 1;
      continue;
    }

    await revertCapForPeriod(db, {
      agentId: row.agentId,
      amount: row.amountUsdg,
      chargePeriodStart: row.chargePeriodStart,
      chargedAt: row.createdAt,
    });
    console.log(
      `[cron/reconcile] tx=${row.id} kind=${row.kind} sig=${row.queueSignature.slice(0, 8)}… failed → marked failed + cap reverted`,
    );
    failed += 1;
   } catch (err) {
     // Leave the row untouched; the next tick retries it.
     console.error(
       `[cron/reconcile] tx=${row.id} recovery threw — left as-is, retries next tick:`,
       err instanceof Error ? err.message : err,
     );
     skipped += 1;
   }
  }

  // Payouts: a crash between the ETA debit and the row update strands 'pending',
  // which blocks the merchant's future cash-outs (one-open-payout invariant).
  const payoutSummary = await reconcilePayouts(connection);

  // Initiate the ATA→ETA sweep for deposits the webhook/airdrop recorded but
  // never swept (deferred off the request path to meet Helius's 1s deadline).
  const sweepSummary = await initiateDepositSweeps();

  // T0-5: recover stranded deposits (sweep that errored, funds still in ATA).
  const resweepSummary = await recoverStrandedDeposits();

  // Finish agents stranded in 'registering' — creation now hands off here rather
  // than blocking the request on a ~30s Groth16.
  const provisionSummary = await resumeStrandedAgentProvisioning();

  // Heal Helius watched-address drift. The per-signup GET/PUT is not atomic, so
  // concurrent signups clobber each other's additions and a dropped address means
  // that agent's deposits are never detected. This used to need a manual admin
  // POST; now it self-heals every tick.
  const heliusSummary = await healHeliusWatchList();

  return apiOk({
    ok: true,
    processed: candidates.length,
    confirmed,
    failed,
    deadLettered,
    resweepable,
    skipped,
    ...payoutSummary,
    ...sweepSummary,
    ...resweepSummary,
    ...provisionSummary,
    ...heliusSummary,
    elapsedMs: Date.now() - startedAt,
  });
}

// Initiate the first ATA→ETA sweep for freshly-recorded deposits (pending, no
// queue sig) — the webhook and the test-fund airdrop only RECORD the deposit and
// ack; the slow MPC sweep is owned here so nothing blocks Helius's 1s webhook
// deadline. Guarded by the on-chain ATA balance, per-tx locked, bounded per tick
// (MPC is slow). After firing, the row keeps `pending` + a queue sig, so the main
// loop confirms it off the queue tx (T0-1) even if the MPC callback timed out.
async function initiateDepositSweeps(): Promise<{
  sweepInitiated: number;
  sweepAttempted: number;
  sweepSkipped: number;
}> {
  const candidates = await db
    .select({
      id: transactions.id,
      agentId: transactions.agentId,
      amountUsdg: transactions.amountUsdg,
      status: transactions.status,
      queueSignature: transactions.queueSignature,
      etaAddress: agents.etaAddress,
    })
    .from(transactions)
    .innerJoin(agents, eq(agents.id, transactions.agentId))
    .where(
      and(
        eq(transactions.status, "pending"),
        eq(transactions.kind, "deposit"),
        sql`${transactions.queueSignature} is null`,
        lt(transactions.createdAt, sql`now() - interval '${sql.raw(`${MIN_AGE_SECONDS} seconds`)}'`),
      ),
    )
    .orderBy(asc(transactions.createdAt))
    .limit(RESWEEP_LIMIT);

  let sweepInitiated = 0;
  let sweepAttempted = 0;
  let sweepSkipped = 0;

  for (const row of candidates) {
    if (!depositAwaitsInitialSweep(row.status, row.queueSignature)) {
      sweepSkipped += 1;
      continue;
    }
    const lockKey = `sweep:tx:${row.id}`;
    const lockToken = await tryAcquireLock(lockKey, RESWEEP_LOCK_TTL_MS);
    if (!lockToken) {
      sweepSkipped += 1;
      continue;
    }
    try {
      const ataBalance = await getDepositAtaBalanceMicros(row.etaAddress);
      if (decideDepositRecovery(row.amountUsdg, ataBalance) === "needs_review") {
        // Funds not (yet) in the ATA — don't sweep. Left pending; a later tick
        // re-checks, and the main loop dead-letters it after 24h if it never lands.
        sweepSkipped += 1;
        continue;
      }
      sweepAttempted += 1;
      await fundSubjectAddressIfNeeded(row.etaAddress);
      const settlement = await selfDepositAtaIntoEta({
        subject: "agent",
        subjectId: row.agentId,
        amountMicros: row.amountUsdg,
      });
      // Persist the queue sig (keep pending) — the main loop confirms off the
      // queue tx next tick, so a timed-out MPC callback doesn't strand a landed
      // sweep. Guarded so a concurrent resolver can't be clobbered.
      const updated = await db
        .update(transactions)
        .set({
          queueSignature: settlement.queueSignature,
          callbackSignature: settlement.callbackSignature ?? null,
          callbackStatus: settlement.callbackStatus ?? null,
        })
        .where(
          and(
            eq(transactions.id, row.id),
            eq(transactions.status, "pending"),
            sql`${transactions.queueSignature} is null`,
          ),
        )
        .returning({ id: transactions.id });
      if (updated.length > 0) {
        sweepInitiated += 1;
        console.log(
          `[cron/reconcile] tx=${row.id} deposit sweep initiated queueSig=${String(settlement.queueSignature).slice(0, 8)}… (pending → confirm off queue tx)`,
        );
      }
    } catch (err) {
      console.error(
        `[cron/reconcile] tx=${row.id} deposit sweep-initiate threw — left pending, retries next tick:`,
        err instanceof Error ? err.message : err,
      );
    } finally {
      await releaseLock(lockKey, lockToken);
    }
  }

  return { sweepInitiated, sweepAttempted, sweepSkipped };
}

// T0-5: re-run the sweep for deposits stranded in 'uncertain', guarded by the ATA
// balance (decideDepositRecovery). Bounded per tick + per-tx locked (MPC is slow).
async function recoverStrandedDeposits(): Promise<{
  reswept: number;
  resweepAttempted: number;
  resweepReview: number;
  resweepSkipped: number;
}> {
  const candidates = await db
    .select({
      id: transactions.id,
      agentId: transactions.agentId,
      amountUsdg: transactions.amountUsdg,
      etaAddress: agents.etaAddress,
    })
    .from(transactions)
    .innerJoin(agents, eq(agents.id, transactions.agentId))
    .where(
      and(
        eq(transactions.status, "uncertain"),
        eq(transactions.kind, "deposit"),
        lt(transactions.createdAt, sql`now() - interval '${sql.raw(`${MIN_AGE_SECONDS} seconds`)}'`),
      ),
    )
    .orderBy(asc(transactions.createdAt))
    .limit(RESWEEP_LIMIT);

  let reswept = 0;
  let resweepAttempted = 0;
  let resweepReview = 0;
  let resweepSkipped = 0;

  for (const row of candidates) {
    const lockKey = `resweep:tx:${row.id}`;
    const lockToken = await tryAcquireLock(lockKey, RESWEEP_LOCK_TTL_MS);
    if (!lockToken) {
      resweepSkipped += 1;
      continue;
    }
    try {
      const ataBalance = await getDepositAtaBalanceMicros(row.etaAddress);
      if (decideDepositRecovery(row.amountUsdg, ataBalance) === "needs_review") {
        // Funds aren't in the ATA but we recorded the sweep as not-done — an
        // anomaly. Never auto-sweep; surface it and leave for manual review.
        await db
          .update(transactions)
          .set({
            memo: sql`COALESCE(${transactions.memo}, ${`reconciler: resweep skipped — ATA balance ${ataBalance} < expected ${row.amountUsdg}, manual review`})`,
          })
          .where(eq(transactions.id, row.id));
        resweepReview += 1;
        continue;
      }

      resweepAttempted += 1;
      // Signer-paid sweep — make sure the agent has SOL first (T1-2).
      await fundSubjectAddressIfNeeded(row.etaAddress);
      const settlement = await selfDepositAtaIntoEta({
        subject: "agent",
        subjectId: row.agentId,
        amountMicros: row.amountUsdg,
      });
      const status = classifyCallback(settlement.callbackStatus);
      if (status === "confirmed") {
        // Guarded WHERE status='uncertain' — only flip if nothing else resolved it.
        const flipped = await db
          .update(transactions)
          .set({
            status: "confirmed",
            queueSignature: settlement.queueSignature,
            callbackSignature: settlement.callbackSignature ?? null,
            callbackStatus: settlement.callbackStatus ?? null,
            confirmedAt: new Date(),
          })
          .where(and(eq(transactions.id, row.id), eq(transactions.status, "uncertain")))
          .returning({ id: transactions.id });
        if (flipped.length > 0) {
          reswept += 1;
          console.log(
            `[cron/reconcile] tx=${row.id} deposit re-swept → confirmed`,
          );
        }
      } else {
        // pending/failed: funds are still in the ATA (or the MPC didn't move them),
        // so the next tick re-checks the balance and retries safely.
        console.warn(
          `[cron/reconcile] tx=${row.id} deposit re-sweep ${status} — left uncertain, will retry`,
        );
      }
    } catch (err) {
      console.error(
        `[cron/reconcile] tx=${row.id} deposit re-sweep threw — left uncertain:`,
        err instanceof Error ? err.message : err,
      );
    } finally {
      await releaseLock(lockKey, lockToken);
    }
  }

  return { reswept, resweepAttempted, resweepReview, resweepSkipped };
}

async function reconcilePayouts(connection: Connection): Promise<{
  payoutsProcessed: number;
  payoutsConfirmed: number;
  payoutsFailed: number;
  payoutsDeadLettered: number;
  payoutsSkipped: number;
}> {
  const rows = await db
    .select({
      id: payouts.id,
      merchantId: payouts.merchantId,
      destinationWallet: payouts.destinationWallet,
      queueSignature: payouts.queueSignature,
      payoutTransferSignature: payouts.payoutTransferSignature,
      createdAt: payouts.createdAt,
    })
    .from(payouts)
    .where(
      and(
        eq(payouts.status, "pending"),
        lt(
          payouts.createdAt,
          sql`now() - interval '${sql.raw(`${MIN_AGE_SECONDS} seconds`)}'`,
        ),
      ),
    )
    .orderBy(asc(payouts.createdAt))
    .limit(BATCH_LIMIT);

  let payoutsConfirmed = 0;
  let payoutsFailed = 0;
  let payoutsDeadLettered = 0;
  let payoutsSkipped = 0;

  // Flip guarded on status='pending' (kills a two-runner double-flip).
  const flip = async (
    id: string,
    status: "confirmed" | "failed" | "uncertain",
    note: string,
    extra: Record<string, unknown> = {},
  ) =>
    db
      .update(payouts)
      .set({
        status,
        memo: sql`COALESCE(${payouts.memo}, ${note})`,
        ...(status === "confirmed" ? { confirmedAt: new Date() } : {}),
        ...extra,
      })
      .where(and(eq(payouts.id, id), eq(payouts.status, "pending")))
      .returning({ id: payouts.id });

  for (const row of rows) {
    const agedOut =
      row.createdAt.getTime() <
      Date.now() - DEAD_LETTER_AFTER_HOURS * 60 * 60 * 1000;

    // Hold the same per-merchant lock the cash-out route uses, so reconcile can't
    // race an in-progress cash-out for this merchant.
    const lockKey = `cashout:merchant:${row.merchantId}`;
    const lockToken = await tryAcquireLock(lockKey, RESWEEP_LOCK_TTL_MS);
    if (!lockToken) {
      payoutsSkipped += 1;
      continue;
    }
    try {
      // Step A landed iff the merchant's own ATA holds funds (drives the decision).
      let selfAtaMicros = 0n;
      try {
        selfAtaMicros = await getOwnAtaBalanceMicros({
          subject: "merchant",
          subjectId: row.merchantId,
        });
      } catch {
        payoutsSkipped += 1;
        continue;
      }

      // Was step A's withdraw queue tx errored on-chain? (Only checkable if submitted.)
      let withdrawErrored = false;
      if (row.queueSignature) {
        try {
          const tx = await connection.getTransaction(row.queueSignature, {
            maxSupportedTransactionVersion: 0,
          });
          withdrawErrored = tx?.meta?.err != null;
        } catch {
          payoutsSkipped += 1;
          continue;
        }
      }

      const action = decidePayoutRecovery({
        selfAtaMicros,
        transferDone: row.payoutTransferSignature != null,
        withdrawErrored,
        agedOut,
      });

      if (action === "leave_pending") {
        payoutsSkipped += 1;
        continue;
      }
      if (action === "sweep_to_payout") {
        // Step B (retry/resume): deliver the own-ATA funds to the payout wallet.
        const swept = await sweepOwnAtaToPayout({
          subject: "merchant",
          subjectId: row.merchantId,
          payoutOwner: row.destinationWallet,
        });
        if (!swept) {
          payoutsSkipped += 1;
          continue;
        }
        const flipped = await flip(
          row.id,
          "confirmed",
          "reconciler: step-B sweep delivered to payout wallet",
          {
            payoutTransferSignature: swept.signature,
            netUsdg: swept.amountMicros,
          },
        );
        if (flipped.length === 0) payoutsSkipped += 1;
        else payoutsConfirmed += 1;
        continue;
      }
      if (action === "confirm") {
        // own-ATA empty + transfer already recorded → cash-out delivered.
        const flipped = await flip(
          row.id,
          "confirmed",
          "reconciler: payout transfer already on-chain → confirmed",
        );
        if (flipped.length === 0) payoutsSkipped += 1;
        else payoutsConfirmed += 1;
        continue;
      }
      if (action === "dead_letter") {
        const flipped = await flip(
          row.id,
          "uncertain",
          `reconciler: payout unsettled after ${DEAD_LETTER_AFTER_HOURS}h — manual review`,
        );
        if (flipped.length === 0) payoutsSkipped += 1;
        else payoutsDeadLettered += 1;
        continue;
      }
      // fail — step A's withdraw errored and nothing landed; ETA intact, retryable.
      const flipped = await flip(
        row.id,
        "failed",
        "reconciler: withdraw errored, nothing debited — safe to retry",
      );
      if (flipped.length === 0) payoutsSkipped += 1;
      else payoutsFailed += 1;
    } catch (err) {
      console.error(
        `[cron/reconcile] payout=${row.id} recovery threw — left pending:`,
        err instanceof Error ? err.message : err,
      );
      payoutsSkipped += 1;
    } finally {
      await releaseLock(lockKey, lockToken);
    }
  }

  return {
    payoutsProcessed: rows.length,
    payoutsConfirmed,
    payoutsFailed,
    payoutsDeadLettered,
    payoutsSkipped,
  };
}

// Re-add any agent/merchant address missing from the Helius webhook. Never
// removes: a missing entry is far more likely a stale read than a deletion.
async function healHeliusWatchList(): Promise<{
  heliusAdded: number;
  heliusChecked: number;
}> {
  try {
    const [agentRows, merchantRows] = await Promise.all([
      db
        .select({ addr: agents.etaAddress })
        .from(agents)
        .where(eq(agents.umbraStatus, "active")),
      db
        .select({ addr: merchants.etaAddress })
        .from(merchants)
        .where(eq(merchants.umbraStatus, "active")),
    ]);
    const wanted = [
      ...agentRows.map((r) => r.addr),
      ...merchantRows.map((r) => r.addr),
    ];
    if (wanted.length === 0) return { heliusAdded: 0, heliusChecked: 0 };

    const result = await reconcileWatchedAddresses(wanted);
    if (!result.ok) return { heliusAdded: 0, heliusChecked: wanted.length };
    if (result.addressesAdded.length > 0) {
      console.warn(
        `[cron/reconcile] helius drift healed: re-added ${result.addressesAdded.length} ` +
          `address(es) of ${wanted.length} watched`,
      );
    }
    return {
      heliusAdded: result.addressesAdded.length,
      heliusChecked: wanted.length,
    };
  } catch (err) {
    // Never let webhook bookkeeping fail the tick.
    console.error("[cron/reconcile] helius drift heal failed:", err);
    return { heliusAdded: 0, heliusChecked: 0 };
  }
}

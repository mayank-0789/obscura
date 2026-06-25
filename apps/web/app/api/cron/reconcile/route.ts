import { Connection } from "@solana/web3.js";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { db, transactions, payouts, merchants, agents } from "@/lib/db";
import { apiOk } from "@/lib/api";
import { env } from "@/lib/env";
import { cronAuthGuard } from "@/lib/cron-auth";
import {
  decideReconcileAction,
  decideDepositRecovery,
  type ReconcileKind,
} from "@/lib/reconcile";
import { revertCapForPeriod } from "@/lib/budget-ops";
import { eventBroker, merchantPaymentTopic } from "@/lib/event-broker";
import {
  getDepositAtaBalanceMicros,
  fundSubjectAddressIfNeeded,
  selfDepositAtaIntoEta,
} from "@/lib/umbra";
import { classifyCallback } from "@/lib/settlement";
import { tryAcquireLock, releaseLock } from "@/lib/ratelimit";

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

    // resweep — a deposit whose ATA→ETA sweep queue tx errored. The USDC is still
    // in the agent ATA, so this is recoverable, NOT terminal. Mark uncertain so it's
    // surfaced and resolvable (T1-10: never mark a deposit terminally `failed`).
    // TODO(T0-5): auto re-run selfDepositAtaIntoEta here (with an on-chain ATA-balance
    // check + agent SOL refill) once validated on devnet; until then admin-resolvable.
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
  }

  // Payouts live in their own table — reconcile them too. A crash between the
  // ETA debit and the row update strands the merchant in 'pending' and (via the
  // one-open-payout invariant) blocks all their future cash-outs.
  const payoutSummary = await reconcilePayouts(connection);

  // T0-5: actually recover stranded deposits (sweep ATA→ETA that never completed).
  const resweepSummary = await recoverStrandedDeposits();

  return apiOk({
    ok: true,
    processed: candidates.length,
    confirmed,
    failed,
    deadLettered,
    resweepable,
    skipped,
    ...payoutSummary,
    ...resweepSummary,
    elapsedMs: Date.now() - startedAt,
  });
}

// T0-5: re-run the ATA→ETA sweep for deposits stranded in 'uncertain'. Guarded by
// the on-chain ATA balance (decideDepositRecovery) so funds that already moved are
// never re-swept — that would mis-credit a later deposit. Bounded per tick (MPC is
// slow) and per-tx locked so two overlapping runs can't sweep the same ATA twice.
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
      queueSignature: payouts.queueSignature,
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
  ) =>
    db
      .update(payouts)
      .set({
        status,
        memo: sql`COALESCE(${payouts.memo}, ${note})`,
        ...(status === "confirmed" ? { confirmedAt: new Date() } : {}),
      })
      .where(and(eq(payouts.id, id), eq(payouts.status, "pending")))
      .returning({ id: payouts.id });

  for (const row of rows) {
    const agedOut =
      row.createdAt.getTime() <
      Date.now() - DEAD_LETTER_AFTER_HOURS * 60 * 60 * 1000;

    // Orphan: crashed before recording a queue signature — no on-chain handle.
    if (!row.queueSignature) {
      if (!agedOut) {
        payoutsSkipped += 1;
        continue;
      }
      const flipped = await flip(
        row.id,
        "uncertain",
        `reconciler: orphan pending payout (no queue signature) after ${DEAD_LETTER_AFTER_HOURS}h — manual review`,
      );
      if (flipped.length === 0) payoutsSkipped += 1;
      else payoutsDeadLettered += 1;
      continue;
    }

    let txInfo: Awaited<ReturnType<typeof connection.getTransaction>> = null;
    try {
      txInfo = await connection.getTransaction(row.queueSignature, {
        maxSupportedTransactionVersion: 0,
      });
    } catch {
      payoutsSkipped += 1;
      continue;
    }

    // T0-6: a withdrawal IS an observable transfer (ETA→wallet), so the queue tx
    // on-chain without error confirms it — auto-clears a stuck 'pending' that
    // would otherwise lock the merchant out via the one-open-payout invariant.
    const action = decideReconcileAction("payout", txInfo, { agedOut });
    if (action === "leave_pending") {
      payoutsSkipped += 1;
      continue;
    }
    if (action === "confirm") {
      const flipped = await flip(
        row.id,
        "confirmed",
        "reconciler: withdraw queue tx on-chain → confirmed",
      );
      if (flipped.length === 0) payoutsSkipped += 1;
      else payoutsConfirmed += 1;
      continue;
    }
    if (action === "dead_letter") {
      const flipped = await flip(
        row.id,
        "uncertain",
        `reconciler: payout settlement unverified after ${DEAD_LETTER_AFTER_HOURS}h — manual review`,
      );
      if (flipped.length === 0) payoutsSkipped += 1;
      else payoutsDeadLettered += 1;
      continue;
    }
    // fail — withdraw queue tx errored; no cap to revert, merchant can retry.
    const flipped = await flip(
      row.id,
      "failed",
      "reconciler: withdraw queue tx failed on chain",
    );
    if (flipped.length === 0) payoutsSkipped += 1;
    else payoutsFailed += 1;
  }

  return {
    payoutsProcessed: rows.length,
    payoutsConfirmed,
    payoutsFailed,
    payoutsDeadLettered,
    payoutsSkipped,
  };
}

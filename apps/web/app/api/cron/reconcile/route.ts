import { Connection } from "@solana/web3.js";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { db, transactions, payouts } from "@/lib/db";
import { apiOk } from "@/lib/api";
import { env } from "@/lib/env";
import { cronAuthGuard } from "@/lib/cron-auth";
import { decideReconcileAction } from "@/lib/reconcile";
import { revertCapForPeriod } from "@/lib/budget-ops";

const MIN_AGE_SECONDS = 120;
// Past this age with no Helius confirm, a pending spend is dead-lettered to
// `uncertain` (manual review) instead of being abandoned pending forever.
const DEAD_LETTER_AFTER_HOURS = 24;
const BATCH_LIMIT = 50;

interface PendingRow {
  id: string;
  agentId: string;
  kind: string;
  amountUsdg: bigint;
  queueSignature: string | null;
  chargePeriodStart: Date | null;
  createdAt: Date;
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
      queueSignature: transactions.queueSignature,
      chargePeriodStart: transactions.chargePeriodStart,
      createdAt: transactions.createdAt,
    })
    .from(transactions)
    .where(
      // No upper age bound: aged-out rows must be reachable so they get
      // dead-lettered, not abandoned pending forever. Oldest first.
      // queue_signature may be NULL: an orphan pending row (sign route died
      // before recording it) must still be reachable so it gets dead-lettered.
      and(
        eq(transactions.status, "pending"),
        inArray(transactions.kind, ["spend", "deposit"]),
        lt(transactions.createdAt, sql`now() - interval '${sql.raw(`${MIN_AGE_SECONDS} seconds`)}'`),
      ),
    )
    .orderBy(asc(transactions.createdAt))
    .limit(BATCH_LIMIT)) as PendingRow[];

  if (candidates.length === 0) {
    return apiOk({
      ok: true,
      processed: 0,
      failed: 0,
      deadLettered: 0,
      skipped: 0,
      elapsedMs: Date.now() - startedAt,
    });
  }

  let failed = 0;
  let skipped = 0;
  let deadLettered = 0;

  for (const row of candidates) {
    // Orphan pending: the sign route died after inserting the row but before
    // recording a queue signature. No on-chain handle to check — once aged out,
    // dead-letter to uncertain (never revert: the mixer call may have fired).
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

    // Queue success doesn't prove funds landed, so never confirm here.
    const agedOut =
      row.createdAt.getTime() <
      Date.now() - DEAD_LETTER_AFTER_HOURS * 60 * 60 * 1000;
    const action = decideReconcileAction(txInfo, { agedOut });

    if (action === "leave_pending") {
      skipped += 1;
      continue;
    }

    if (action === "dead_letter") {
      // Aged out, settlement unprovable on-chain. Mark uncertain for manual
      // review — NEVER revert the cap (the spend may actually have settled).
      const flipped = await db
        .update(transactions)
        .set({
          status: "uncertain",
          memo: sql`COALESCE(${transactions.memo}, ${`reconciler: settlement unverified after ${DEAD_LETTER_AFTER_HOURS}h — manual review`})`,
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
      } else {
        console.warn(
          `[cron/reconcile] tx=${row.id} sig=${row.queueSignature.slice(0, 8)}… aged out → marked uncertain (manual review)`,
        );
        deadLettered += 1;
      }
      continue;
    }

    // fail_and_revert — queue tx errored on-chain.
    // WHERE status='pending' on the atomic flip kills the two-reconciler double-revert race.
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

    // Only spends touch the cap. Period-aware revert (integration-tested in
    // budget-ops): reverts only against the period the spend was charged in.
    // A failed deposit never debited a cap; its funds remain in the agent ATA
    // (recoverable — logged for the sweep follow-up), so there's nothing to revert.
    if (row.kind === "spend") {
      await revertCapForPeriod(db, {
        agentId: row.agentId,
        amount: row.amountUsdg,
        chargePeriodStart: row.chargePeriodStart,
        chargedAt: row.createdAt,
      });
    }
    console.log(
      `[cron/reconcile] tx=${row.id} kind=${row.kind} sig=${row.queueSignature.slice(0, 8)}… failed → marked failed` +
        (row.kind === "spend"
          ? " + cap reverted"
          : " (deposit; funds in agent ATA, recoverable)"),
    );
    failed += 1;
  }

  // Cash-out (payouts) live in their own table — reconcile them too, else a crash
  // between the ETA debit and the row-update strands the merchant in 'pending' AND
  // (via the one-open-payout invariant) blocks all their future cash-outs forever.
  const payoutSummary = await reconcilePayouts(connection);

  return apiOk({
    ok: true,
    processed: candidates.length,
    failed,
    deadLettered,
    skipped,
    ...payoutSummary,
    elapsedMs: Date.now() - startedAt,
  });
}

async function reconcilePayouts(connection: Connection): Promise<{
  payoutsProcessed: number;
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

  let payoutsFailed = 0;
  let payoutsDeadLettered = 0;
  let payoutsSkipped = 0;

  // Atomic flip guarded on status='pending' (kills a two-runner double-flip).
  const flip = async (id: string, status: "failed" | "uncertain", note: string) =>
    db
      .update(payouts)
      .set({
        status,
        memo: sql`COALESCE(${payouts.memo}, ${note})`,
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

    // Queue success never proves the withdraw finalized (MPC callback), so never
    // auto-confirm here. Aged + unprovable → uncertain; on-chain error → failed
    // (no debit landed → retryable; no cap to revert for a payout).
    const action = decideReconcileAction(txInfo, { agedOut });
    if (action === "leave_pending") {
      payoutsSkipped += 1;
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
    payoutsFailed,
    payoutsDeadLettered,
    payoutsSkipped,
  };
}

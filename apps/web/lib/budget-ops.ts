import { and, eq, sql } from "drizzle-orm";
import { budgets, type DB } from "@obscura-app/db";

// Cap ops on an injectable DB so they're integration-tested against real Postgres.
// Import tables from @obscura-app/db, not @/lib/db (avoids the env-bound singleton).

// Atomically debit the monthly cap; over-cap affects no rows. Returns the budget
// period the debit was charged against (period_start) so the caller can tag the
// spend with the exact period in the SAME statement — no TOCTOU against a lazy
// reset that could otherwise land between the debit and a separate period read.
// Returns null when over-cap (nothing debited).
export async function debitCap(
  db: DB,
  opts: { agentId: string; amount: bigint },
): Promise<Date | null> {
  const [row] = await db
    .update(budgets)
    .set({ spentUsdg: sql`${budgets.spentUsdg} + ${opts.amount}` })
    .where(
      sql`${budgets.agentId} = ${opts.agentId} AND ${budgets.spentUsdg} + ${opts.amount} <= ${budgets.capUsdg}`,
    )
    .returning({ periodStart: budgets.periodStart });
  return row?.periodStart ?? null;
}

// Revert a failed spend's cap, but only against the period it was charged in
// (skip if the budget reset since — avoids inflating the fresh period).
// Prefer the explicit charge_period_start tag (exact-period match); fall back to
// the created_at heuristic for legacy spends that predate the tag.
export async function revertCapForPeriod(
  db: DB,
  opts: {
    agentId: string;
    amount: bigint;
    chargePeriodStart?: Date | null;
    chargedAt: Date;
  },
): Promise<void> {
  const periodMatch =
    opts.chargePeriodStart != null
      ? eq(budgets.periodStart, opts.chargePeriodStart)
      : sql`${budgets.periodStart} <= ${opts.chargedAt}`;
  await db
    .update(budgets)
    .set({
      spentUsdg: sql`GREATEST(${budgets.spentUsdg} - ${opts.amount}, 0)`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(budgets.agentId, opts.agentId),
        eq(budgets.period, "monthly"),
        periodMatch,
      ),
    );
}

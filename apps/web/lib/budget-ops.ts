import { and, eq, sql } from "drizzle-orm";
import { budgets, type DB } from "@obscura-app/db";

// Cap ops on an injectable DB so they're integration-tested against real Postgres.
// Import tables from @obscura-app/db, not @/lib/db (avoids the env-bound singleton).

// Atomically debit the monthly cap; over-cap affects no rows. True if debited.
export async function debitCap(
  db: DB,
  opts: { agentId: string; amount: bigint },
): Promise<boolean> {
  const [row] = await db
    .update(budgets)
    .set({ spentUsdg: sql`${budgets.spentUsdg} + ${opts.amount}` })
    .where(
      sql`${budgets.agentId} = ${opts.agentId} AND ${budgets.spentUsdg} + ${opts.amount} <= ${budgets.capUsdg}`,
    )
    .returning({ id: budgets.id });
  return Boolean(row);
}

// Revert a failed spend's cap, but only against the period it was charged in
// (skip if the budget reset since — avoids inflating the fresh period).
export async function revertCapForPeriod(
  db: DB,
  opts: { agentId: string; amount: bigint; chargedAt: Date },
): Promise<void> {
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
        sql`${budgets.periodStart} <= ${opts.chargedAt}`,
      ),
    );
}

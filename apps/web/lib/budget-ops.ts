import { and, eq, sql } from "drizzle-orm";
import { budgets, type DB } from "@obscura-app/db";

// Money-path cap operations, taking an injectable DB so they're integration-
// tested against a real Postgres (pglite). Imports tables from @obscura-app/db
// (not @/lib/db) so importing this never constructs the env-bound singleton.

/**
 * Atomically debit the agent's monthly cap. The cap predicate lives in the SQL
 * WHERE, so an over-cap debit affects no rows. Returns true if debited.
 */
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

/**
 * Revert a failed spend's cap usage, but ONLY against the period it was charged
 * in: if the budget has since reset (periodStart now after the spend), skip —
 * reverting would under-count the fresh period and inflate the cap.
 */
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

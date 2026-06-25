import { and, eq, sql } from "drizzle-orm";
import { budgets, type DB } from "@obscura-app/db";

// Injectable DB so cap ops can be integration-tested against real Postgres.
// Accept a transaction handle too, so the caller can atomically pair a debit with
// the pending-row INSERT (T1-4).
type DBOrTx = DB | Parameters<Parameters<DB["transaction"]>[0]>[0];

// Atomically debit the monthly cap (over-cap hits no rows, returns null).
// Returns the charged period so the caller can tag the spend in the same
// statement — no TOCTOU against a concurrent budget reset.
export async function debitCap(
  db: DBOrTx,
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

// Refund a failed spend's cap, only against the period it was charged in (so a
// reset since then isn't inflated). Uses the charge_period_start tag, falling
// back to created_at for legacy spends.
export async function revertCapForPeriod(
  db: DBOrTx,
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

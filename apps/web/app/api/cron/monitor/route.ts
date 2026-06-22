import { and, eq, lt, sql } from "drizzle-orm";
import { db, transactions, payouts } from "@/lib/db";
import { apiOk } from "@/lib/api";
import { env } from "@/lib/env";
import { cronAuthGuard } from "@/lib/cron-auth";

// Read-only cron: counts unresolved payments and alerts (log + webhook) when
// money is wedged.
const STUCK_AFTER_MINUTES = 30;

// Slack-compatible {text} POST; never throws (alerting must not wedge the cron).
async function sendAlert(text: string): Promise<void> {
  if (!env.ALERT_WEBHOOK_URL) return;
  try {
    await fetch(env.ALERT_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch (err) {
    console.error("[monitor] alert webhook failed:", err);
  }
}

async function countWhere(...clauses: Parameters<typeof and>): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`cast(count(*) as integer)` })
    .from(transactions)
    .where(and(...clauses));
  return row?.n ?? 0;
}

// A stuck/uncertain payout wedges money and blocks the merchant's future
// cash-outs (one-open-payout invariant), so it must surface here.
async function countPayoutsWhere(
  ...clauses: Parameters<typeof and>
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`cast(count(*) as integer)` })
    .from(payouts)
    .where(and(...clauses));
  return row?.n ?? 0;
}

export async function GET(req: Request): Promise<Response> {
  const guard = cronAuthGuard(req);
  if (guard) return guard;

  const stuckCutoff = sql`now() - interval '${sql.raw(`${STUCK_AFTER_MINUTES} minutes`)}'`;

  const [
    stuckSpends,
    stuckDeposits,
    stuckTopups,
    uncertain,
    stuckPayouts,
    uncertainPayouts,
  ] = await Promise.all([
    countWhere(
      eq(transactions.status, "pending"),
      eq(transactions.kind, "spend"),
      lt(transactions.createdAt, stuckCutoff),
    ),
    countWhere(
      eq(transactions.status, "pending"),
      eq(transactions.kind, "deposit"),
      lt(transactions.createdAt, stuckCutoff),
    ),
    // Legacy Dodo top-ups — should be 0 once stragglers drain.
    countWhere(
      eq(transactions.status, "pending"),
      eq(transactions.kind, "topup"),
      lt(transactions.createdAt, stuckCutoff),
    ),
    // Dead-lettered txs awaiting manual resolution.
    countWhere(eq(transactions.status, "uncertain")),
    countPayoutsWhere(
      eq(payouts.status, "pending"),
      lt(payouts.createdAt, stuckCutoff),
    ),
    countPayoutsWhere(eq(payouts.status, "uncertain")),
  ]);

  const wedged =
    stuckSpends +
    stuckDeposits +
    stuckTopups +
    uncertain +
    stuckPayouts +
    uncertainPayouts;
  if (wedged > 0) {
    const summary =
      `money wedged — stuckSpends=${stuckSpends} stuckDeposits=${stuckDeposits} ` +
      `stuckTopups=${stuckTopups} uncertain=${uncertain} ` +
      `stuckPayouts=${stuckPayouts} uncertainPayouts=${uncertainPayouts}`;
    console.error(
      `[monitor] ALERT ${summary} (pending older than ${STUCK_AFTER_MINUTES}m or awaiting manual review)`,
    );
    await sendAlert(`:rotating_light: Obscura ${summary}`);
  }

  return apiOk({
    ok: true,
    stuckSpends,
    stuckDeposits,
    stuckTopups,
    uncertain,
    stuckPayouts,
    uncertainPayouts,
  });
}

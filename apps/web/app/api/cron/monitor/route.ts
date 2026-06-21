import { and, eq, lt, sql } from "drizzle-orm";
import { db, transactions } from "@/lib/db";
import { apiOk } from "@/lib/api";
import { cronAuthGuard } from "@/lib/cron-auth";

// "Shout when money is wedged." Read-only: counts payments that should have
// resolved but haven't, and logs an error-level ALERT (surfaces in log
// aggregation / external alerting) when anything is stuck. Run on a cron.
const STUCK_AFTER_MINUTES = 30;

async function countWhere(...clauses: Parameters<typeof and>): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`cast(count(*) as integer)` })
    .from(transactions)
    .where(and(...clauses));
  return row?.n ?? 0;
}

export async function GET(req: Request): Promise<Response> {
  const guard = cronAuthGuard(req);
  if (guard) return guard;

  const stuckCutoff = sql`now() - interval '${sql.raw(`${STUCK_AFTER_MINUTES} minutes`)}'`;

  const [stuckSpends, stuckTopups, uncertain] = await Promise.all([
    countWhere(
      eq(transactions.status, "pending"),
      eq(transactions.kind, "spend"),
      lt(transactions.createdAt, stuckCutoff),
    ),
    countWhere(
      eq(transactions.status, "pending"),
      eq(transactions.kind, "topup"),
      lt(transactions.createdAt, stuckCutoff),
    ),
    // Dead-lettered spends awaiting manual review.
    countWhere(eq(transactions.status, "uncertain")),
  ]);

  const wedged = stuckSpends + stuckTopups + uncertain;
  if (wedged > 0) {
    console.error(
      `[monitor] ALERT money wedged — stuckSpends=${stuckSpends} ` +
        `stuckTopups=${stuckTopups} uncertain=${uncertain} ` +
        `(pending older than ${STUCK_AFTER_MINUTES}m or awaiting manual review)`,
    );
  }

  return apiOk({ ok: true, stuckSpends, stuckTopups, uncertain });
}

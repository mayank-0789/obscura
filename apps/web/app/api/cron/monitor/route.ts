import { and, eq, lt, sql } from "drizzle-orm";
import { PublicKey } from "@obscura-app/solana";
import { db, transactions, payouts } from "@/lib/db";
import { apiOk } from "@/lib/api";
import { env } from "@/lib/env";
import { cronAuthGuard } from "@/lib/cron-auth";
import { getConnection } from "@/lib/solana";
import { heartbeatAgeMs } from "@/lib/ratelimit";

// Read-only cron: counts unresolved payments and alerts (log + webhook) when
// money is wedged.
const STUCK_AFTER_MINUTES = 30;
// T1-1: below this, treasury can't fund onboarding/gas/cash-out — alert.
const TREASURY_MIN_LAMPORTS = 0.5 * 1_000_000_000;
// T1-11: claim-daemon should run far more often than this; staleness = it's down.
const CLAIM_DAEMON_STALE_MS = 30 * 60 * 1000;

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

  // T1-1: treasury SOL exhaustion silently breaks ALL onboarding + gas + cash-out.
  let treasuryLamports: number | null = null;
  try {
    treasuryLamports = await getConnection().getBalance(
      new PublicKey(env.TREASURY_PUBLIC_KEY),
    );
    if (treasuryLamports < TREASURY_MIN_LAMPORTS) {
      const sol = (treasuryLamports / 1_000_000_000).toFixed(3);
      console.error(`[monitor] ALERT treasury SOL low: ${sol} SOL`);
      await sendAlert(
        `:rotating_light: Obscura treasury SOL low: ${sol} SOL — refill or onboarding/gas/cash-out will fail`,
      );
    }
  } catch (err) {
    console.error("[monitor] treasury balance check failed:", err);
  }

  // T1-11: a stale claim-daemon heartbeat = merchant earnings aren't being swept
  // into spendable balance (the root cause of unswept earnings). null = no Redis
  // (dev) → skip.
  const claimDaemonAgeMs = await heartbeatAgeMs("claim-daemon");
  const claimDaemonStale =
    claimDaemonAgeMs !== null && claimDaemonAgeMs > CLAIM_DAEMON_STALE_MS;
  if (claimDaemonStale) {
    const mins = Math.round((claimDaemonAgeMs as number) / 60000);
    console.error(`[monitor] ALERT claim-daemon stale: last run ${mins}m ago`);
    await sendAlert(
      `:rotating_light: Obscura claim-daemon stale (${mins}m) — merchant earnings may not be claimable`,
    );
  }

  return apiOk({
    ok: true,
    stuckSpends,
    stuckDeposits,
    stuckTopups,
    uncertain,
    stuckPayouts,
    uncertainPayouts,
    treasuryLamports,
    claimDaemonStale,
  });
}

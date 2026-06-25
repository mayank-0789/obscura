import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, payouts } from "@/lib/db";
import { env } from "@/lib/env";
import { constantTimeEqual } from "@/lib/secure-compare";

// Resolve a stuck cash-out after manual on-chain review:
//   confirm  — the withdrawal landed (ETA debited, funds reached the wallet).
//   writeoff — it did not (balance intact) → safe for the merchant to retry.
// Either way the row leaves the blocking state, unblocking the one-open-payout rule.
//
// T0-6: accepts 'pending' as well as 'uncertain'. Reconcile auto-confirms the
// common pending case off the queue tx; this is the break-glass for a pending the
// cron can't resolve (no queue sig, RPC dead) that would otherwise lock the
// merchant out forever via the one-open-payout invariant.
//
// SAFETY: only 'writeoff' after verifying on-chain the ETA was NOT debited,
// else the merchant's retry double-withdraws.
const Body = z.object({
  payoutId: z.string().uuid(),
  resolution: z.enum(["confirm", "writeoff"]),
});

export async function POST(req: Request) {
  if (!env.ADMIN_API_TOKEN) {
    return NextResponse.json(
      { error: "admin_disabled", message: "ADMIN_API_TOKEN not configured" },
      { status: 503 },
    );
  }
  const token = req.headers
    .get("authorization")
    ?.replace(/^Bearer\s+/i, "")
    .trim();
  if (!token || !constantTimeEqual(token, env.ADMIN_API_TOKEN)) {
    return NextResponse.json({ error: "invalid_token" }, { status: 401 });
  }

  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const [payout] = await db
    .select({ id: payouts.id, status: payouts.status })
    .from(payouts)
    .where(eq(payouts.id, body.payoutId))
    .limit(1);
  if (!payout) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (payout.status !== "uncertain" && payout.status !== "pending") {
    return NextResponse.json(
      {
        error: "not_resolvable",
        message: `payout is '${payout.status}'; only 'pending' or 'uncertain' rows can be resolved`,
      },
      { status: 409 },
    );
  }

  const nextStatus = body.resolution === "confirm" ? "confirmed" : "failed";
  const note =
    body.resolution === "confirm"
      ? `admin: resolved ${payout.status} → confirmed`
      : `admin: resolved ${payout.status} → written off (verified not debited)`;

  // Atomic WHERE status IN (pending,uncertain) guard makes concurrent resolutions
  // (and a racing reconcile flip) safe — only one writer wins.
  const [updated] = await db
    .update(payouts)
    .set({
      status: nextStatus,
      confirmedAt: body.resolution === "confirm" ? new Date() : null,
      memo: sql`COALESCE(${payouts.memo}, ${note})`,
    })
    .where(
      and(
        eq(payouts.id, payout.id),
        inArray(payouts.status, ["pending", "uncertain"]),
      ),
    )
    .returning({ id: payouts.id });
  if (!updated) return NextResponse.json({ error: "conflict" }, { status: 409 });

  return NextResponse.json({ ok: true, resolution: body.resolution });
}

import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { db, payouts } from "@/lib/db";
import { env } from "@/lib/env";
import { constantTimeEqual } from "@/lib/secure-compare";

// Resolve a dead-lettered ('uncertain') cash-out after manual review. A withdraw
// that threw or aged out can't be proven from here, so an operator checks the
// chain and decides:
//   confirm  — the withdrawal DID land (ETA debited, funds reached the wallet).
//   writeoff — it did NOT land (balance intact) → safe for the merchant to retry.
// Either way the row leaves 'uncertain', which unblocks the merchant's one-open-
// payout invariant. There is no cap to revert for a payout.
//
// SAFETY: 'writeoff' tells the merchant they can cash out again — only choose it
// after verifying on-chain that the ETA was NOT debited, else a retry double-withdraws.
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
  if (payout.status !== "uncertain") {
    return NextResponse.json(
      {
        error: "not_uncertain",
        message: `payout is '${payout.status}'; only 'uncertain' rows can be resolved`,
      },
      { status: 409 },
    );
  }

  const nextStatus = body.resolution === "confirm" ? "confirmed" : "failed";
  const note =
    body.resolution === "confirm"
      ? "admin: resolved uncertain → confirmed"
      : "admin: resolved uncertain → written off (verified not debited)";

  // Atomic WHERE status='uncertain' guard makes concurrent resolutions safe.
  const [updated] = await db
    .update(payouts)
    .set({
      status: nextStatus,
      confirmedAt: body.resolution === "confirm" ? new Date() : null,
      memo: sql`COALESCE(${payouts.memo}, ${note})`,
    })
    .where(and(eq(payouts.id, payout.id), eq(payouts.status, "uncertain")))
    .returning({ id: payouts.id });
  if (!updated) return NextResponse.json({ error: "conflict" }, { status: 409 });

  return NextResponse.json({ ok: true, resolution: body.resolution });
}

import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { db, transactions } from "@/lib/db";
import { env } from "@/lib/env";
import { revertCapForPeriod } from "@/lib/budget-ops";
import { constantTimeEqual } from "@/lib/secure-compare";

// Resolve a dead-lettered ('uncertain') transaction after manual review. Reconcile
// can't prove a mixer-hidden settlement on-chain, so an operator decides:
//   confirm  — it did land: keep the cap consumed, mark confirmed.
//   writeoff — it did not: mark failed; for a spend, revert the held cap.
const Body = z.object({
  transactionId: z.string().uuid(),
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

  const [tx] = await db
    .select({
      id: transactions.id,
      agentId: transactions.agentId,
      kind: transactions.kind,
      amountUsdg: transactions.amountUsdg,
      status: transactions.status,
      chargePeriodStart: transactions.chargePeriodStart,
      createdAt: transactions.createdAt,
    })
    .from(transactions)
    .where(eq(transactions.id, body.transactionId))
    .limit(1);
  if (!tx) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (tx.status !== "uncertain") {
    return NextResponse.json(
      {
        error: "not_uncertain",
        message: `tx is '${tx.status}'; only 'uncertain' rows can be resolved`,
      },
      { status: 409 },
    );
  }

  const nextStatus = body.resolution === "confirm" ? "confirmed" : "failed";
  const note =
    body.resolution === "confirm"
      ? "admin: resolved uncertain → confirmed"
      : "admin: resolved uncertain → written off";

  // Atomic WHERE status='uncertain' guard makes concurrent resolutions safe.
  const [updated] = await db
    .update(transactions)
    .set({
      status: nextStatus,
      confirmedAt: body.resolution === "confirm" ? new Date() : null,
      memo: sql`COALESCE(${transactions.memo}, ${note})`,
    })
    .where(and(eq(transactions.id, tx.id), eq(transactions.status, "uncertain")))
    .returning({ id: transactions.id });
  if (!updated) return NextResponse.json({ error: "conflict" }, { status: 409 });

  // Only a written-off spend releases its held cap (deposits never debit one).
  if (body.resolution === "writeoff" && tx.kind === "spend") {
    await revertCapForPeriod(db, {
      agentId: tx.agentId,
      amount: tx.amountUsdg,
      chargePeriodStart: tx.chargePeriodStart,
      chargedAt: tx.createdAt,
    });
  }

  return NextResponse.json({ ok: true, resolution: body.resolution });
}

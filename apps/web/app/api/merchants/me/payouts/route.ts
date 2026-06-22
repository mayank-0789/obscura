import { desc, eq } from "drizzle-orm";
import { db, payouts } from "@/lib/db";
import { apiOk } from "@/lib/api";
import { merchantAuthGuard } from "@/lib/merchant-auth";

const LIMIT = 20;

export async function GET(req: Request) {
  const ctx = await merchantAuthGuard(req);
  if (ctx instanceof Response) return ctx;

  const rows = await db
    .select({
      id: payouts.id,
      destinationWallet: payouts.destinationWallet,
      grossUsdg: payouts.grossUsdg,
      netUsdg: payouts.netUsdg,
      feeUsdg: payouts.feeUsdg,
      status: payouts.status,
      queueSignature: payouts.queueSignature,
      createdAt: payouts.createdAt,
      confirmedAt: payouts.confirmedAt,
    })
    .from(payouts)
    .where(eq(payouts.merchantId, ctx.merchant.id))
    .orderBy(desc(payouts.createdAt))
    .limit(LIMIT);

  return apiOk({
    payouts: rows.map((p) => ({
      ...p,
      grossUsdg: p.grossUsdg.toString(),
      netUsdg: p.netUsdg.toString(),
      feeUsdg: p.feeUsdg.toString(),
      createdAt: p.createdAt.toISOString(),
      confirmedAt: p.confirmedAt ? p.confirmedAt.toISOString() : null,
    })),
  });
}

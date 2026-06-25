import { apiError, apiOk } from "@/lib/api";
import { merchantAuthGuard } from "@/lib/merchant-auth";
import { getMerchantWithdrawable } from "@/lib/merchant-queries";

// "Earned" and "available to withdraw" are derived from our ledger, not the
// on-chain ETA: notes are claimed into the ETA only at cash-out, so the ETA reads
// ~0 most of the time and would under-report. Ledger math is also instant (no RPC),
// which suits the dashboard's frequent poll. The cash-out route still gates the
// actual withdrawal against the real ETA balance.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const ctx = await merchantAuthGuard(req);
  if (ctx instanceof Response) return ctx;

  try {
    const { earnedUsdg, availableUsdg } = await getMerchantWithdrawable({
      merchantId: ctx.merchant.id,
      etaAddress: ctx.merchant.etaAddress,
    });
    return apiOk({ earnedUsdg, availableUsdg });
  } catch (err) {
    console.error(`[merchants/balance] merchant=${ctx.merchant.id} failed:`, err);
    return apiError("server_error", "could not read balance");
  }
}

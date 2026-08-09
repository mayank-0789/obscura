import { apiError, apiOk } from "@/lib/api";
import { merchantAuthGuard } from "@/lib/merchant-auth";
import { allReceivingAddresses } from "@/lib/merchant-identity";
import { getMerchantWithdrawable } from "@/lib/merchant-queries";

// Earned + available come from our ledger, not the ETA (which reads ~0 until a
// cash-out claims notes in). Instant, no RPC; cash-out still gates on the real ETA.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const ctx = await merchantAuthGuard(req);
  if (ctx instanceof Response) return ctx;

  try {
    const { earnedUsdg, availableUsdg } = await getMerchantWithdrawable({
      merchantId: ctx.merchant.id,
      etaAddress: allReceivingAddresses(ctx.merchant),
    });
    return apiOk({ earnedUsdg, availableUsdg });
  } catch (err) {
    console.error(`[merchants/balance] merchant=${ctx.merchant.id} failed:`, err);
    return apiError("server_error", "could not read balance");
  }
}

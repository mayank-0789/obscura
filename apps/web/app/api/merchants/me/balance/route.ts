import { apiError, apiOk } from "@/lib/api";
import { merchantAuthGuard } from "@/lib/merchant-auth";
import { getEncryptedBalance } from "@/lib/umbra";

// On-chain ETA balance = the true cash-out-able amount (claimed-in funds only),
// distinct from earnings stats. Separate endpoint (one RPC) so the dashboard's
// 10s poll doesn't pay for it — the cash-out page fetches this on demand.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const ctx = await merchantAuthGuard(req);
  if (ctx instanceof Response) return ctx;

  try {
    const balance = (await getEncryptedBalance("merchant", ctx.merchant.id)) ?? 0n;
    return apiOk({ availableUsdg: balance.toString() });
  } catch (err) {
    console.error(`[merchants/balance] merchant=${ctx.merchant.id} failed:`, err);
    return apiError("server_error", "could not read balance");
  }
}

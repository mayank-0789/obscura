import { eq } from "drizzle-orm";
import { z } from "zod";
import { PublicKey } from "@obscura-app/solana";
import { db, merchants } from "@/lib/db";
import { apiError, apiOk } from "@/lib/api";
import { merchantAuthGuard } from "@/lib/merchant-auth";
import { allReceivingAddresses } from "@/lib/merchant-identity";
import { getMerchantStats } from "@/lib/merchant-queries";

export async function GET(req: Request) {
  const ctx = await merchantAuthGuard(req);
  if (ctx instanceof Response) return ctx;

  const stats = await getMerchantStats(allReceivingAddresses(ctx.merchant));
  return apiOk({
    merchant: {
      id: ctx.merchant.id,
      name: ctx.merchant.name,
      etaAddress: ctx.merchant.etaAddress,
      payoutWallet: ctx.merchant.payoutWallet,
      createdAt: ctx.merchant.createdAt,
    },
    stats,
  });
}

const PatchBody = z.object({
  // Wallet funds are withdrawn to at cash-out. Validated as a real pubkey.
  payoutWallet: z.string().trim().min(32).max(44),
});

export async function PATCH(req: Request) {
  const ctx = await merchantAuthGuard(req);
  if (ctx instanceof Response) return ctx;

  // Session-only: an mk_ key must not be able to redirect where money lands.
  if (ctx.authMode !== "session") return apiError("forbidden");

  let body: z.infer<typeof PatchBody>;
  try {
    body = PatchBody.parse(await req.json());
  } catch {
    return apiError("bad_request");
  }

  let payoutWallet: string;
  try {
    payoutWallet = new PublicKey(body.payoutWallet).toBase58();
  } catch {
    return apiError("bad_request", "payoutWallet is not a valid Solana address");
  }

  const [updated] = await db
    .update(merchants)
    .set({ payoutWallet, updatedAt: new Date() })
    .where(eq(merchants.id, ctx.merchant.id))
    .returning({ payoutWallet: merchants.payoutWallet });
  if (!updated) return apiError("server_error");

  return apiOk({ payoutWallet: updated.payoutWallet });
}

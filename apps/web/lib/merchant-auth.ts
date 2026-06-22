import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  db,
  merchants,
  merchantApiKeys,
  type Merchant,
  type User,
} from "@/lib/db";
import { apiError } from "@/lib/api";
import { AuthError, loadUserByAuthId, requireAuth } from "@/lib/auth";
import { checkLimit } from "@/lib/ratelimit";
import { clientIp } from "@/lib/client-ip";
import {
  hashMerchantApiKey,
  MERCHANT_KEY_PREFIX,
} from "@/lib/merchant-keys";

export type MerchantAuthErrorCode =
  | "missing_token"
  | "invalid_token"
  | "user_not_synced"
  | "not_found"
  | "rate_limited";

export class MerchantAuthError extends Error {
  constructor(public readonly code: MerchantAuthErrorCode) {
    super(code);
    this.name = "MerchantAuthError";
  }
}

/** `user` is null for mk_ Bearer callers; query by `merchant.ownerUserId` if needed. */
export type MerchantContext = {
  merchant: Merchant;
  user: User | null;
  authMode: "session" | "api_key";
};

/** Dual-mode: `mk_` Bearer → API-key lookup; otherwise the SIWS session cookie. */
export async function requireMerchant(req: Request): Promise<MerchantContext> {
  const token = req.headers
    .get("authorization")
    ?.replace(/^Bearer\s+/i, "")
    .trim();

  if (token && token.startsWith(MERCHANT_KEY_PREFIX)) {
    // Throttle API-key auth per IP — bounds hammering / unthrottled DB load on
    // this lookup path. Generous: mk_ is low-QPS management traffic, not a hot path.
    const ip = clientIp(
      req.headers.get("x-forwarded-for"),
      req.headers.get("x-real-ip"),
    );
    if (!(await checkLimit("merchant-api-key-auth", ip, 300, "1 m"))) {
      throw new MerchantAuthError("rate_limited");
    }
    return resolveByApiKey(token);
  }
  return resolveBySession();
}

async function resolveByApiKey(token: string): Promise<MerchantContext> {
  const keyHash = hashMerchantApiKey(token);
  const rows = await db
    .select({
      merchant: merchants,
      keyId: merchantApiKeys.id,
    })
    .from(merchantApiKeys)
    .innerJoin(merchants, eq(merchants.id, merchantApiKeys.merchantId))
    .where(
      and(
        eq(merchantApiKeys.keyHash, keyHash),
        isNull(merchantApiKeys.revokedAt),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) throw new MerchantAuthError("invalid_token");

  // Throttled lastUsedAt bump: only when stale (>5m). A hot key would otherwise
  // double every request's write load. Conditional UPDATE — no extra read.
  void db
    .update(merchantApiKeys)
    .set({ lastUsedAt: new Date() })
    .where(
      and(
        eq(merchantApiKeys.id, row.keyId),
        sql`(${merchantApiKeys.lastUsedAt} is null or ${merchantApiKeys.lastUsedAt} < now() - interval '5 minutes')`,
      ),
    )
    .catch((err) => {
      console.error("[merchant-auth] lastUsedAt bump failed:", err);
    });

  return { merchant: row.merchant, user: null, authMode: "api_key" };
}

async function resolveBySession(): Promise<MerchantContext> {
  let sub: string;
  try {
    sub = (await requireAuth()).sub;
  } catch (err) {
    if (err instanceof AuthError) throw new MerchantAuthError("missing_token");
    throw err;
  }

  let user: User;
  try {
    user = await loadUserByAuthId(sub);
  } catch (err) {
    if (err instanceof AuthError && err.code === "user_not_synced") {
      throw new MerchantAuthError("user_not_synced");
    }
    throw err;
  }

  const [merchant] = await db
    .select()
    .from(merchants)
    .where(eq(merchants.ownerUserId, user.id))
    .limit(1);
  if (!merchant) throw new MerchantAuthError("not_found");

  return { merchant, user, authMode: "session" };
}

export async function merchantAuthGuard(
  req: Request,
): Promise<MerchantContext | Response> {
  try {
    return await requireMerchant(req);
  } catch (err) {
    if (err instanceof MerchantAuthError) {
      return apiError(err.code);
    }
    throw err;
  }
}

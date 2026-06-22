import "server-only";
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { db, users, type User } from "@/lib/db";
import { apiError } from "@/lib/api";
import { verifySessionToken, SESSION_COOKIE } from "@/lib/siws-session";

export type AuthErrorCode =
  | "missing_token"
  | "invalid_token"
  | "user_not_synced";

const AUTH_ERROR_MESSAGES: Record<AuthErrorCode, string> = {
  missing_token: "No active session.",
  invalid_token: "Session is invalid or expired.",
  user_not_synced: "User row not found for the authenticated session.",
};

export class AuthError extends Error {
  constructor(public readonly code: AuthErrorCode) {
    super(AUTH_ERROR_MESSAGES[code]);
    this.name = "AuthError";
  }
}

/** SIWS session (HMAC cookie) → wallet pubkey. Distinct from the pk_/mk_ Bearer
 *  API-key guards. No email — wallets don't have one. */
export async function requireAuth(_req?: Request): Promise<{ sub: string }> {
  void _req;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = verifySessionToken(token);
  if (!session) throw new AuthError("missing_token");
  return { sub: session.sub };
}

/** Wallet pubkey (authId) → DB row. Split from `requireUser` for dual-auth reuse. */
export async function loadUserByAuthId(authId: string): Promise<User> {
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.authId, authId))
    .limit(1);
  if (!user) throw new AuthError("user_not_synced");
  return user;
}

/** Session + user-row lookup. Throws `user_not_synced` → client recovers via /api/auth/sync. */
export async function requireUser(req?: Request): Promise<User> {
  const { sub } = await requireAuth(req);
  return loadUserByAuthId(sub);
}

/** Returns user or an error Response. */
export async function authGuard(req?: Request): Promise<User | Response> {
  try {
    return await requireUser(req);
  } catch (err) {
    if (err instanceof AuthError) return apiError(err.code);
    throw err;
  }
}

import { db, users } from "@/lib/db";
import { requireAuth, AuthError } from "@/lib/auth";
import { apiError, apiOk } from "@/lib/api";
import { checkLimit } from "@/lib/ratelimit";

// Upsert the user row keyed by wallet pubkey (authId) on sign-in. Atomic
// INSERT...ON CONFLICT so concurrent rapid-remount syncs don't race.
export async function POST(req: Request) {
  let sub: string;
  try {
    ({ sub } = await requireAuth(req));
  } catch (err) {
    if (err instanceof AuthError) return apiError(err.code);
    throw err;
  }

  // Idempotent self-upsert, but still the lone authenticated write without a
  // limit — cap rapid remounts/abuse per identity.
  if (!(await checkLimit("auth-sync", sub, 30, "1 m"))) {
    return apiError("rate_limited");
  }

  try {
    const [user] = await db
      .insert(users)
      .values({ authId: sub, phone: null })
      .onConflictDoUpdate({
        target: users.authId,
        set: { updatedAt: new Date() },
      })
      .returning();

    return apiOk({ user });
  } catch (err) {
    console.error("[auth/sync]", err);
    return apiError("server_error");
  }
}

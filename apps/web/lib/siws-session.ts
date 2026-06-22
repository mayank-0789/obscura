import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

// App session for SIWS: an HMAC-signed cookie (keyed by AUTH_SECRET), not a
// third-party session lib. Source of truth for "who is logged in" — the client
// wallet pubkey is UX only and never trusted for auth.

export const SESSION_COOKIE = "obscura_session";
export const SESSION_MAX_AGE_S = 7 * 24 * 60 * 60; // 7 days

type SessionPayload = { sub: string; iat: number };

function sign(body: string): string {
  return createHmac("sha256", env.AUTH_SECRET).update(body).digest("base64url");
}

/** `base64url(payload).hmac` keyed to the verified wallet pubkey. */
export function createSessionToken(pubkey: string): string {
  const payload: SessionPayload = {
    sub: pubkey,
    iat: Math.floor(Date.now() / 1000),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

/** Returns `{ sub }` for a valid, unexpired, untampered token; else null. */
export function verifySessionToken(
  token: string | undefined,
): { sub: string } | null {
  if (!token) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = sign(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let payload: SessionPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof payload.sub !== "string" || typeof payload.iat !== "number") {
    return null;
  }
  if (Date.now() / 1000 - payload.iat > SESSION_MAX_AGE_S) return null;
  return { sub: payload.sub };
}

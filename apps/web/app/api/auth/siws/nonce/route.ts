import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { issueNonce, checkLimit } from "@/lib/ratelimit";
import { clientIp } from "@/lib/client-ip";
import { env } from "@/lib/env";

// Build the SolanaSignInInput the wallet signs. The nonce is server-issued and
// single-use (consumed at /verify) — the replay defense.
const NONCE_TTL_MS = 5 * 60 * 1000;

export async function GET(req: Request) {
  const ip = clientIp(
    req.headers.get("x-forwarded-for"),
    req.headers.get("x-real-ip"),
  );
  if (!(await checkLimit("siws-nonce", ip, 60, "1 m"))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const url = new URL(req.url);
  const nonce = randomBytes(16).toString("hex"); // 32 alphanumeric chars
  await issueNonce(nonce, NONCE_TTL_MS);

  const now = Date.now();
  const input = {
    domain: url.host,
    statement: "Sign in to Obscura.",
    uri: url.origin,
    version: "1",
    chainId:
      env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" ? "mainnet" : "devnet",
    nonce,
    issuedAt: new Date(now).toISOString(),
    expirationTime: new Date(now + NONCE_TTL_MS).toISOString(),
  };
  return NextResponse.json(input);
}

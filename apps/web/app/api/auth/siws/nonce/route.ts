import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { issueNonce, checkLimit } from "@/lib/ratelimit";
import { clientIp } from "@/lib/client-ip";
import { env } from "@/lib/env";

// Nonce is server-issued and single-use (consumed at /verify) — replay defense.
const NONCE_TTL_MS = 5 * 60 * 1000;

export async function GET(req: Request) {
  const ip = clientIp(
    req.headers.get("x-forwarded-for"),
    req.headers.get("x-real-ip"),
  );
  if (!(await checkLimit("siws-nonce", ip, 60, "1 m"))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  // Bind the SIWS message to the app's configured public origin, NOT req.url:
  // behind Cloudflare/Railway the request host is the internal container
  // (localhost:8080), which the wallet rejects as a domain mismatch against the
  // real origin the user is on.
  const appUrl = new URL(env.NEXT_PUBLIC_APP_URL);
  const nonce = randomBytes(16).toString("hex"); // 32 alphanumeric chars
  await issueNonce(nonce, NONCE_TTL_MS);

  const now = Date.now();
  const input = {
    domain: appUrl.host,
    statement: "Sign in to Obscura.",
    uri: appUrl.origin,
    version: "1",
    chainId:
      env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" ? "mainnet" : "devnet",
    nonce,
    issuedAt: new Date(now).toISOString(),
    expirationTime: new Date(now + NONCE_TTL_MS).toISOString(),
  };
  return NextResponse.json(input);
}

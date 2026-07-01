import { NextResponse } from "next/server";
import { PublicKey } from "@obscura-app/solana";
import { verifySignIn } from "@solana/wallet-standard-util";
import type {
  SolanaSignInInput,
  SolanaSignInOutput,
} from "@solana/wallet-standard-features";
import { consumeNonce, checkLimit } from "@/lib/ratelimit";
import { clientIp } from "@/lib/client-ip";
import {
  createSessionToken,
  SESSION_COOKIE,
  SESSION_MAX_AGE_S,
} from "@/lib/siws-session";
import { env } from "@/lib/env";

// issuedAt freshness tolerance (clock skew).
const ISSUED_AT_TOLERANCE_MS = 10 * 60 * 1000;

export async function POST(req: Request) {
  const ip = clientIp(
    req.headers.get("x-forwarded-for"),
    req.headers.get("x-real-ip"),
  );
  if (!(await checkLimit("siws-verify", ip, 30, "1 m"))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  let body: {
    input?: SolanaSignInInput;
    output?: {
      account?: { publicKey?: number[]; address?: string };
      signature?: number[];
      signedMessage?: number[];
    };
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const { input, output } = body;
  if (
    !input ||
    !output?.account?.publicKey ||
    !output.account.address ||
    !output.signature ||
    !output.signedMessage
  ) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  // Rehydrate the Uint8Arrays the client sent as number[] (JSON drops them).
  // chains/features are required by the type but unused by verifySignIn.
  const rehydrated: SolanaSignInOutput = {
    account: {
      address: output.account.address,
      publicKey: new Uint8Array(output.account.publicKey),
      chains: [],
      features: [],
    },
    signature: new Uint8Array(output.signature),
    signedMessage: new Uint8Array(output.signedMessage),
  };

  // verifySignIn rebuilds the SIWS message from `input` and checks the
  // Ed25519 signature against the pubkey.
  if (!verifySignIn(input, rehydrated)) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  // Checks verifySignIn does NOT do — enforce them here. Use the configured
  // public origin (not req.url, which is the internal container host behind the
  // proxy) so this matches the domain the nonce route issued + the wallet signed.
  const expectedHost = new URL(env.NEXT_PUBLIC_APP_URL).host;
  if (input.domain !== expectedHost) {
    return NextResponse.json({ error: "domain_mismatch" }, { status: 401 });
  }
  const issuedMs = input.issuedAt ? Date.parse(input.issuedAt) : NaN;
  if (
    !Number.isFinite(issuedMs) ||
    Math.abs(Date.now() - issuedMs) > ISSUED_AT_TOLERANCE_MS
  ) {
    return NextResponse.json({ error: "stale_request" }, { status: 401 });
  }
  if (input.expirationTime) {
    const expMs = Date.parse(input.expirationTime);
    if (Number.isFinite(expMs) && Date.now() > expMs) {
      return NextResponse.json({ error: "expired" }, { status: 401 });
    }
  }
  if (!input.nonce || !(await consumeNonce(input.nonce))) {
    return NextResponse.json({ error: "nonce_invalid" }, { status: 401 });
  }

  // CRITICAL: derive the session subject from the verified publicKey, never the
  // client-supplied `address` (verifySignIn checks neither). Otherwise an attacker
  // could sign with their own key but claim a victim's address.
  const pubkey = new PublicKey(rehydrated.account.publicKey).toBase58();
  if (output.account.address !== pubkey) {
    return NextResponse.json({ error: "address_mismatch" }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true, pubkey });
  res.cookies.set(SESSION_COOKIE, createSessionToken(pubkey), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_S,
  });
  return res;
}

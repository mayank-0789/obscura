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

  // Rehydrate the Uint8Arrays the client sent as number[] (don't survive JSON).
  // chains/features are required by the WalletAccount type but unused by
  // verifySignIn (it only needs publicKey + the signed message + signature).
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

  // verifySignIn reconstructs the SIWS message from `input`, confirms the wallet
  // signed exactly that, and checks the Ed25519 signature against the pubkey.
  if (!verifySignIn(input, rehydrated)) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  // Checks verifySignIn does NOT do — enforce them here.
  const expectedHost = new URL(req.url).host;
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

  // CRITICAL: the session subject MUST be the signature-verified publicKey, NOT
  // the client-supplied `address` field (which verifySignIn does not check), and
  // NOT the `address` line inside the signed message (we issue no `input.address`,
  // so verifySignIn never binds it either). Deriving `sub` from publicKey below is
  // the whole defense — never trust either `address` value. Otherwise an attacker
  // could sign with their own key but claim a victim's address and be minted a
  // session for the victim.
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

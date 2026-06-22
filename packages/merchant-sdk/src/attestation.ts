import { PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";

// Fields Obscura signs so the merchant can verify a payment the mixer hides on-chain.
export type AttestationFields = {
  network: string;
  asset: string;
  amount: string;
  recipient: string;
  resource: string;
  queueSignature: string;
  // "" until the MPC callback lands. Signed in so a borrowed envelope can't have
  // a foreign callbackSignature swapped in.
  callbackSignature: string;
  attestedAt: string; // unix-ms string, for freshness
};

/**
 * Canonical signed/verified message. MUST be byte-identical to the backend's
 * builder (a golden test vector guards drift). v2 binds callbackSignature.
 */
export function buildAttestationMessage(f: AttestationFields): string {
  return (
    "obscura-attestation-v2\n" +
    `network:${f.network}\n` +
    `asset:${f.asset}\n` +
    `amount:${f.amount}\n` +
    `recipient:${f.recipient}\n` +
    `resource:${f.resource}\n` +
    `queueSignature:${f.queueSignature}\n` +
    `callbackSignature:${f.callbackSignature}\n` +
    `attestedAt:${f.attestedAt}`
  );
}

/** Tolerated clock skew for a future-dated attestedAt, ms. */
const CLOCK_SKEW_MS = 60_000;

/** Envelope fields checkAttestation reads. */
export type AttestationEnvelope = {
  network: string;
  asset: string;
  amount: string;
  recipientEtaAddress: string;
  resource: string;
  queueSignature: string;
  callbackSignature?: string;
  attestation?: string;
  attestedAt?: string;
};

export type AttestationCheckResult = { ok: true } | { ok: false; reason: string };

/**
 * Full attestation gate: presence → numeric timestamp → freshness → signature.
 * `nowMs` is injected so this stays pure and testable. Used by verifyEnvelope.
 */
export function checkAttestation(
  envelope: AttestationEnvelope,
  publicKeyB58: string,
  maxAgeMs: number,
  nowMs: number,
): AttestationCheckResult {
  if (!envelope.attestation || !envelope.attestedAt) {
    return { ok: false, reason: "missing Obscura attestation" };
  }
  // Strict integer string — Number() would also accept "1e20", " 12 ", "0x..".
  if (!/^\d+$/.test(envelope.attestedAt)) {
    return { ok: false, reason: "attestation timestamp is not a number" };
  }
  const attestedAtMs = Number(envelope.attestedAt);
  if (!Number.isFinite(attestedAtMs)) {
    return { ok: false, reason: "attestation timestamp is not a number" };
  }
  const age = nowMs - attestedAtMs;
  if (age > maxAgeMs) return { ok: false, reason: "attestation expired" };
  if (age < -CLOCK_SKEW_MS) {
    return { ok: false, reason: "attestation timestamp is in the future" };
  }
  const ok = verifyAttestation(
    {
      network: envelope.network,
      asset: envelope.asset,
      amount: envelope.amount,
      recipient: envelope.recipientEtaAddress,
      resource: envelope.resource,
      queueSignature: envelope.queueSignature,
      callbackSignature: envelope.callbackSignature ?? "",
      attestedAt: envelope.attestedAt,
    },
    envelope.attestation,
    publicKeyB58,
  );
  return ok ? { ok: true } : { ok: false, reason: "invalid Obscura attestation" };
}

/**
 * Verify an Obscura attestation. Returns false (never throws) on malformed
 * input — a bad signature or pubkey is a failure, not a crash.
 */
export function verifyAttestation(
  fields: AttestationFields,
  signatureB64: string,
  publicKeyB58: string,
): boolean {
  try {
    const message = Buffer.from(buildAttestationMessage(fields), "utf8");
    const signature = Buffer.from(signatureB64, "base64");
    if (signature.length !== nacl.sign.signatureLength) return false;
    const publicKey = new PublicKey(publicKeyB58).toBytes();
    return nacl.sign.detached.verify(
      new Uint8Array(message),
      new Uint8Array(signature),
      publicKey,
    );
  } catch {
    return false;
  }
}

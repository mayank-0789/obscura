import { PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";

/**
 * Fields covered by the Obscura payment attestation. The Obscura backend signs
 * these (it holds the decrypted truth the mixer hides on-chain); the merchant
 * verifies the signature against Obscura's published public key. This is the
 * trust anchor for S2 — the mixer makes on-chain recipient/amount verification
 * impossible, so we rely on Obscura's signed attestation instead.
 */
export type AttestationFields = {
  network: string;
  asset: string;
  amount: string;
  recipient: string;
  resource: string;
  queueSignature: string;
  /** Stringified unix-ms timestamp the backend signed at (freshness). */
  attestedAt: string;
};

/**
 * Canonical message that gets signed/verified. MUST be byte-identical to the
 * backend's builder — the golden test vector (pinned in both packages) guards
 * against drift. Versioned so the format can evolve.
 */
export function buildAttestationMessage(f: AttestationFields): string {
  return (
    "obscura-attestation-v1\n" +
    `network:${f.network}\n` +
    `asset:${f.asset}\n` +
    `amount:${f.amount}\n` +
    `recipient:${f.recipient}\n` +
    `resource:${f.resource}\n` +
    `queueSignature:${f.queueSignature}\n` +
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
  attestation?: string;
  attestedAt?: string;
};

export type AttestationCheckResult = { ok: true } | { ok: false; reason: string };

/**
 * Full payment-attestation gate: presence → numeric timestamp → freshness (with
 * a small future-skew guard) → signature. `nowMs` is injected so this is pure
 * and unit-testable. Used by verifyEnvelope.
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
      attestedAt: envelope.attestedAt,
    },
    envelope.attestation,
    publicKeyB58,
  );
  return ok ? { ok: true } : { ok: false, reason: "invalid Obscura attestation" };
}

/**
 * Verify an Obscura attestation. Returns false (never throws) on any malformed
 * input — a bad signature or pubkey is a verification failure, not a crash.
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

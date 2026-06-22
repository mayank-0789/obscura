import nacl from "tweetnacl";
import { PublicKey } from "@solana/web3.js";

/**
 * Fields the Obscura backend signs so a merchant can verify a payment it cannot
 * see on-chain (the mixer encrypts recipient + amount). The merchant verifies
 * this signature against Obscura's published public key. See S2 in the beta plan.
 */
export type AttestationFields = {
  network: string;
  asset: string;
  amount: string;
  recipient: string;
  resource: string;
  queueSignature: string;
  /** "" when the MPC callback hasn't landed yet (bound so it can't be swapped). */
  callbackSignature: string;
  /** Stringified unix-ms timestamp (freshness). */
  attestedAt: string;
};

/**
 * Canonical signed message. MUST stay byte-identical to the merchant SDK's
 * `buildAttestationMessage` — the shared golden test vector guards against drift.
 * v2 binds callbackSignature.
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

/**
 * Sign an attestation with the Obscura ed25519 secret key (base64-encoded
 * 64-byte tweetnacl secretKey). Returns the base64 signature to embed in the
 * payment envelope.
 */
export function signAttestation(
  fields: AttestationFields,
  secretKeyB64: string,
): string {
  const message = Buffer.from(buildAttestationMessage(fields), "utf8");
  const secretKey = Buffer.from(secretKeyB64, "base64");
  const signature = nacl.sign.detached(
    new Uint8Array(message),
    new Uint8Array(secretKey),
  );
  return Buffer.from(signature).toString("base64");
}

/**
 * Derive the base58 public key from the base64 secret key, so the deployment can
 * publish it for merchants to set as `obscuraAttestationPublicKey`. A tweetnacl
 * ed25519 secretKey is 64 bytes = seed(32) ++ publicKey(32).
 */
export function getAttestationPublicKey(secretKeyB64: string): string {
  const secretKey = Buffer.from(secretKeyB64, "base64");
  return new PublicKey(secretKey.subarray(32, 64)).toBase58();
}

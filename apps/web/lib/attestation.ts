import nacl from "tweetnacl";
import { PublicKey } from "@solana/web3.js";

/**
 * Fields Obscura signs so a merchant can verify a payment it can't see on-chain
 * (the mixer hides recipient + amount). Merchant checks it against our pubkey.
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

/** Canonical signed message. MUST stay byte-identical to the merchant SDK's
 *  `buildAttestationMessage` (a shared golden test guards against drift). */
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

/** Sign an attestation with the ed25519 secret (base64 64-byte key). Returns the
 *  base64 signature to embed in the payment envelope. */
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

/** Derive the base58 pubkey to publish for merchants. An ed25519 secret is 64
 *  bytes = seed(32) ++ publicKey(32). */
export function getAttestationPublicKey(secretKeyB64: string): string {
  const secretKey = Buffer.from(secretKeyB64, "base64");
  return new PublicKey(secretKey.subarray(32, 64)).toBase58();
}

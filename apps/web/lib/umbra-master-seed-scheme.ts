import "server-only";

import { createHash } from "node:crypto";
import { masterSeedSchemeCurrent } from "@umbra-privacy/sdk/master-seed-schemes";

/**
 * Guards the one Umbra input that can orphan every encrypted balance we hold.
 *
 * Umbra derives the master seed from a SIGNATURE over a fixed consent message:
 *
 *     masterSeed = kmac256(MASTER_SEED_DOMAIN, sign(UMBRA_MESSAGE_TO_SIGN))
 *
 * and every viewing/decryption key hangs off that seed. The message is NOT stable across
 * SDK releases — `@umbra-privacy/sdk/master-seed-schemes` ships four distinct historical
 * messages (v1 @1.0.0-2.0.0, v2 @2.0.1-3.0.0, v4 @4.0.0, and the current one), which is
 * why `withMasterSeedScheme()` and `getSchemeMasterSeed()` exist at all.
 *
 * We call `getUmbraClient()` without pinning a scheme, so we get
 * `masterSeedSchemeCurrent` — whose `id` is the literal string "current", a MOVING TARGET
 * rather than a version. There is no stable `v5` id to pin to yet, so the pin has to be
 * on the message content itself.
 *
 * Why this is worth a hard failure: if the message changes, the derived signer — and so
 * the ETA address — is UNCHANGED, because the address is just the signer's ed25519 public
 * key. Only the viewing keys move. Nothing 404s, no balance query errors; the account
 * simply reads as empty. A silent zero is the worst possible failure for a payment rail,
 * so this turns an SDK bump into a loud, immediate error instead.
 *
 * If this assertion fires after a deliberate SDK upgrade, DO NOT just update the constant.
 * Existing balances were encrypted under the OLD seed and must be migrated (or the client
 * pinned to the old scheme via `withMasterSeedScheme`) before the new message is adopted.
 */

/** Exact SDK version this digest was captured from. Pinned (no caret) in package.json. */
export const PINNED_UMBRA_SDK_VERSION = "5.0.0-rc.6" as const;

/** sha256 of `masterSeedSchemeCurrent.messageToSign` as published by that version. */
export const PINNED_MASTER_SEED_MESSAGE_SHA256 =
  "75ef98cdd569835a147bb74e211922a2c70212030759f58b4dd21638d8a67021" as const;

/** Byte length of that message — a cheap second signal when a digest mismatch is reported. */
export const PINNED_MASTER_SEED_MESSAGE_LENGTH = 1704 as const;

export class MasterSeedSchemeDriftError extends Error {
  readonly expected: string;
  readonly actual: string;

  constructor(expected: string, actual: string, actualLength: number) {
    super(
      `[umbra/master-seed] REFUSING to build a client: the Umbra consent message changed.\n` +
        `  expected sha256 ${expected} (len ${PINNED_MASTER_SEED_MESSAGE_LENGTH}, @umbra-privacy/sdk ${PINNED_UMBRA_SDK_VERSION})\n` +
        `  actual   sha256 ${actual} (len ${actualLength})\n` +
        `Every master seed — and so every viewing key — derives from a signature over this\n` +
        `message. A different message yields a different seed, the ETA addresses stay the\n` +
        `same, and all existing encrypted balances would read as EMPTY rather than error.\n` +
        `Migrate existing balances or pin the old scheme with withMasterSeedScheme() before\n` +
        `updating PINNED_MASTER_SEED_MESSAGE_SHA256.`,
    );
    this.name = "MasterSeedSchemeDriftError";
    this.expected = expected;
    this.actual = actual;
  }
}

/** sha256 hex of a consent message. Pure, so tests can check historical messages too. */
export function masterSeedMessageDigest(message: string): string {
  return createHash("sha256").update(message, "utf8").digest("hex");
}

/** The digest of whatever message the currently-installed SDK would sign. */
export function currentMasterSeedMessageDigest(): string {
  return masterSeedMessageDigest(masterSeedSchemeCurrent.messageToSign);
}

let verified = false;

/**
 * Throws if the installed SDK's consent message differs from the pinned one.
 *
 * Memoised: the check is a sha256 over ~1.7KB, but this sits in front of client
 * construction, which `getEncryptedBalance` runs on every x402 payment.
 */
export function assertMasterSeedSchemeUnchanged(): void {
  if (verified) return;
  const actual = currentMasterSeedMessageDigest();
  if (actual !== PINNED_MASTER_SEED_MESSAGE_SHA256) {
    throw new MasterSeedSchemeDriftError(
      PINNED_MASTER_SEED_MESSAGE_SHA256,
      actual,
      masterSeedSchemeCurrent.messageToSign.length,
    );
  }
  verified = true;
}

/** Test seam: forget the memoised result. */
export function resetMasterSeedSchemeCheckForTests(): void {
  verified = false;
}

/**
 * The exact consent message a migrating merchant's wallet must sign, for handing to the
 * browser.
 *
 * Asserts the pin first, so a drifted SDK can never reach a merchant's wallet: signing the
 * wrong message would derive an identity the server does not agree with, and after Stage 3
 * that is unrecoverable. The browser re-verifies the digest itself
 * (`lib/umbra-wallet-identity.ts`) rather than trusting the transport — which is also why
 * the browser never has to import the 21MB SDK just to obtain a 1.7KB string.
 */
export function getPinnedConsentMessage(): {
  message: string;
  sha256: string;
} {
  assertMasterSeedSchemeUnchanged();
  return {
    message: masterSeedSchemeCurrent.messageToSign,
    sha256: PINNED_MASTER_SEED_MESSAGE_SHA256,
  };
}

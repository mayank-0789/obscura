/**
 * Browser-side Umbra identity for a merchant taking custody (v2 Stage 3, step 2).
 *
 * READ-ONLY. Nothing here moves funds. It derives the address a merchant WOULD have after
 * migrating, and checks their wallet is safe to migrate with.
 *
 * ── Why there is no `@umbra-privacy/sdk` import in this file ──
 * The SDK's dist is 21 MB with 9 dependencies. Everything the browser needs at this step is
 * a 1704-character consent string, so importing the SDK to obtain it would be absurd. The
 * message is passed in from the server (which holds the SDK and already asserts the
 * installed copy matches the pinned digest — see `lib/umbra-master-seed-scheme.ts`) and
 * verified here against that same digest. Cost to the dashboard bundle: the string itself.
 *
 * DO NOT import the Umbra SDK into this module or anything it touches.
 *
 * ── Why the address needs no derivation ──
 * In Umbra an account IS its signer's ed25519 public key: `deriveSubjectEtaAddress` returns
 * `deriveKeypair(...).publicKey`, and ETA operations pass that pubkey as the owner
 * (`lib/umbra.ts`). So a wallet-derived merchant's ETA address is simply their wallet
 * address. The wallet signature derives the master seed — the VIEWING keys — not the
 * address. See `STAGE-3-DESIGN.md` §2a.
 */

import { signaturesAgree } from "@/lib/merchant-identity";

/**
 * sha256 of the Umbra consent message this app is pinned to.
 * Kept in sync with `PINNED_MASTER_SEED_MESSAGE_SHA256` in `lib/umbra-master-seed-scheme.ts`,
 * which asserts it against the installed SDK on the server.
 */
export const PINNED_CONSENT_MESSAGE_SHA256 =
  "75ef98cdd569835a147bb74e211922a2c70212030759f58b4dd21638d8a67021" as const;

export type WalletMigrationCheck =
  | { ok: true; etaAddress: string }
  | { ok: false; reason: WalletMigrationFailure; detail: string };

export type WalletMigrationFailure =
  | "consent_message_mismatch"
  | "wallet_not_connected"
  | "signing_rejected"
  | "nondeterministic_wallet";

/** sha256 hex of a string, via WebCrypto so this runs in the browser. */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Is this the exact consent message our server's SDK would sign?
 *
 * A mismatch means the browser and server disagree about what gets signed, which would
 * derive a different master seed — so refuse rather than guess.
 */
export async function verifyConsentMessage(message: string): Promise<boolean> {
  return (await sha256Hex(message)) === PINNED_CONSENT_MESSAGE_SHA256;
}

/**
 * The ETA address this wallet would own after migrating. Identity, not derivation — see
 * the header. Exists so call sites read as intent rather than as an unexplained passthrough.
 */
export function walletEtaAddress(walletPublicKeyBase58: string): string {
  return walletPublicKeyBase58;
}

/**
 * Full pre-migration safety check. Signs the consent message TWICE and compares.
 *
 * Ed25519 is deterministic per RFC 8032, so this should always pass — it exists for the
 * wallet that gets it wrong. A wallet that signs non-deterministically derives a DIFFERENT
 * master seed each time, which means a different set of viewing keys, which means the
 * merchant's balance becomes unreadable with no error at all. After Stage 3 we cannot
 * recover that. Two signatures now is a cheap way to turn silent fund-loss into a refusal.
 *
 * `signMessage` is the wallet adapter's; it may prompt twice, which is acceptable once.
 */
export async function checkWalletForMigration(input: {
  publicKeyBase58: string | null | undefined;
  consentMessage: string;
  signMessage: (message: Uint8Array) => Promise<Uint8Array>;
}): Promise<WalletMigrationCheck> {
  if (!input.publicKeyBase58) {
    return {
      ok: false,
      reason: "wallet_not_connected",
      detail: "Connect a wallet before checking migration readiness.",
    };
  }

  if (!(await verifyConsentMessage(input.consentMessage))) {
    return {
      ok: false,
      reason: "consent_message_mismatch",
      detail:
        "The Umbra consent message does not match the version this app is pinned to. " +
        "Migrating now could derive an identity the server cannot agree with.",
    };
  }

  const bytes = new TextEncoder().encode(input.consentMessage);
  let first: Uint8Array;
  let second: Uint8Array;
  try {
    first = await input.signMessage(bytes);
    second = await input.signMessage(bytes);
  } catch (err) {
    return {
      ok: false,
      reason: "signing_rejected",
      detail: err instanceof Error ? err.message : String(err),
    };
  }

  if (!signaturesAgree(first, second)) {
    return {
      ok: false,
      reason: "nondeterministic_wallet",
      detail:
        "This wallet produced two different signatures for the same message. Umbra derives " +
        "your keys from that signature, so your balance would become unreachable. This " +
        "wallet cannot be used to take custody.",
    };
  }

  return { ok: true, etaAddress: walletEtaAddress(input.publicKeyBase58) };
}

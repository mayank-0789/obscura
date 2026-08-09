// Merchant identity during the custody migration.
//
// A merchant can hold TWO Umbra identities at once:
//
//   eta_address         ← where all NEW payments go
//   legacy_eta_address  ← the pre-migration, HMAC-derived one; drains over time
//
// Both are live simultaneously and deliberately so. A wallet-derived identity is a
// different Umbra account, so switching would otherwise mean transferring a whole
// balance across the mixer (every failure mode of a payment, applied at once) or
// cashing out publicly, which would leak the amount the product exists to hide.
// Running both means no funds move at cutover — the riskiest step simply doesn't exist.
//
//        migrate                     legacy balance hits zero
//   ────────┬──────────────────────────────────┬────────────────►
//           │                                  │
//   payments│ route to wallet identity         │ old seed can finally
//   earnings│ union BOTH addresses ────────────┘ be retired
//
// These helpers are pure so the union rules are testable without a database.

/** The subset of a merchant row these rules need. */
export type MerchantAddresses = {
  etaAddress: string;
  legacyEtaAddress: string | null;
  custodyMigratedAt: Date | null;
};

/** True once the merchant holds their own key. */
export function hasTakenCustody(m: MerchantAddresses): boolean {
  return m.custodyMigratedAt !== null;
}

/**
 * Where new payments must be sent. Always the current address — a migrated merchant
 * must never receive new funds into an account we can still spend from.
 */
export function payToAddress(m: MerchantAddresses): string {
  return m.etaAddress;
}

/**
 * Every address this merchant has ever been paid at, newest first.
 *
 * Earnings, transaction history and payment matching MUST use this rather than
 * `etaAddress` alone, or a migrated merchant's history silently truncates to zero at
 * cutover and their "available to withdraw" collapses.
 */
export function allReceivingAddresses(m: MerchantAddresses): string[] {
  return m.legacyEtaAddress
    ? [m.etaAddress, m.legacyEtaAddress]
    : [m.etaAddress];
}

/**
 * Is this address one this merchant can legitimately be paid at?
 *
 * A payment already in flight when the merchant migrates still lands on the legacy
 * address, so accepting only the current one would reject a genuine payment the
 * agent has already been debited for.
 */
export function isReceivingAddress(
  m: MerchantAddresses,
  address: string,
): boolean {
  return allReceivingAddresses(m).includes(address);
}

/**
 * Can the old master seed be retired for this merchant?
 *
 * Only once nothing is left behind the legacy key. Callers pass the on-chain legacy
 * balance; a merchant who never migrated is NOT retirable (we still hold their only key).
 */
export function isLegacyDrained(
  m: MerchantAddresses,
  legacyBalanceMicros: bigint,
): boolean {
  if (!hasTakenCustody(m)) return false;
  if (m.legacyEtaAddress === null) return true;
  return legacyBalanceMicros <= 0n;
}

/**
 * The wallet-signature determinism check.
 *
 * The Umbra master seed derives from a SIGNATURE, not a key, so a wallet that ever
 * signs non-deterministically derives a DIFFERENT identity — and the balance becomes
 * unreachable with no error at all. Signing twice and comparing turns that silent
 * fund-loss into a clear "this wallet is unsupported" before any money is at stake.
 *
 * Ed25519 is deterministic per RFC 8032, so this should always pass; it exists for the
 * wallet that gets it wrong.
 */
export function signaturesAgree(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

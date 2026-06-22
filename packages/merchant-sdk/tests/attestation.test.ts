import { describe, it, expect } from "vitest";
import {
  verifyAttestation,
  checkAttestation,
  type AttestationFields,
} from "../src/attestation.js";

// S2: the merchant cannot verify recipient/amount on-chain (the mixer encrypts
// them), so it instead verifies an Obscura-signed attestation over the payment.
// A forged envelope with a borrowed queueSignature has no valid Obscura signature
// → rejected. Golden vector is pinned identically in the backend tests so the
// two canonical message builders can never drift.
const GOLDEN_PUBKEY = "GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB";
const GOLDEN_SIG =
  "E74aQHIfnJCxJhQy+ACr+cV3aOfl/xrhMHUMFaApZtWzwYbTmvo5/0Ii/VUA+QSVOvGgwNpBttVfs7S+2XjqBg==";
const GOLDEN_FIELDS: AttestationFields = {
  network: "solana-devnet",
  asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  amount: "10000",
  recipient: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
  resource: "https://merchant.example.com/article/1",
  queueSignature: "5h2kQ1exampleSigDoesNotNeedToBeRealForGoldenVector1111111111",
  callbackSignature: "",
  attestedAt: "1750000000000",
};

describe("verifyAttestation (S2)", () => {
  it("verifies a genuine Obscura signature (golden vector)", () => {
    expect(verifyAttestation(GOLDEN_FIELDS, GOLDEN_SIG, GOLDEN_PUBKEY)).toBe(true);
  });

  it("rejects when any signed field is tampered (amount)", () => {
    expect(
      verifyAttestation({ ...GOLDEN_FIELDS, amount: "20000" }, GOLDEN_SIG, GOLDEN_PUBKEY),
    ).toBe(false);
  });

  it("rejects when the recipient is swapped", () => {
    expect(
      verifyAttestation(
        { ...GOLDEN_FIELDS, recipient: GOLDEN_PUBKEY },
        GOLDEN_SIG,
        GOLDEN_PUBKEY,
      ),
    ).toBe(false);
  });

  it("rejects a signature from a different key", () => {
    // verify the genuine signature against the wrong public key
    expect(
      verifyAttestation(GOLDEN_FIELDS, GOLDEN_SIG, GOLDEN_FIELDS.recipient),
    ).toBe(false);
  });

  it("returns false (does not throw) on a malformed signature", () => {
    expect(verifyAttestation(GOLDEN_FIELDS, "!!!not-base64!!!", GOLDEN_PUBKEY)).toBe(false);
  });

  it("returns false (does not throw) on a malformed public key", () => {
    expect(verifyAttestation(GOLDEN_FIELDS, GOLDEN_SIG, "not-a-real-pubkey")).toBe(false);
  });
});

// checkAttestation wraps verify with freshness + clock-skew + presence checks —
// the branches verifyEnvelope relies on. Pure (nowMs injected) so it's testable.
describe("checkAttestation (freshness + skew)", () => {
  const AT = Number(GOLDEN_FIELDS.attestedAt); // 1750000000000
  const MAX_AGE = 10 * 60 * 1000;
  const env = (attestation: string | undefined, attestedAt?: string) => ({
    network: GOLDEN_FIELDS.network,
    asset: GOLDEN_FIELDS.asset,
    amount: GOLDEN_FIELDS.amount,
    recipientEtaAddress: GOLDEN_FIELDS.recipient,
    resource: GOLDEN_FIELDS.resource,
    queueSignature: GOLDEN_FIELDS.queueSignature,
    attestation,
    attestedAt: attestedAt ?? GOLDEN_FIELDS.attestedAt,
  });

  it("accepts a fresh, valid attestation", () => {
    expect(
      checkAttestation(env(GOLDEN_SIG), GOLDEN_PUBKEY, MAX_AGE, AT + 60_000).ok,
    ).toBe(true);
  });

  it("rejects an expired attestation", () => {
    expect(
      checkAttestation(env(GOLDEN_SIG), GOLDEN_PUBKEY, MAX_AGE, AT + 11 * 60_000),
    ).toEqual({ ok: false, reason: "attestation expired" });
  });

  it("rejects a future-dated attestation beyond clock skew", () => {
    expect(
      checkAttestation(env(GOLDEN_SIG), GOLDEN_PUBKEY, MAX_AGE, AT - 5 * 60_000).ok,
    ).toBe(false);
  });

  it("accepts a slightly-future attestation within clock skew", () => {
    // now is 30s before attestedAt — within the 60s tolerance
    expect(
      checkAttestation(env(GOLDEN_SIG), GOLDEN_PUBKEY, MAX_AGE, AT - 30_000).ok,
    ).toBe(true);
  });

  it("rejects a future attestation just past the skew boundary", () => {
    expect(
      checkAttestation(env(GOLDEN_SIG), GOLDEN_PUBKEY, MAX_AGE, AT - 60_001),
    ).toEqual({ ok: false, reason: "attestation timestamp is in the future" });
  });

  it("rejects a missing attestation", () => {
    expect(checkAttestation(env(undefined), GOLDEN_PUBKEY, MAX_AGE, AT)).toEqual({
      ok: false,
      reason: "missing Obscura attestation",
    });
  });

  it("rejects a non-numeric attestedAt", () => {
    expect(checkAttestation(env(GOLDEN_SIG, "abc"), GOLDEN_PUBKEY, MAX_AGE, AT).ok).toBe(
      false,
    );
  });

  it("rejects a non-integer attestedAt that Number() would coerce (1e20, hex, whitespace)", () => {
    for (const bad of ["1e20", "0x10", " 123 ", "12.5"]) {
      expect(checkAttestation(env(GOLDEN_SIG, bad), GOLDEN_PUBKEY, MAX_AGE, AT).ok).toBe(
        false,
      );
    }
  });

  it("rejects a tampered payload (invalid signature)", () => {
    const tampered = { ...env(GOLDEN_SIG), amount: "20000" };
    expect(checkAttestation(tampered, GOLDEN_PUBKEY, MAX_AGE, AT + 1000)).toEqual({
      ok: false,
      reason: "invalid Obscura attestation",
    });
  });
});

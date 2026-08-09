import { describe, it, expect } from "vitest";
import {
  hasTakenCustody,
  payToAddress,
  allReceivingAddresses,
  isReceivingAddress,
  isLegacyDrained,
  signaturesAgree,
  type MerchantAddresses,
} from "../lib/merchant-identity";

// During the custody migration a merchant holds TWO Umbra identities: the new
// wallet-derived one (all new payments) and the old HMAC-derived one (draining).
// The failure that matters is forgetting the second: a migrated merchant's earnings
// history silently truncates to zero, and payments already in flight get rejected
// after the agent has been debited.

const custodial: MerchantAddresses = {
  etaAddress: "NEW1111111111111111111111111111111111111111",
  legacyEtaAddress: null,
  custodyMigratedAt: null,
};

const migrated: MerchantAddresses = {
  etaAddress: "NEW1111111111111111111111111111111111111111",
  legacyEtaAddress: "OLD2222222222222222222222222222222222222222",
  custodyMigratedAt: new Date("2026-08-09T00:00:00Z"),
};

describe("hasTakenCustody", () => {
  it("is false until the merchant migrates", () => {
    expect(hasTakenCustody(custodial)).toBe(false);
  });
  it("is true once migrated", () => {
    expect(hasTakenCustody(migrated)).toBe(true);
  });
});

describe("payToAddress", () => {
  it("always names the current address, never the legacy one", () => {
    // A migrated merchant must never receive NEW funds into an account we can
    // still spend from — that would silently undo the migration.
    expect(payToAddress(migrated)).toBe(migrated.etaAddress);
    expect(payToAddress(custodial)).toBe(custodial.etaAddress);
  });
});

describe("allReceivingAddresses", () => {
  it("is just the one address before migration", () => {
    expect(allReceivingAddresses(custodial)).toEqual([custodial.etaAddress]);
  });

  it("includes the legacy address after migration", () => {
    expect(allReceivingAddresses(migrated)).toEqual([
      migrated.etaAddress,
      migrated.legacyEtaAddress,
    ]);
  });

  it("never returns null in the list", () => {
    // A null slipping through would make an inArray() match nothing and zero out
    // the merchant's earnings.
    for (const m of [custodial, migrated]) {
      expect(allReceivingAddresses(m).every((a) => typeof a === "string")).toBe(true);
    }
  });
});

describe("isReceivingAddress", () => {
  it("accepts the current address", () => {
    expect(isReceivingAddress(migrated, migrated.etaAddress)).toBe(true);
  });

  it("accepts the legacy address — a payment challenged before cutover names it", () => {
    // Rejecting this would fail a payment the agent is about to be debited for.
    expect(isReceivingAddress(migrated, migrated.legacyEtaAddress!)).toBe(true);
  });

  it("rejects an unrelated address", () => {
    expect(isReceivingAddress(migrated, "SOMEONEELSE11111111111111111111111111111")).toBe(false);
  });

  it("does not accept a legacy address the merchant never had", () => {
    expect(isReceivingAddress(custodial, "OLD2222222222222222222222222222222222222222")).toBe(false);
  });
});

describe("isLegacyDrained", () => {
  it("is false for a merchant who never migrated — we still hold their only key", () => {
    expect(isLegacyDrained(custodial, 0n)).toBe(false);
  });

  it("is false while the legacy balance is non-zero", () => {
    expect(isLegacyDrained(migrated, 1n)).toBe(false);
    expect(isLegacyDrained(migrated, 5_000_000n)).toBe(false);
  });

  it("is true once the legacy balance is zero", () => {
    expect(isLegacyDrained(migrated, 0n)).toBe(true);
  });

  it("is true for a migrated merchant that never had a legacy address", () => {
    expect(
      isLegacyDrained(
        { ...migrated, legacyEtaAddress: null },
        0n,
      ),
    ).toBe(true);
  });
});

describe("signaturesAgree (wallet determinism gate)", () => {
  // The master seed derives from a SIGNATURE. A wallet that signs
  // non-deterministically derives a different identity and the balance becomes
  // unreachable with NO error. This check turns that into a loud failure.
  it("accepts two identical signatures", () => {
    const sig = new Uint8Array([1, 2, 3, 4, 5]);
    expect(signaturesAgree(sig, new Uint8Array([1, 2, 3, 4, 5]))).toBe(true);
  });

  it("rejects signatures differing in a single byte", () => {
    expect(
      signaturesAgree(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])),
    ).toBe(false);
  });

  it("rejects different lengths", () => {
    expect(
      signaturesAgree(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2])),
    ).toBe(false);
  });

  it("rejects empty input rather than treating it as a match", () => {
    // Two empty buffers are 'equal' but mean the wallet returned nothing.
    expect(signaturesAgree(new Uint8Array([]), new Uint8Array([]))).toBe(false);
  });
});

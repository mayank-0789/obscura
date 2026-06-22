import { describe, it, expect } from "vitest";
import { splitWithdrawal, EXIT_FEE_BPS } from "../lib/withdrawal-fee";

describe("splitWithdrawal", () => {
  it("net + fee always reconstruct the gross (no lost micro)", () => {
    for (const gross of [1n, 999_999n, 1_000_000n, 123_456_789n]) {
      const { netMicros, feeMicros } = splitWithdrawal(gross);
      expect(netMicros + feeMicros).toBe(gross);
      expect(feeMicros).toBeGreaterThanOrEqual(0n);
      expect(netMicros).toBeGreaterThanOrEqual(0n);
      expect(feeMicros).toBeLessThanOrEqual(gross);
    }
  });

  it("applies exactly the configured bps (floor)", () => {
    const gross = 1_000_000n;
    const { feeMicros } = splitWithdrawal(gross);
    expect(feeMicros).toBe((gross * EXIT_FEE_BPS) / 10_000n);
  });

  it("rejects a non-positive amount", () => {
    expect(() => splitWithdrawal(0n)).toThrow();
    expect(() => splitWithdrawal(-1n)).toThrow();
  });
});

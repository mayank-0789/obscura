import { describe, it, expect } from "vitest";
import { splitDeposit, DEPOSIT_FEE_BPS } from "../lib/deposit-fee";

describe("splitDeposit", () => {
  it("net + fee always reconstruct the gross (no lost micro)", () => {
    for (const gross of [0n, 1n, 999_999n, 1_000_000n, 123_456_789n]) {
      const { netMicros, feeMicros } = splitDeposit(gross);
      expect(netMicros + feeMicros).toBe(gross);
      expect(feeMicros).toBeGreaterThanOrEqual(0n);
      expect(netMicros).toBeGreaterThanOrEqual(0n);
      expect(feeMicros).toBeLessThanOrEqual(gross);
    }
  });

  it("applies exactly the configured bps (floor)", () => {
    const gross = 1_000_000n;
    const { feeMicros } = splitDeposit(gross);
    expect(feeMicros).toBe((gross * DEPOSIT_FEE_BPS) / 10_000n);
  });

  it("rejects a negative amount", () => {
    expect(() => splitDeposit(-1n)).toThrow();
  });
});

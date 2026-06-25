import { describe, it, expect } from "vitest";
import {
  splitWithdrawal,
  EXIT_FEE_BPS,
  maxWithdrawableMicros,
  UMBRA_PROTOCOL_FEE_BPS_16384,
  computeAvailableMicros,
} from "../lib/withdrawal-fee";

describe("computeAvailableMicros", () => {
  it("is earned minus committed payouts", () => {
    expect(computeAvailableMicros(100_000_000n, 30_000_000n)).toBe(70_000_000n);
  });
  it("is 0 when everything is committed", () => {
    expect(computeAvailableMicros(100_000_000n, 100_000_000n)).toBe(0n);
  });
  it("floors at 0 (never negative) if committed somehow exceeds earned", () => {
    expect(computeAvailableMicros(100_000_000n, 120_000_000n)).toBe(0n);
  });
  it("equals earned when nothing has been withdrawn", () => {
    expect(computeAvailableMicros(100_000_000n, 0n)).toBe(100_000_000n);
  });
});

// T1-5: Umbra's MPC requires balance >= amount + protocolFee (rate / 16384). A
// full-balance cash-out therefore fails. maxWithdrawableMicros reserves headroom
// so the requested gross + Umbra's fee always fits inside the balance.
describe("maxWithdrawableMicros", () => {
  const RATE = UMBRA_PROTOCOL_FEE_BPS_16384;

  it("returns 0 for a non-positive balance", () => {
    expect(maxWithdrawableMicros(0n, RATE)).toBe(0n);
    expect(maxWithdrawableMicros(-5n, RATE)).toBe(0n);
  });

  it("returns the full balance when the fee rate is 0", () => {
    expect(maxWithdrawableMicros(1_000_000n, 0n)).toBe(1_000_000n);
  });

  it("reserves headroom: max + Umbra fee on max never exceeds the balance", () => {
    for (const bal of [1_000_000n, 100_000_000n, 999_999n, 250_000_001n]) {
      const max = maxWithdrawableMicros(bal, RATE);
      const feeOnMax = (max * RATE + 16383n) / 16384n; // ceil — worst case
      expect(max + feeOnMax).toBeLessThanOrEqual(bal);
      expect(max).toBeGreaterThan(0n);
    }
  });

  it("is strictly less than the balance when a fee applies", () => {
    expect(maxWithdrawableMicros(1_000_000n, RATE)).toBeLessThan(1_000_000n);
  });
});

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

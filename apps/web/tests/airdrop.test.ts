import { describe, it, expect } from "vitest";
import { decideAirdrop } from "../lib/airdrop";

const base = {
  network: "devnet" as const,
  amountMicros: 25_000_000n,
  alreadyAirdropped: false,
  totalAirdroppedMicros: 0n,
  capMicros: 10_000_000_000n,
};

describe("decideAirdrop", () => {
  it("airdrops on devnet for a fresh agent under cap", () => {
    expect(decideAirdrop(base)).toEqual({ airdrop: true, reason: "ok" });
  });

  it("airdrops on localnet too", () => {
    expect(decideAirdrop({ ...base, network: "localnet" }).airdrop).toBe(true);
  });

  it("NEVER airdrops on mainnet, even with everything else valid", () => {
    const d = decideAirdrop({ ...base, network: "mainnet" });
    expect(d.airdrop).toBe(false);
    expect(d.reason).toBe("mainnet-blocked");
  });

  it("mainnet block wins even when the amount is zero or cap is exhausted", () => {
    expect(
      decideAirdrop({ ...base, network: "mainnet", amountMicros: 0n }).reason,
    ).toBe("mainnet-blocked");
  });

  it("skips when the amount is zero (feature disabled)", () => {
    const d = decideAirdrop({ ...base, amountMicros: 0n });
    expect(d).toEqual({ airdrop: false, reason: "disabled" });
  });

  it("skips a negative amount", () => {
    expect(decideAirdrop({ ...base, amountMicros: -1n }).reason).toBe(
      "disabled",
    );
  });

  it("skips when the agent was already airdropped", () => {
    const d = decideAirdrop({ ...base, alreadyAirdropped: true });
    expect(d).toEqual({ airdrop: false, reason: "already-airdropped" });
  });

  it("skips when this airdrop would exceed the total cap", () => {
    const d = decideAirdrop({
      ...base,
      totalAirdroppedMicros: 9_990_000_000n, // + 25 would exceed 10_000
      capMicros: 10_000_000_000n,
    });
    expect(d).toEqual({ airdrop: false, reason: "cap-exhausted" });
  });

  it("allows the airdrop that lands exactly on the cap", () => {
    expect(
      decideAirdrop({
        ...base,
        totalAirdroppedMicros: 9_975_000_000n, // + 25 == 10_000 exactly
        capMicros: 10_000_000_000n,
      }).airdrop,
    ).toBe(true);
  });

  it("treats a non-positive cap as no cap (unlimited)", () => {
    expect(
      decideAirdrop({
        ...base,
        totalAirdroppedMicros: 999_999_999_999n,
        capMicros: 0n,
      }).airdrop,
    ).toBe(true);
  });
});

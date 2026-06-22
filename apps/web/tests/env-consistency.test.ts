import { describe, it, expect } from "vitest";
import { checkEnvConsistency } from "../lib/env-consistency";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const DUSDC = "4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7";

const mainnet = {
  umbraNetwork: "mainnet" as const,
  solanaCluster: "mainnet-beta" as const,
  stablecoinMint: USDC,
  dodoEnvironment: "live_mode" as const,
};
const devnet = {
  umbraNetwork: "devnet" as const,
  solanaCluster: "devnet" as const,
  stablecoinMint: DUSDC,
  dodoEnvironment: "test_mode" as const,
};

describe("checkEnvConsistency", () => {
  it("passes a coherent mainnet config", () => {
    const r = checkEnvConsistency(mainnet);
    expect(r.errors).toEqual([]);
  });

  it("passes a coherent devnet config", () => {
    const r = checkEnvConsistency(devnet);
    expect(r.errors).toEqual([]);
  });

  it("errors when mainnet runs with a devnet cluster", () => {
    const r = checkEnvConsistency({ ...mainnet, solanaCluster: "devnet" });
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it("errors when mainnet runs with a devnet mint (the scary one)", () => {
    const r = checkEnvConsistency({ ...mainnet, stablecoinMint: DUSDC });
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it("errors when devnet runs with the real mainnet USDC mint", () => {
    const r = checkEnvConsistency({ ...devnet, stablecoinMint: USDC });
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it("errors when devnet runs with a mainnet-beta cluster", () => {
    const r = checkEnvConsistency({ ...devnet, solanaCluster: "mainnet-beta" });
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it("warns when mainnet uses Dodo test_mode", () => {
    const r = checkEnvConsistency({ ...mainnet, dodoEnvironment: "test_mode" });
    expect(r.errors).toEqual([]);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it("warns when devnet uses Dodo live_mode (real charges on a test env)", () => {
    const r = checkEnvConsistency({ ...devnet, dodoEnvironment: "live_mode" });
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it("errors when a deployed (production) env has no Redis", () => {
    const r = checkEnvConsistency({ ...devnet, nodeEnv: "production", hasRedis: false });
    expect(r.errors.some((e) => e.includes("Redis"))).toBe(true);
  });

  it("passes a production env that has Redis", () => {
    const r = checkEnvConsistency({ ...devnet, nodeEnv: "production", hasRedis: true });
    expect(r.errors).toEqual([]);
  });

  it("does not require Redis outside production (local dev / tests)", () => {
    const r = checkEnvConsistency({ ...devnet, nodeEnv: "development", hasRedis: false });
    expect(r.errors).toEqual([]);
  });
});

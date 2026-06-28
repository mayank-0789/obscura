import { describe, it, expect } from "vitest";
import { checkEnvConsistency } from "../lib/env-consistency";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const DUSDC = "4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7";

const mainnet = {
  umbraNetwork: "mainnet" as const,
  solanaCluster: "mainnet-beta" as const,
  stablecoinMint: USDC,
  hasUmbraRelayerUrl: true,
  hasUmbraIndexerUrl: true,
};
const devnet = {
  umbraNetwork: "devnet" as const,
  solanaCluster: "devnet" as const,
  stablecoinMint: DUSDC,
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

  it("errors when a deployed (production) env has no Redis", () => {
    const r = checkEnvConsistency({ ...devnet, nodeEnv: "production", hasRedis: false });
    expect(r.errors.some((e) => e.includes("Redis"))).toBe(true);
  });

  it("passes a production env that has Redis and an alert webhook", () => {
    const r = checkEnvConsistency({
      ...devnet,
      nodeEnv: "production",
      hasRedis: true,
      hasAlertWebhook: true,
    });
    expect(r.errors).toEqual([]);
  });

  // T1-7: prod must have an alert webhook, else stuck-money alerts go nowhere.
  it("errors when a deployed (production) env has no alert webhook", () => {
    const r = checkEnvConsistency({
      ...devnet,
      nodeEnv: "production",
      hasRedis: true,
      hasAlertWebhook: false,
    });
    expect(r.errors.some((e) => e.includes("ALERT_WEBHOOK_URL"))).toBe(true);
  });

  it("does not require Redis/webhook outside production (local dev / tests)", () => {
    const r = checkEnvConsistency({ ...devnet, nodeEnv: "development", hasRedis: false });
    expect(r.errors).toEqual([]);
  });

  // Mainnet payouts/claims go through Umbra's relayer + indexer; if their URLs are
  // unset the claim daemon degrades silently (no payouts). Refuse to boot on mainnet.
  it("errors when mainnet has no Umbra relayer URL", () => {
    const r = checkEnvConsistency({
      ...mainnet,
      hasUmbraRelayerUrl: false,
      hasUmbraIndexerUrl: true,
    });
    expect(r.errors.some((e) => e.includes("UMBRA_RELAYER_URL"))).toBe(true);
  });

  it("errors when mainnet has no Umbra indexer URL", () => {
    const r = checkEnvConsistency({
      ...mainnet,
      hasUmbraRelayerUrl: true,
      hasUmbraIndexerUrl: false,
    });
    expect(r.errors.some((e) => e.includes("UMBRA_INDEXER_URL"))).toBe(true);
  });

  it("does not require relayer/indexer URLs on devnet (SDK has devnet defaults)", () => {
    const r = checkEnvConsistency({
      ...devnet,
      hasUmbraRelayerUrl: false,
      hasUmbraIndexerUrl: false,
    });
    expect(r.errors).toEqual([]);
  });

  // T1-8: a short/low-entropy seed warns (never hard-fails — the seed can't rotate).
  it("warns on a low-entropy seed secret", () => {
    const r = checkEnvConsistency({ ...devnet, seedSecret: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
    expect(r.warnings.some((w) => w.includes("UMBRA_AGENT_SEED_SECRET"))).toBe(true);
    expect(r.errors).toEqual([]);
  });
});

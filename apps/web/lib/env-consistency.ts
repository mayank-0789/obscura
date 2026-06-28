// Refuse to boot a mis-wired environment (e.g. prod on devnet config) before it
// can touch real money.

const MAINNET_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const DEVNET_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // wSOL
  "4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7", // dUSDC
  "DXQwBNGgyQ2BzGWxEriJPVmXYFQBsQbXvfvfSNTaJkL6", // dUSDT
]);

export type EnvConsistencyInput = {
  umbraNetwork: "devnet" | "mainnet" | "localnet";
  solanaCluster: "mainnet-beta" | "devnet";
  stablecoinMint: string;
  // Optional for tests; the prod guards only fire when nodeEnv === "production".
  nodeEnv?: string;
  hasRedis?: boolean;
  hasAlertWebhook?: boolean;
  seedSecret?: string;
  // Mainnet claims/payouts route through Umbra's relayer + indexer.
  hasUmbraRelayerUrl?: boolean;
  hasUmbraIndexerUrl?: boolean;
};

export function checkEnvConsistency(c: EnvConsistencyInput): {
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  // Multi-instance deploys need Redis: without it the double-spend guard, claim
  // lock, and replay protection silently degrade to per-process. Refuse to boot.
  if (c.nodeEnv === "production" && !c.hasRedis)
    errors.push(
      "NODE_ENV=production but Upstash Redis (UPSTASH_REDIS_REST_URL/TOKEN) is not set — required for multi-instance locks, in-flight guard, and replay protection",
    );

  // T1-7: without an alert webhook in prod, every stuck-money alert silently
  // degrades to console.error and nobody is paged. Refuse to boot.
  if (c.nodeEnv === "production" && !c.hasAlertWebhook)
    errors.push(
      "NODE_ENV=production but ALERT_WEBHOOK_URL is not set — stuck-money alerts would degrade to console-only with nobody paged",
    );

  // T1-8: WARN (never hard-fail) on a low-entropy seed — it's the un-rotatable apex
  // key, so rejecting a live one could tempt a fund-losing rotation.
  if (c.seedSecret !== undefined && looksLowEntropy(c.seedSecret))
    warnings.push(
      "UMBRA_AGENT_SEED_SECRET looks short/low-entropy — it is the apex key for all derivations. Generate with `openssl rand -base64 48`. (Cannot rotate without losing funds.)",
    );

  if (c.umbraNetwork === "mainnet") {
    if (c.solanaCluster !== "mainnet-beta")
      errors.push(`UMBRA_NETWORK=mainnet but NEXT_PUBLIC_SOLANA_CLUSTER=${c.solanaCluster} (expected mainnet-beta)`);
    if (DEVNET_MINTS.has(c.stablecoinMint))
      errors.push(`UMBRA_NETWORK=mainnet but STABLECOIN_MINT is a devnet mint`);
    // Claims (merchant payouts) go through Umbra's relayer, and balance/claim reads
    // through its indexer. Unset on mainnet ⇒ the claim daemon silently no-ops and
    // no merchant ever gets paid. Refuse to boot rather than degrade quietly.
    if (!c.hasUmbraRelayerUrl)
      errors.push(
        "UMBRA_NETWORK=mainnet but UMBRA_RELAYER_URL is not set — merchant payouts (claim daemon) would silently never run",
      );
    if (!c.hasUmbraIndexerUrl)
      errors.push(
        "UMBRA_NETWORK=mainnet but UMBRA_INDEXER_URL is not set — note scanning/claims need a reachable indexer",
      );
  } else if (c.umbraNetwork === "devnet") {
    if (c.solanaCluster !== "devnet")
      errors.push(`UMBRA_NETWORK=devnet but NEXT_PUBLIC_SOLANA_CLUSTER=${c.solanaCluster} (expected devnet)`);
    if (c.stablecoinMint === MAINNET_USDC)
      errors.push(`UMBRA_NETWORK=devnet but STABLECOIN_MINT is the mainnet USDC mint`);
  }

  return { errors, warnings };
}

// Heuristic only (never hard-fails the un-rotatable seed): flag a secret that's
// short or has too few distinct characters to be a real random key.
function looksLowEntropy(s: string): boolean {
  if (s.length < 32) return true;
  return new Set(s).size < 12;
}

// Throws on any consistency error; logs warnings. Call once at boot.
export function assertEnvConsistency(c: EnvConsistencyInput): void {
  const { errors, warnings } = checkEnvConsistency(c);
  for (const w of warnings) console.warn(`[env] ${w}`);
  if (errors.length)
    throw new Error(`[env] inconsistent configuration:\n  - ${errors.join("\n  - ")}`);
}

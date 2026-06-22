// Cross-field env guard: refuse to boot a mis-wired environment (prod on devnet
// config, or staging pointed at mainnet) before it can touch real money.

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
  dodoEnvironment: "test_mode" | "live_mode";
  // Optional so unit tests can omit them; the Redis guard only fires when
  // nodeEnv is explicitly "production" (i.e. a deployed Railway env).
  nodeEnv?: string;
  hasRedis?: boolean;
};

export function checkEnvConsistency(c: EnvConsistencyInput): {
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  // Deployed (Railway) envs run multiple instances; the in-flight/double-spend
  // guard, claim lock, and replay protection all silently degrade to per-process
  // without Redis. Refuse to boot a deployed env without it.
  if (c.nodeEnv === "production" && !c.hasRedis)
    errors.push(
      "NODE_ENV=production but Upstash Redis (UPSTASH_REDIS_REST_URL/TOKEN) is not set — required for multi-instance locks, in-flight guard, and replay protection",
    );

  if (c.umbraNetwork === "mainnet") {
    if (c.solanaCluster !== "mainnet-beta")
      errors.push(`UMBRA_NETWORK=mainnet but NEXT_PUBLIC_SOLANA_CLUSTER=${c.solanaCluster} (expected mainnet-beta)`);
    if (DEVNET_MINTS.has(c.stablecoinMint))
      errors.push(`UMBRA_NETWORK=mainnet but STABLECOIN_MINT is a devnet mint`);
    if (c.dodoEnvironment !== "live_mode")
      warnings.push(`UMBRA_NETWORK=mainnet but DODO_ENVIRONMENT=${c.dodoEnvironment} (no real top-ups will process)`);
  } else if (c.umbraNetwork === "devnet") {
    if (c.solanaCluster !== "devnet")
      errors.push(`UMBRA_NETWORK=devnet but NEXT_PUBLIC_SOLANA_CLUSTER=${c.solanaCluster} (expected devnet)`);
    if (c.stablecoinMint === MAINNET_USDC)
      errors.push(`UMBRA_NETWORK=devnet but STABLECOIN_MINT is the mainnet USDC mint`);
    if (c.dodoEnvironment === "live_mode")
      warnings.push(`UMBRA_NETWORK=devnet but DODO_ENVIRONMENT=live_mode (live Dodo would make real charges on a test env)`);
  }

  return { errors, warnings };
}

// Throws on any consistency error; logs warnings. Call once at boot.
export function assertEnvConsistency(c: EnvConsistencyInput): void {
  const { errors, warnings } = checkEnvConsistency(c);
  for (const w of warnings) console.warn(`[env] ${w}`);
  if (errors.length)
    throw new Error(`[env] inconsistent configuration:\n  - ${errors.join("\n  - ")}`);
}

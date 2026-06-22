import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
import { assertEnvConsistency } from "./env-consistency";

// SKIP_ENV_VALIDATION is a dev/CI escape hatch — it disables BOTH the zod schema
// validation and the cross-field consistency guard (incl. the Redis-in-prod
// check). It must never be set in a deployed prod env, or all of those fail-closed
// guards silently vanish. Hard-fail at boot rather than let that happen.
if (
  typeof window === "undefined" &&
  process.env.NODE_ENV === "production" &&
  process.env.SKIP_ENV_VALIDATION
) {
  throw new Error(
    "[env] SKIP_ENV_VALIDATION must not be set in production — it disables env validation and the boot guards",
  );
}

export const env = createEnv({
  server: {
    DATABASE_URL: z.string().url(),
    // HMAC key for the SIWS session cookie (lib/siws-session).
    AUTH_SECRET: z.string().min(32),
    UPSTASH_REDIS_REST_URL: z.string().url().optional(),
    UPSTASH_REDIS_REST_TOKEN: z.string().optional(),
    HELIUS_RPC_URL: z.string().url(),
    HELIUS_API_KEY: z.string().optional(),
    HELIUS_WEBHOOK_ID: z.string().optional(),
    HELIUS_WEBHOOK_AUTH_TOKEN: z.string().optional(),
    TREASURY_SECRET_KEY: z.string().min(1),
    TREASURY_PUBLIC_KEY: z.string().min(32).max(44),
    STABLECOIN_MINT: z.string().min(32).max(44),
    STABLECOIN_DECIMALS: z.coerce.number().int().min(0).max(18).default(6),
    ADMIN_API_TOKEN: z.string().min(32).optional(),
    // Lose this and every encrypted balance is unrecoverable. Required.
    UMBRA_AGENT_SEED_SECRET: z.string().min(32),
    UMBRA_NETWORK: z.enum(["devnet", "mainnet", "localnet"]).default("devnet"),
    UMBRA_RPC_SUBSCRIPTIONS_URL: z.string().url().optional(),
    UMBRA_INDEXER_URL: z.string().url().optional(),
    UMBRA_RELAYER_URL: z.string().url().optional(),
    DEMO_AGENT_API_KEY: z.string().min(1).optional(),
    DEMO_MERCHANT_URL: z.string().url().optional(),
    CRON_SECRET: z.string().min(32).optional(),
    // Slack-style incoming webhook ({text} payload) the monitor posts to when
    // money is wedged. Optional — falls back to error-level logs. https only, to
    // avoid a typo'd internal/link-local URL being fetched server-side.
    ALERT_WEBHOOK_URL: z
      .string()
      .url()
      .refine((u) => u.startsWith("https://"), "must be https")
      .optional(),
    // ed25519 secret (base64 of the 64-byte tweetnacl secretKey) for signing
    // payment attestations; validated at boot. Publish the matching pubkey.
    OBSCURA_ATTESTATION_SECRET: z
      .string()
      .refine((s) => Buffer.from(s, "base64").length === 64, {
        message: "must be base64 of a 64-byte ed25519 secret key",
      }),
  },

  client: {
    NEXT_PUBLIC_APP_URL: z.string().url(),
    NEXT_PUBLIC_SOLANA_CLUSTER: z
      .enum(["mainnet-beta", "devnet"])
      .default("devnet"),
  },

  runtimeEnv: {
    DATABASE_URL: process.env.DATABASE_URL,
    AUTH_SECRET: process.env.AUTH_SECRET,
    UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
    HELIUS_RPC_URL: process.env.HELIUS_RPC_URL,
    HELIUS_API_KEY: process.env.HELIUS_API_KEY,
    HELIUS_WEBHOOK_ID: process.env.HELIUS_WEBHOOK_ID,
    HELIUS_WEBHOOK_AUTH_TOKEN: process.env.HELIUS_WEBHOOK_AUTH_TOKEN,
    TREASURY_SECRET_KEY: process.env.TREASURY_SECRET_KEY,
    TREASURY_PUBLIC_KEY: process.env.TREASURY_PUBLIC_KEY,
    STABLECOIN_MINT: process.env.STABLECOIN_MINT,
    STABLECOIN_DECIMALS: process.env.STABLECOIN_DECIMALS,
    ADMIN_API_TOKEN: process.env.ADMIN_API_TOKEN,
    UMBRA_AGENT_SEED_SECRET: process.env.UMBRA_AGENT_SEED_SECRET,
    UMBRA_NETWORK: process.env.UMBRA_NETWORK,
    UMBRA_RPC_SUBSCRIPTIONS_URL: process.env.UMBRA_RPC_SUBSCRIPTIONS_URL,
    UMBRA_INDEXER_URL: process.env.UMBRA_INDEXER_URL,
    UMBRA_RELAYER_URL: process.env.UMBRA_RELAYER_URL,
    CRON_SECRET: process.env.CRON_SECRET,
    ALERT_WEBHOOK_URL: process.env.ALERT_WEBHOOK_URL,
    OBSCURA_ATTESTATION_SECRET: process.env.OBSCURA_ATTESTATION_SECRET,
    DEMO_AGENT_API_KEY: process.env.DEMO_AGENT_API_KEY,
    DEMO_MERCHANT_URL: process.env.DEMO_MERCHANT_URL,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_SOLANA_CLUSTER: process.env.NEXT_PUBLIC_SOLANA_CLUSTER,
  },

  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  emptyStringAsUndefined: true,
});

// Refuse to boot a mis-wired environment (prod on devnet config, or vice versa).
if (typeof window === "undefined" && !process.env.SKIP_ENV_VALIDATION) {
  assertEnvConsistency({
    umbraNetwork: env.UMBRA_NETWORK,
    solanaCluster: env.NEXT_PUBLIC_SOLANA_CLUSTER,
    stablecoinMint: env.STABLECOIN_MINT,
    nodeEnv: process.env.NODE_ENV,
    hasRedis: !!(env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN),
  });
}

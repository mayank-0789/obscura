import "server-only";
import { createHmac } from "node:crypto";
import { env } from "@/lib/env";

// Subkey derived from AUTH_SECRET with domain separation — avoids a new env var
// while keeping pseudonyms independent of any other use of AUTH_SECRET.
const PSEUDONYM_KEY = createHmac("sha256", env.AUTH_SECRET)
  .update("obscura/payer-pseudonym/v1")
  .digest();

/**
 * Stable, per-merchant, non-reversible reference for a payer. Keyed by both the
 * merchant id and a server secret so a merchant cannot (a) recover the real
 * agentId, nor (b) correlate the same payer across different merchants. Same
 * (merchant, agent) always maps to the same ref, so per-merchant payer history
 * still reads consistently.
 */
export function payerPseudonym(merchantId: string, agentId: string): string {
  const digest = createHmac("sha256", PSEUDONYM_KEY)
    .update(merchantId)
    .update("|")
    .update(agentId)
    .digest("hex");
  return `agt_${digest.slice(0, 16)}`;
}

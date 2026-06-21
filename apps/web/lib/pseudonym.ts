import "server-only";
import { createHmac } from "node:crypto";
import { env } from "@/lib/env";

// Subkey derived from AUTH_SECRET with domain separation — avoids a new env var
// while keeping pseudonyms independent of any other use of AUTH_SECRET.
const PSEUDONYM_KEY = createHmac("sha256", env.AUTH_SECRET)
  .update("obscura/payer-pseudonym/v1")
  .digest();

// Stable, non-reversible per-merchant payer ref: a merchant can't recover the
// real agentId or correlate a payer across merchants.
export function payerPseudonym(merchantId: string, agentId: string): string {
  const digest = createHmac("sha256", PSEUDONYM_KEY)
    .update(merchantId)
    .update("|")
    .update(agentId)
    .digest("hex");
  return `agt_${digest.slice(0, 16)}`;
}

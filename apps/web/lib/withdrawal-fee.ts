// Merchant cash-out (EXIT) fee math. Pure/dependency-free for easy unit tests.
const BPS_DENOM = 10_000n;

// Exit fee (bps) at the ETA→ATA boundary; 0 = off. Before enabling, add a job
// to sweep the retained feeMicros from the merchant ETA to Obscura's fee ETA.
export const EXIT_FEE_BPS = 0n;

// Split a gross cash-out (USDC micros) into net (withdrawn) + fee; net+fee===gross.
export function splitWithdrawal(grossMicros: bigint): {
  netMicros: bigint;
  feeMicros: bigint;
} {
  if (grossMicros <= 0n) throw new Error("withdrawal amount must be positive");
  const feeMicros = (grossMicros * EXIT_FEE_BPS) / BPS_DENOM;
  return { netMicros: grossMicros - feeMicros, feeMicros };
}

// Direct on-chain deposit (the Dodo replacement) fee math. Pure and
// dependency-free so it's trivially unit-testable and survives pricing.ts's
// removal together with Dodo.

const BPS_DENOM = 10_000n;

// Entry fee in basis points, taken at the ATA→ETA boundary. Left at 0 (no fee)
// rather than guessing a revenue number — set to the finalized entry rate once
// pricing is locked. The split math is exercised for any bps.
export const DEPOSIT_FEE_BPS = 0n;

/**
 * Split a gross on-chain deposit (USDC 6-dec micros) into the net credited to
 * the agent's ETA and the fee Obscura keeps. Floor division; the two always sum
 * back to the gross (no lost micro), and the fee never exceeds the gross.
 */
export function splitDeposit(grossMicros: bigint): {
  netMicros: bigint;
  feeMicros: bigint;
} {
  if (grossMicros < 0n) throw new Error("deposit amount must be non-negative");
  const feeMicros = (grossMicros * DEPOSIT_FEE_BPS) / BPS_DENOM;
  return { netMicros: grossMicros - feeMicros, feeMicros };
}

// Direct-deposit entry-fee math. Pure/dependency-free for easy unit tests.
const BPS_DENOM = 10_000n;

// Entry fee (bps) at the ATA→ETA boundary. 0 = unset (not guessed).
export const DEPOSIT_FEE_BPS = 0n;

// Split a gross deposit (USDC micros) into net (credited) + fee; net+fee===gross.
export function splitDeposit(grossMicros: bigint): {
  netMicros: bigint;
  feeMicros: bigint;
} {
  if (grossMicros < 0n) throw new Error("deposit amount must be non-negative");
  const feeMicros = (grossMicros * DEPOSIT_FEE_BPS) / BPS_DENOM;
  return { netMicros: grossMicros - feeMicros, feeMicros };
}

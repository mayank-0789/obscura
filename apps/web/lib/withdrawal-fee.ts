// Merchant cash-out (EXIT) fee math. Pure/dependency-free for easy unit tests.
const BPS_DENOM = 10_000n;

// Minimum cash-out (6-dec micros): makes the slow claim rare + dwarfs gas/fees.
// TODO: admin waive for account closure / sub-min balances.
export const MIN_WITHDRAWAL_MICROS = 100_000_000n; // $100.00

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

// "Available to withdraw" = confirmed earnings − non-failed payouts, floored at 0.
// From our ledger, NOT the ETA (which reads ~0 until a cash-out claims notes in).
export function computeAvailableMicros(
  earnedMicros: bigint,
  committedMicros: bigint,
): bigint {
  const available = earnedMicros - committedMicros;
  return available > 0n ? available : 0n;
}

// T1-5: Umbra withdrawal protocol fee over a 16384 denom (SDK default 57 ≈0.35%);
// we reserve at 64 (>57) so an upward on-chain change can't fail a full-balance cash-out.
const UMBRA_FEE_DENOM = 16384n;
export const UMBRA_PROTOCOL_FEE_BPS_16384 = 64n;

// Largest gross cash-out where gross + Umbra fee still fits the ETA balance (the MPC
// verifies balance >= amount + fee), so a full-balance withdraw can't strand the tail.
export function maxWithdrawableMicros(
  balanceMicros: bigint,
  protocolFeeBps16384: bigint,
): bigint {
  if (balanceMicros <= 0n) return 0n;
  if (protocolFeeBps16384 <= 0n) return balanceMicros;
  // Reserve fee-on-full-balance (≥ fee-on-net) + 1 micro for ceil rounding.
  const reserve =
    (balanceMicros * protocolFeeBps16384 + (UMBRA_FEE_DENOM - 1n)) /
      UMBRA_FEE_DENOM +
    1n;
  const max = balanceMicros - reserve;
  return max > 0n ? max : 0n;
}

// Net of Umbra's protocol fee (rate/16384), fee rounded UP so we never over-report.
// Reduces gross earnings to what actually lands in the ETA — the create-UTXO (spend)
// fee is borne by the receiving merchant (devnet-measured: 50 paid → 49.826 net).
export function netOfProtocolFee(
  grossMicros: bigint,
  protocolFeeBps16384: bigint,
): bigint {
  if (grossMicros <= 0n) return 0n;
  if (protocolFeeBps16384 <= 0n) return grossMicros;
  const fee =
    (grossMicros * protocolFeeBps16384 + (UMBRA_FEE_DENOM - 1n)) / UMBRA_FEE_DENOM;
  const net = grossMicros - fee;
  return net > 0n ? net : 0n;
}

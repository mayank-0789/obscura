// Merchant cash-out (EXIT) fee math. Pure/dependency-free for easy unit tests.
const BPS_DENOM = 10_000n;

// Minimum cash-out (6-dec micros). Batches the slow per-cashout claim into a rare
// event and ensures every withdrawal dwarfs its gas + ~0.35% Umbra protocol fee.
// TODO: an admin escape-hatch to waive this for account closure / sub-min balances.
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

// Merchant "available to withdraw" = confirmed earnings minus everything already
// committed to payouts (pending + uncertain + confirmed). Floored at 0 so a fee/
// rounding edge can never show a negative. Derived from our ledger, NOT the ETA —
// the ETA stays empty until a cash-out claims notes in, so it'd under-report.
export function computeAvailableMicros(
  earnedMicros: bigint,
  committedMicros: bigint,
): bigint {
  const available = earnedMicros - committedMicros;
  return available > 0n ? available : 0n;
}

// T1-5: Umbra's OWN protocol fee on a withdrawal, in basis points over a 16384
// denominator (Umbra's BPS_DIVISOR = 2^14, NOT 10000). VERIFIED against the SDK's
// `getHardcodedWithdrawalProtocolFeeProvider` = 57 (≈0.35%). We reserve at 64 (>57)
// so an upward on-chain FeeSchedule change can't make a full-balance cash-out fail —
// erring high only leaves a little dust; erring low strands the fee tail.
// (Deposit + claim protocol fees are 0 per the SDK providers, so only spend and
// withdrawal are charged. Confirm the live on-chain FeeSchedule before mainnet.)
const UMBRA_FEE_DENOM = 16384n;
export const UMBRA_PROTOCOL_FEE_BPS_16384 = 64n;

// Largest gross a merchant can cash out so that gross + Umbra's protocol fee still
// fits inside their ETA balance. The MPC verifies balance >= amount + fee, so
// withdrawing the full balance would fail and strand the fee-sized tail.
export function maxWithdrawableMicros(
  balanceMicros: bigint,
  protocolFeeBps16384: bigint,
): bigint {
  if (balanceMicros <= 0n) return 0n;
  if (protocolFeeBps16384 <= 0n) return balanceMicros;
  // Reserve fee-on-the-full-balance (strictly ≥ fee-on-net) + 1 micro for ceil
  // rounding. Conservative on purpose: never let the MPC fail for lack of headroom.
  const reserve =
    (balanceMicros * protocolFeeBps16384 + (UMBRA_FEE_DENOM - 1n)) /
      UMBRA_FEE_DENOM +
    1n;
  const max = balanceMicros - reserve;
  return max > 0n ? max : 0n;
}

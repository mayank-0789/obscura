export type QueueTxInfo = { meta: { err: unknown } | null } | null;

export type ReconcileKind = "spend" | "deposit" | "payout";

export type ReconcileAction =
  | "confirm" // queue tx landed on-chain without error — settled
  | "fail_and_revert" // spend errored — refund the held cap
  | "resweep" // deposit errored — funds still in the agent ATA, re-run the sweep
  | "fail" // payout errored — retryable, no cap to revert
  | "leave_pending" // not on-chain yet, still fresh
  | "dead_letter"; // not on-chain yet, aged out — manual review

// T0-1: a mixer spend has no observable public transfer, so the queue tx is the
// only on-chain signal — and it's the SAME signal the merchant SDK already trusts
// to grant the paid call. On-chain-without-error ⇒ confirm. On error the next step
// is kind-specific. Not-on-chain-yet ⇒ leave pending (or dead-letter once aged).
export function decideReconcileAction(
  kind: ReconcileKind,
  txInfo: QueueTxInfo,
  opts: { agedOut?: boolean } = {},
): ReconcileAction {
  const onChain = txInfo !== null;
  const errored = txInfo?.meta?.err != null;

  if (onChain && !errored) return "confirm";
  if (errored) {
    if (kind === "spend") return "fail_and_revert";
    if (kind === "deposit") return "resweep";
    return "fail"; // payout
  }
  // Not on-chain yet.
  return opts.agedOut ? "dead_letter" : "leave_pending";
}

export type DepositRecovery = "resweep" | "needs_review";

// T0-5: decide whether a stranded deposit can be auto re-swept. Safe ONLY when the
// funds are still in the agent ATA (balance covers the expected net) — re-running
// an ATA→ETA sweep against funds that already moved would mis-credit a later deposit
// or fail. Anything short of the expected amount is an anomaly → manual review.
export function decideDepositRecovery(
  expectedMicros: bigint,
  ataBalanceMicros: bigint,
): DepositRecovery {
  return ataBalanceMicros >= expectedMicros ? "resweep" : "needs_review";
}

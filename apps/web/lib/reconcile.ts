export type QueueTxInfo = { meta: { err: unknown } | null } | null;

export type ReconcileKind = "spend" | "deposit" | "payout";

export type ReconcileAction =
  | "confirm" // queue tx landed on-chain without error — settled
  | "fail_and_revert" // spend errored — refund the held cap
  | "resweep" // deposit errored — funds still in the agent ATA, re-run the sweep
  | "fail" // payout errored — retryable, no cap to revert
  | "leave_pending" // not on-chain yet, still fresh
  | "dead_letter"; // not on-chain yet, aged out — manual review

// T0-1: a mixer spend has no public transfer, so the queue tx is the only signal —
// the same one the merchant SDK trusts. On-chain-ok ⇒ confirm; error ⇒ kind-specific.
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

// The ATA→ETA sweep is a 30s–310s MPC op, far over Helius's 1s webhook deadline,
// so it's NOT done in the webhook (which just records the deposit + acks fast).
// A deposit awaiting its FIRST sweep is `pending` with no queue signature; that's
// what reconcile picks up to initiate the sweep. Once the sweep is fired the row
// gets a queue sig (still pending) and the normal confirm-off-queue-tx path takes
// over; an errored sweep goes `uncertain` and recoverStrandedDeposits retries it.
export function depositAwaitsInitialSweep(
  status: string,
  queueSignature: string | null,
): boolean {
  return status === "pending" && queueSignature === null;
}

export type DepositRecovery = "resweep" | "needs_review";

// T0-5: re-sweep a stranded deposit only if its funds are still in the ATA; re-sweeping
// funds that already moved would mis-credit a later deposit. Anything short → review.
export function decideDepositRecovery(
  expectedMicros: bigint,
  ataBalanceMicros: bigint,
): DepositRecovery {
  return ataBalanceMicros >= expectedMicros ? "resweep" : "needs_review";
}

export type PayoutAction =
  | "sweep_to_payout" // step A landed in the own-ATA — transfer it to the payout wallet
  | "confirm" // own-ATA empty + transfer recorded — cash-out delivered
  | "fail" // step A errored, nothing moved — retryable
  | "leave_pending" // step A in flight
  | "dead_letter"; // aged out, unlanded — manual review

// Two-step cash-out recovery, decided from on-chain truth (the merchant's own ATA
// balance) so each step is resumable. Funds present ⇒ sweep (do/redo step B) even if
// a prior transfer was recorded (residual). Empty + transfer recorded ⇒ confirmed.
export function decidePayoutRecovery(input: {
  selfAtaMicros: bigint;
  transferDone: boolean;
  withdrawErrored: boolean;
  agedOut?: boolean;
}): PayoutAction {
  if (input.selfAtaMicros > 0n) return "sweep_to_payout";
  if (input.transferDone) return "confirm";
  if (input.withdrawErrored) return "fail";
  return input.agedOut ? "dead_letter" : "leave_pending";
}

export type QueueTxInfo = { meta: { err: unknown } | null } | null;

// No "confirm" — the Helius webhook confirms on the real transfer.
export type ReconcileAction = "fail_and_revert" | "leave_pending" | "dead_letter";

// Fail+revert if the queue tx errored; dead-letter if aged out; else leave pending.
// Never confirm here — queue success doesn't mean funds were delivered.
export function decideReconcileAction(
  txInfo: QueueTxInfo,
  opts: { agedOut?: boolean } = {},
): ReconcileAction {
  if (txInfo?.meta?.err != null) return "fail_and_revert";
  if (opts.agedOut) return "dead_letter";
  return "leave_pending";
}

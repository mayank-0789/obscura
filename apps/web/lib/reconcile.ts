/** Queue-tx on-chain info, narrowed to what the reconcile decision needs. */
export type QueueTxInfo = { meta: { err: unknown } | null } | null;

/** What the reconcile cron should do with a pending spend. Note: there is no
 * `"confirm"` — confirmation is owned by the Helius webhook, which observes the
 * actual on-chain transfer. `"dead_letter"` = aged-out, settlement unknown →
 * mark `uncertain` for manual review (NOT a cap-revert; it may have settled). */
export type ReconcileAction = "fail_and_revert" | "leave_pending" | "dead_letter";

/**
 * S1 ship-stopper fix. Decide the reconcile action for a pending spend from its
 * queue tx's on-chain state.
 *
 * Queue-tx success means only "the enqueue request landed" — NOT that the Arcium
 * MPC callback delivered funds. So we must NEVER confirm here (the old bug). We
 * fail + revert the cap only when the queue tx errored on-chain; otherwise we
 * leave the row pending for the Helius webhook to confirm on the real transfer.
 *
 * A queue-tx error always wins → fail+revert. Otherwise, if the row has aged out
 * (Helius confirm missed past the window), settlement is unknowable on-chain, so
 * we dead-letter it to `uncertain` for manual review rather than leave it pending
 * forever or wrongly revert a cap that may have settled.
 */
export function decideReconcileAction(
  txInfo: QueueTxInfo,
  opts: { agedOut?: boolean } = {},
): ReconcileAction {
  if (txInfo?.meta?.err != null) return "fail_and_revert";
  if (opts.agedOut) return "dead_letter";
  return "leave_pending";
}

/** Umbra MPC callback status returned at sign/deposit time. */
export type CallbackStatus = "finalized" | "pruned" | "timed-out" | null | undefined;

/** What to do with a spend given its callback status. */
export type SignSettlement = "confirmed" | "failed" | "pending";

/**
 * Classify a spend's MPC callback outcome at sign time.
 *  - "finalized" → credit landed → confirm + issue the receipt.
 *  - "pruned"    → computation dropped before the callback → nothing moved →
 *                  fail and refund the cap (the agent was not charged).
 *  - anything else (timed-out / null) → ambiguous, may still finalize async →
 *                  leave pending for reconcile/Helius; never wrongly refund.
 */
export function classifyCallback(status: CallbackStatus): SignSettlement {
  if (status === "finalized") return "confirmed";
  if (status === "pruned") return "failed";
  return "pending";
}

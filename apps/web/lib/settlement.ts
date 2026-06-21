/** Umbra MPC callback status returned at sign/deposit time. */
export type CallbackStatus = "finalized" | "pruned" | "timed-out" | null | undefined;

/** What to do with a spend given its callback status. */
export type SignSettlement = "confirmed" | "failed" | "pending";

// finalized → confirm; pruned → fail + refund (nothing moved);
// else pending — may still finalize async, so never refund.
export function classifyCallback(status: CallbackStatus): SignSettlement {
  if (status === "finalized") return "confirmed";
  if (status === "pruned") return "failed";
  return "pending";
}

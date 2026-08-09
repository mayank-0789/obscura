// Wire shape for agents returned to the client. bigints are serialized as
// strings to survive JSON.stringify. Dates are ISO strings on the wire.
// This file is intentionally not server-only — client hooks import it too.

export type AgentStatus = "active" | "paused" | "cancelled";
/** Umbra-side readiness. Separate axis from AgentStatus: an agent can be
 *  operator-active but not yet registered on Umbra, and cannot spend until it is. */
export type UmbraStatus = "registering" | "active" | "deregistered";
export type BudgetPeriod = "monthly" | "daily";

export type AgentDTO = {
  id: string;
  name: string;
  // Solana pubkey (base58) of the agent's Umbra-side keypair. The encrypted
  // token account (ETA) lives at a PDA derived from this address + the mint.
  etaAddress: string;
  status: AgentStatus;
  umbraStatus: UmbraStatus;
  createdAt: string;
  budget: {
    period: BudgetPeriod;
    capUsdg: string;
    spentUsdg: string;
  } | null;
};

import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import {
  db,
  agents,
  agentApiKeys,
  budgets,
  type Agent,
  type Budget,
} from "@/lib/db";
import { hashAgentApiKey } from "@/lib/agent-keys";
import { apiError } from "@/lib/api";

export type AgentAuthErrorCode =
  | "missing_token"
  | "invalid_token"
  | "agent_inactive";

export class AgentAuthError extends Error {
  constructor(
    public readonly code: AgentAuthErrorCode,
    /** Optional human-readable detail surfaced to the SDK alongside the code. */
    public readonly detail?: string,
  ) {
    super(detail ?? code);
    this.name = "AgentAuthError";
  }
}

export type AuthedAgentContext = {
  agent: Agent;
  budget: Budget;
};

/** Bearer pk_ key → agent context. Distinct from session-based lib/auth.ts. */
export async function requireAgentApiKey(
  req: Request,
): Promise<AuthedAgentContext> {
  const token = req.headers
    .get("authorization")
    ?.replace(/^Bearer\s+/i, "")
    .trim();
  if (!token) throw new AgentAuthError("missing_token");

  const keyHash = hashAgentApiKey(token);

  const rows = await db
    .select({ agent: agents, budget: budgets })
    .from(agentApiKeys)
    .innerJoin(agents, eq(agents.id, agentApiKeys.agentId))
    .innerJoin(budgets, eq(budgets.agentId, agents.id))
    .where(
      and(eq(agentApiKeys.keyHash, keyHash), isNull(agentApiKeys.revokedAt)),
    )
    .limit(1);

  const row = rows[0];
  if (!row) throw new AgentAuthError("invalid_token");

  if (row.agent.status !== "active") {
    throw new AgentAuthError("agent_inactive");
  }

  // Umbra-side readiness is a SEPARATE axis from the operator-facing status, and
  // it was never checked: a key issued at creation worked immediately, so a spend
  // could reach the mixer before the agent was registered and burn ~10s before
  // failing. Merchants were already gated this way in x402/sign; agents were not.
  if (row.agent.umbraStatus !== "active") {
    throw new AgentAuthError(
      "agent_inactive",
      "agent is still being provisioned — retry in a moment",
    );
  }

  return { agent: row.agent, budget: row.budget };
}

export async function agentAuthGuard(
  req: Request,
): Promise<AuthedAgentContext | Response> {
  try {
    return await requireAgentApiKey(req);
  } catch (err) {
    if (err instanceof AgentAuthError) return apiError(err.code, err.detail);
    throw err;
  }
}

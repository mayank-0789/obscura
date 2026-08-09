import "server-only";
import type { Agent, Budget } from "@/lib/db";
import type { AgentDTO } from "@/types/agent";

type BudgetSnapshot = Pick<Budget, "period" | "capUsdg" | "spentUsdg">;

/** DB row → wire. bigints stringified, Date → ISO. */
export function serializeAgent(
  agent: Agent,
  budget: BudgetSnapshot | null,
): AgentDTO {
  return {
    id: agent.id,
    name: agent.name,
    etaAddress: agent.etaAddress,
    status: agent.status,
    umbraStatus: agent.umbraStatus,
    createdAt: agent.createdAt.toISOString(),
    budget: budget
      ? {
          period: budget.period,
          capUsdg: budget.capUsdg.toString(),
          spentUsdg: budget.spentUsdg.toString(),
        }
      : null,
  };
}

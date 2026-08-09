import { z } from "zod";
import { count, desc, eq } from "drizzle-orm";
import {
  db,
  agents,
  budgets,
  agentApiKeys,
  type Agent,
  type User,
} from "@/lib/db";
import { authGuard } from "@/lib/auth";
import { apiError, apiOk } from "@/lib/api";
import { generateAgentApiKey } from "@/lib/agent-keys";
import { serializeAgent } from "@/lib/agent-serialize";
import { checkLimit } from "@/lib/ratelimit";
import { deriveAgentEtaAddress } from "@/lib/umbra";
import { finishAgentProvisioning } from "@/lib/agent-provisioning";

const AGENTS_PER_USER_LIMIT = 50;

// How long creation waits for Umbra registration before handing off to the cron.
// Comfortably covers a warm registration (~5s) without risking a proxy timeout on
// a cold one (~30s).
const PROVISION_WAIT_MS = 12_000;

const CreateAgentBody = z.object({
  name: z.string().trim().min(1).max(60),
  // Monthly spend cap in whole USDC dollars (stored as 6-dec micros).
  monthlyCapUsdc: z.number().int().positive().max(1_000_000),
});

export async function GET(req: Request) {
  const user = await authGuard(req);
  if (user instanceof Response) return user;

  const rows = await db
    .select({ agent: agents, budget: budgets })
    .from(agents)
    .leftJoin(budgets, eq(budgets.agentId, agents.id))
    .where(eq(agents.userId, user.id))
    .orderBy(desc(agents.createdAt));

  return apiOk({
    agents: rows.map(({ agent, budget }) => serializeAgent(agent, budget)),
  });
}

export async function POST(req: Request) {
  const user = await authGuard(req);
  if (user instanceof Response) return user;

  const body = await parseBody(req);
  if (body instanceof Response) return body;

  const allowed = await checkLimit("create-agent", user.id, 5, "1 h");
  if (!allowed) return apiError("rate_limited");

  const [{ value: agentCount } = { value: 0 }] = await db
    .select({ value: count() })
    .from(agents)
    .where(eq(agents.userId, user.id));
  if (agentCount >= AGENTS_PER_USER_LIMIT) return apiError("agent_limit_reached");

  // Pre-generate the UUID so eta_address derivation is deterministic before I/O.
  const agentId = crypto.randomUUID();
  const etaAddress = deriveAgentEtaAddress(agentId);
  const capUsdg = BigInt(body.monthlyCapUsdc) * 1_000_000n; // dollars → 6-dec micros
  const apiKey = generateAgentApiKey();
  console.info(
    `[agents/create] user=${user.id} agent=${agentId} ` +
      `eta=${etaAddress.slice(0, 6)}… → inserting row (registering)`,
  );

  // T1-3: insert ('registering') BEFORE fund/register, then flip 'active'. A failed
  // setup leaves a non-transacting 'registering' row, not orphaned treasury SOL.
  let agent: Agent;
  try {
    agent = await insertAgentRows({
      agentId,
      user,
      name: body.name,
      etaAddress,
      capUsdg,
      apiKeyHash: apiKey.hash,
    });
  } catch (err) {
    console.error("[agents/create] db insert", err);
    return apiError("server_error");
  }

  // Umbra registration is a ~30s cold Groth16. Wait for it, but only up to a
  // bound: past that we return the agent as `registering` and the reconcile cron
  // finishes the job. Previously an unbounded await meant a proxy timeout stranded
  // the row forever with no resume path. The work keeps running either way — the
  // lock inside finishAgentProvisioning stops the cron duplicating it.
  const provisioning = finishAgentProvisioning({ agentId, etaAddress });
  const outcome = await Promise.race([
    provisioning,
    new Promise<"timeout">((resolve) =>
      setTimeout(() => resolve("timeout"), PROVISION_WAIT_MS),
    ),
  ]);
  if (outcome === "timeout") {
    console.warn(
      `[agents/create] agent=${agentId} still provisioning after ${PROVISION_WAIT_MS}ms — ` +
        "returning early; cron will finish it",
    );
  }
  // Don't let an unobserved rejection crash the process once we've stopped waiting.
  void provisioning.catch(() => {});

  const [current] = await db
    .select()
    .from(agents)
    .where(eq(agents.id, agentId))
    .limit(1);
  const row = current ?? agent;

  return apiOk(
    {
      agent: serializeAgent(row, {
        period: "monthly",
        capUsdg,
        spentUsdg: 0n,
      }),
      apiKey: apiKey.plaintext,
      // Null while provisioning is still in flight; the dashboard polls and picks
      // the airdrop up once the agent goes active.
      airdrop:
        row.testAirdropUsdg != null
          ? { fundedUsdc: Number(row.testAirdropUsdg / 1_000_000n) }
          : null,
    },
    { status: 201 },
  );
}

async function parseBody(req: Request) {
  try {
    return CreateAgentBody.parse(await req.json());
  } catch {
    return apiError("bad_request");
  }
}

async function insertAgentRows(input: {
  agentId: string;
  user: User;
  name: string;
  etaAddress: string;
  capUsdg: bigint;
  apiKeyHash: string;
}): Promise<Agent> {
  const inserted = await db.transaction(async (tx) => {
    const agentRows = await tx
      .insert(agents)
      .values({
        id: input.agentId,
        userId: input.user.id,
        name: input.name,
        etaAddress: input.etaAddress,
        umbraStatus: "registering",
      })
      .returning();
    await tx.insert(budgets).values({
      agentId: input.agentId,
      capUsdg: input.capUsdg,
    });
    await tx.insert(agentApiKeys).values({
      agentId: input.agentId,
      keyHash: input.apiKeyHash,
      label: "Initial key",
    });
    return agentRows;
  });

  const agent = inserted[0];
  if (!agent) throw new Error("agents insert returned no rows");
  return agent;
}

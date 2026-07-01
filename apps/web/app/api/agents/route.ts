import { z } from "zod";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import {
  db,
  agents,
  budgets,
  agentApiKeys,
  transactions,
  type Agent,
  type User,
} from "@/lib/db";
import { authGuard } from "@/lib/auth";
import { apiError, apiOk } from "@/lib/api";
import { env } from "@/lib/env";
import { generateAgentApiKey } from "@/lib/agent-keys";
import { serializeAgent } from "@/lib/agent-serialize";
import { checkLimit } from "@/lib/ratelimit";
import { decideAirdrop } from "@/lib/airdrop";
import {
  airdropStablecoinToAgentAta,
  deriveAgentEtaAddress,
  fundSubjectAddressIfNeeded,
  registerSubjectOnUmbra,
} from "@/lib/umbra";
import { registerAgentDepositAddress } from "@/lib/helius";

const AGENTS_PER_USER_LIMIT = 50;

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

  const setup = await setupAgentWallet({ agentId, etaAddress });
  if (setup instanceof Response) {
    // Row persists as 'registering' for a later resume/cleanup; funding is
    // idempotent so a retry recovers instead of re-funding a fresh address.
    return setup;
  }

  const [activated] = await db
    .update(agents)
    .set({ umbraStatus: "active", umbraRegisteredAt: new Date() })
    .where(eq(agents.id, agentId))
    .returning();
  console.info(
    `[agents/create] ✓ agent=${agentId} eta=${etaAddress.slice(0, 6)}… active`,
  );

  // Best-effort devnet/staging test funding so the new agent can immediately run
  // the top-up → spend → cash-out loop (no public dUSDC faucet). Hard-blocked on
  // mainnet by the guard; never fails agent creation. Returns the funded dollar
  // amount (or null) so the client can confirm it to the user.
  const fundedUsdc = await maybeAirdropTestFunds({ agentId, etaAddress });

  return apiOk(
    {
      agent: serializeAgent(activated ?? agent, {
        period: "monthly",
        capUsdg,
        spentUsdg: 0n,
      }),
      apiKey: apiKey.plaintext,
      airdrop: fundedUsdc != null ? { fundedUsdc } : null,
    },
    { status: 201 },
  );
}

/** Returns the funded amount in whole USDC dollars, or null if nothing was
 *  handed out (mainnet, disabled, cap-exhausted, or a non-fatal transfer error). */
async function maybeAirdropTestFunds(input: {
  agentId: string;
  etaAddress: string;
}): Promise<number | null> {
  const amountMicros = BigInt(env.AIRDROP_AMOUNT_USDC) * 1_000_000n;
  const capMicros = BigInt(env.AIRDROP_CAP_USDC) * 1_000_000n;
  try {
    const [{ total } = { total: "0" }] = await db
      .select({
        total: sql<string>`coalesce(sum(${agents.testAirdropUsdg}), 0)`,
      })
      .from(agents);
    const decision = decideAirdrop({
      network: env.UMBRA_NETWORK,
      amountMicros,
      alreadyAirdropped: false, // freshly-created row → marker is null
      totalAirdroppedMicros: BigInt(total),
      capMicros,
    });
    if (!decision.airdrop) {
      console.info(
        `[agents/create] airdrop skipped agent=${input.agentId} reason=${decision.reason}`,
      );
      return null;
    }
    const sig = await airdropStablecoinToAgentAta(
      input.etaAddress,
      amountMicros,
    );
    // Record the deposit so reconcile sweeps it ATA→ETA. The Helius webhook can't
    // do this: it skips treasury-sourced transfers (defensive), and the airdrop is
    // treasury-sourced. So we record the pending deposit ourselves (no queue sig);
    // `initiateDepositSweeps` in reconcile owns the actual sweep. dedup on the sig.
    await db
      .insert(transactions)
      .values({
        agentId: input.agentId,
        kind: "deposit",
        direction: "in",
        amountUsdg: amountMicros,
        counterparty: env.TREASURY_PUBLIC_KEY,
        depositTxSignature: sig,
        status: "pending",
        memo: "test-fund airdrop (devnet/staging)",
      })
      .onConflictDoNothing({ target: transactions.depositTxSignature });
    // Guarded on NULL so a re-entry can't double-mark (transfer is one-shot per
    // creation anyway).
    await db
      .update(agents)
      .set({ testAirdropSignature: sig, testAirdropUsdg: amountMicros })
      .where(
        and(eq(agents.id, input.agentId), isNull(agents.testAirdropSignature)),
      );
    console.info(
      `[agents/create] ✓ airdropped ${amountMicros} to agent=${input.agentId} sig=${sig} → pending deposit recorded (reconcile sweeps)`,
    );
    return env.AIRDROP_AMOUNT_USDC;
  } catch (err) {
    console.error(
      `[agents/create] airdrop failed for agent=${input.agentId} (non-fatal):`,
      err,
    );
    return null;
  }
}

async function parseBody(req: Request) {
  try {
    return CreateAgentBody.parse(await req.json());
  } catch {
    return apiError("bad_request");
  }
}

async function setupAgentWallet(input: {
  agentId: string;
  etaAddress: string;
}): Promise<void | Response> {
  try {
    await fundSubjectAddressIfNeeded(input.etaAddress);
    // Register on Umbra up front so later deposits/transfers don't fail.
    await registerSubjectOnUmbra("agent", input.agentId);
    // Watch the deposit address so direct USDC deposits trigger the ATA→ETA
    // sweep (best-effort; the helius reconciler re-adds on drift).
    await registerAgentDepositAddress(input.etaAddress);
  } catch (err) {
    console.error(
      `[agents/create] umbra setup failed for agent=${input.agentId} (left 'registering'):`,
      err,
    );
    return apiError("server_error");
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

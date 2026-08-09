import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, agents, transactions } from "@/lib/db";
import { env } from "@/lib/env";
import { decideAirdrop } from "@/lib/airdrop";
import {
  airdropStablecoinToAgentAta,
  fundSubjectAddressIfNeeded,
  registerSubjectOnUmbra,
} from "@/lib/umbra";
import { registerAgentDepositAddress } from "@/lib/helius";
import { tryAcquireLock, releaseLock } from "@/lib/ratelimit";

// Agent setup is fund -> register on Umbra (a ~30s cold Groth16) -> watch the
// deposit address -> optional devnet airdrop -> flip `active`.
//
// It used to run to completion inside the creation request, which meant a proxy
// timeout stranded the row in `registering` with no recovery path — merchants had
// a resume path (provisionMerchant re-runs finishMerchantSetup), agents did not.
//
// Now the work lives here so BOTH the creation request and the reconcile cron can
// drive it, under one lock so they can't duplicate effort. Every step is
// idempotent: funding is a low-watermark top-up, Umbra registration reads the
// on-chain status bits and skips completed steps, Helius registration is a
// set-add, and the airdrop is guarded by a NULL signature marker.

const PROVISION_LOCK_TTL_MS = 5 * 60 * 1000;

export type ProvisionOutcome = "active" | "in_progress" | "failed";

function lockKey(agentId: string): string {
  return `provision:agent:${agentId}`;
}

/**
 * Run agent setup to completion and flip the row to `active`.
 * Returns `in_progress` when another runner already holds the lock.
 */
export async function finishAgentProvisioning(input: {
  agentId: string;
  etaAddress: string;
}): Promise<ProvisionOutcome> {
  const token = await tryAcquireLock(lockKey(input.agentId), PROVISION_LOCK_TTL_MS);
  if (!token) return "in_progress";
  try {
    await fundSubjectAddressIfNeeded(input.etaAddress);
    await registerSubjectOnUmbra("agent", input.agentId);
    // Best-effort: without it deposits are only detected after the next Helius
    // drift reconciliation, which the cron now runs automatically.
    await registerAgentDepositAddress(input.etaAddress).catch((err) => {
      console.error(
        `[agents/provision] helius watch failed for agent=${input.agentId} (cron will heal):`,
        err,
      );
    });

    const [activated] = await db
      .update(agents)
      .set({ umbraStatus: "active", umbraRegisteredAt: new Date() })
      .where(eq(agents.id, input.agentId))
      .returning({ id: agents.id });
    if (!activated) return "failed";

    // Test funds after activation so a failure here can never block the agent.
    await maybeAirdropTestFunds(input);
    console.info(`[agents/provision] ✓ agent=${input.agentId} active`);
    return "active";
  } catch (err) {
    console.error(
      `[agents/provision] agent=${input.agentId} setup failed (left 'registering', cron retries):`,
      err instanceof Error ? err.message : err,
    );
    return "failed";
  } finally {
    await releaseLock(lockKey(input.agentId), token);
  }
}

/**
 * Devnet/staging test funding. Hard-blocked on mainnet by `decideAirdrop`, bounded
 * globally by AIRDROP_CAP_USDC, and idempotent via the NULL-signature guard.
 * Returns the funded dollar amount, or null when nothing was handed out.
 */
export async function maybeAirdropTestFunds(input: {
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

    const [row] = await db
      .select({ marker: agents.testAirdropSignature })
      .from(agents)
      .where(eq(agents.id, input.agentId))
      .limit(1);

    const decision = decideAirdrop({
      network: env.UMBRA_NETWORK,
      amountMicros,
      alreadyAirdropped: row?.marker != null,
      totalAirdroppedMicros: BigInt(total),
      capMicros,
    });
    if (!decision.airdrop) {
      console.info(
        `[agents/provision] airdrop skipped agent=${input.agentId} reason=${decision.reason}`,
      );
      return null;
    }

    const sig = await airdropStablecoinToAgentAta(input.etaAddress, amountMicros);

    // Record the deposit so reconcile sweeps it ATA→ETA. The Helius webhook can't:
    // it skips treasury-sourced transfers, and the airdrop is treasury-sourced.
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

    await db
      .update(agents)
      .set({ testAirdropSignature: sig, testAirdropUsdg: amountMicros })
      .where(
        and(eq(agents.id, input.agentId), isNull(agents.testAirdropSignature)),
      );

    console.info(
      `[agents/provision] ✓ airdropped ${amountMicros} to agent=${input.agentId} sig=${sig}`,
    );
    return env.AIRDROP_AMOUNT_USDC;
  } catch (err) {
    console.error(
      `[agents/provision] airdrop failed for agent=${input.agentId} (non-fatal):`,
      err,
    );
    return null;
  }
}

/**
 * Cron entrypoint: finish agents stranded in `registering`. Bounded per tick
 * because Umbra registration is a slow MPC/Groth16 op.
 */
export async function resumeStrandedAgentProvisioning(limit = 2): Promise<{
  resumeAttempted: number;
  resumeActivated: number;
}> {
  const stranded = await db
    .select({ id: agents.id, etaAddress: agents.etaAddress })
    .from(agents)
    .where(
      and(
        eq(agents.umbraStatus, "registering"),
        // Give the creating request a head start before taking over.
        sql`${agents.createdAt} < now() - interval '60 seconds'`,
      ),
    )
    .limit(limit);

  let resumeActivated = 0;
  for (const agent of stranded) {
    const outcome = await finishAgentProvisioning({
      agentId: agent.id,
      etaAddress: agent.etaAddress,
    });
    if (outcome === "active") resumeActivated += 1;
  }
  return { resumeAttempted: stranded.length, resumeActivated };
}

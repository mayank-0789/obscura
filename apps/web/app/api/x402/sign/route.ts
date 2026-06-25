import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, budgets, transactions, merchants } from "@/lib/db";
import { apiError, apiOk } from "@/lib/api";
import { agentAuthGuard } from "@/lib/agent-auth";
import { env } from "@/lib/env";
import {
  createReceiverClaimableUtxo,
  getEncryptedBalance,
  fundSubjectAddressIfNeeded,
} from "@/lib/umbra";
import { signAttestation } from "@/lib/attestation";
import { debitCap } from "@/lib/budget-ops";
import { classifyCallback } from "@/lib/settlement";
import { acquireInFlight, releaseInFlight } from "@/lib/inflight";
import { getInFlightStore, tryAcquireLock, releaseLock } from "@/lib/ratelimit";
import { PublicKey } from "@obscura-app/solana";
import type { PaymentRequired, PaymentRequirements } from "x402-solana";
import {
  SOLANA_MAINNET_CAIP2,
  SOLANA_DEVNET_CAIP2,
} from "x402-solana";

const SignBody = z.object({
  paymentRequiredHeader: z.string().min(1),
  resourceUrl: z.string().url(),
  // Client-generated, reused across retries of one payment.
  // Required: closes the no-key dedup bypass.
  idempotencyKey: z.string().min(1).max(200),
});

// How long a used idempotency key blocks a re-charge.
const IDEM_TTL_MS = 24 * 60 * 60 * 1000;

// Networks accepted in an x402 challenge: alias + canonical CAIP-2,
// both from x402-solana so decode/validate can't drift.
function acceptedNetworks(): readonly string[] {
  return env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta"
    ? ["solana", SOLANA_MAINNET_CAIP2]
    : ["solana-devnet", SOLANA_DEVNET_CAIP2];
}

// In-flight guard (Redis-backed, multi-instance safe; in-memory in dev):
// collapses duplicate retries + caps concurrent signs per agent.
const PER_AGENT_INFLIGHT_LIMIT = 3;
const INFLIGHT_TTL_MS = 90_000; // > sign timeout; auto-frees a crashed request

function signFingerprint(
  agentId: string,
  resourceUrl: string,
  requirements: PaymentRequirements,
): string {
  return [
    agentId,
    resourceUrl,
    requirements.amount,
    requirements.payTo,
    requirements.asset,
  ].join("|");
}

export async function POST(req: Request) {
  const ctx = await agentAuthGuard(req);
  if (ctx instanceof Response) return ctx;
  const { agent, budget } = ctx;

  let body: z.infer<typeof SignBody>;
  try {
    body = SignBody.parse(await req.json());
  } catch {
    return apiError("bad_request");
  }

  const requirements = decodePaymentRequirements(body.paymentRequiredHeader);
  if (!requirements) return apiError("invalid_challenge");

  const validation = validateRequirements(requirements);
  if (validation) return apiError("invalid_challenge", validation);

  const amount = BigInt(requirements.amount);

  const fingerprint = signFingerprint(agent.id, body.resourceUrl, requirements);
  const store = getInFlightStore();
  const acquired = await acquireInFlight(store, {
    fingerprint,
    agentId: agent.id,
    limit: PER_AGENT_INFLIGHT_LIMIT,
    ttlMs: INFLIGHT_TTL_MS,
  });
  if (!acquired.ok) return apiError(acquired.code, acquired.message);
  try {
    return await performSign({ agent, budget, body, requirements, amount });
  } finally {
    await releaseInFlight(store, { fingerprint, agentId: agent.id });
  }
}

async function performSign(input: {
  agent: { id: string; etaAddress: string };
  budget: { id: string };
  body: z.infer<typeof SignBody>;
  requirements: PaymentRequirements;
  amount: bigint;
}): Promise<Response> {
  const { agent, budget, body, requirements, amount } = input;
  const t0 = Date.now(); // hot-path timing
  const idemLockKey = `idem:${agent.id}:${body.idempotencyKey}`;

  // Recipient must be an active merchant, else funds leave into an
  // unclaimable note. Check before any debit or mint.
  const [merchant] = await db
    .select({ id: merchants.id })
    .from(merchants)
    .where(
      and(
        eq(merchants.etaAddress, requirements.payTo),
        eq(merchants.umbraStatus, "active"),
      ),
    )
    .limit(1);
  if (!merchant) {
    return apiError("bad_request", "payTo is not an active registered merchant");
  }

  // Lazy monthly reset: zero the spend and roll the period forward
  // (atomic UPDATE … WHERE due — no read needed).
  const dueReset = sql`${budgets.agentId} = ${agent.id} AND ${budgets.period} = 'monthly' AND now() - ${budgets.periodStart} >= interval '1 month'`;
  await db
    .update(budgets)
    .set({
      spentUsdg: sql`0`,
      periodStart: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(dueReset);

  // Balance pre-check is racy under concurrent spends — fine; worst case is a wasted prove.
  try {
    const balance = await getEncryptedBalance("agent", agent.id);
    const effective = balance ?? 0n;
    if (effective < amount) {
      return apiError(
        "insufficient_funds",
        `agent balance ${effective} < amount ${amount}; top up before retrying`,
      );
    }
  } catch (err) {
    console.warn(
      `[x402/sign] balance pre-check failed for agent=${agent.id} (proceeding):`,
      err,
    );
  }

  const merchantHost = safeHost(body.resourceUrl);

  // Reserve the key after the gates (a rejected request mustn't burn it);
  // released below on no-charge paths. 24h TTL.
  const idemToken = await tryAcquireLock(idemLockKey, IDEM_TTL_MS);
  if (!idemToken) {
    return apiError(
      "conflict",
      "duplicate request: this idempotency key was already processed",
    );
  }

  // T1-4: debit the cap and INSERT the pending row in ONE transaction. A crash
  // between them would otherwise leave the cap moved with no row → invisible to
  // reconcile and never refunded. The mixer call stays OUTSIDE the tx (it's a slow
  // network op). A duplicate (no row) throws to roll the debit back — so no manual
  // revert, and no charge for a dupe.
  const DUPLICATE = Symbol("duplicate");
  let pendingTxId: string;
  try {
    const result = await db.transaction(async (tx) => {
      const period = await debitCap(tx, { agentId: agent.id, amount });
      if (!period) return "over_cap" as const;
      const [row] = await tx
        .insert(transactions)
        .values({
          agentId: agent.id,
          kind: "spend",
          direction: "out",
          amountUsdg: amount,
          counterparty: requirements.payTo,
          merchantHost,
          chargePeriodStart: period,
          idempotencyKey: body.idempotencyKey,
          status: "pending",
        })
        // DB backstop if the Redis lock was lost: the partial unique index
        // makes a duplicate (agent, key) a no-op so we never double-charge.
        .onConflictDoNothing({
          target: [transactions.agentId, transactions.idempotencyKey],
          where: sql`${transactions.idempotencyKey} is not null and ${transactions.status} <> 'failed'`,
        })
        .returning({ id: transactions.id });
      if (!row) throw DUPLICATE; // roll the debit back — the dupe must not charge
      return { period, id: row.id };
    });

    if (result === "over_cap") {
      await releaseLock(idemLockKey, idemToken); // nothing charged → free the key
      return apiError("over_cap", `amount ${amount} would exceed monthly cap`);
    }
    pendingTxId = result.id;
  } catch (err) {
    if (err === DUPLICATE) {
      // Original charge stands; our debit rolled back. Keep the lock (real dupe).
      return apiError(
        "conflict",
        "duplicate request: this idempotency key was already processed",
      );
    }
    console.error(
      `[x402/sign] cap-debit + pending-tx insert tx failed for agent=${agent.id}:`,
      err,
    );
    await releaseLock(idemLockKey, idemToken); // debit rolled back → allow a retry
    return apiError("server_error");
  }

  try {
    // The note-create is agent-gas-paid, and spends (unlike deposits) don't
    // otherwise refill the agent's SOL — so top up here too, or a high-frequency
    // agent drains its tank between deposits and its spends start failing.
    // Best-effort: a refill hiccup must never fail a call the agent could pay for;
    // the band means this only touches treasury when genuinely low (~rare). The
    // added latency is noise next to the multi-second MPC note-create.
    try {
      await fundSubjectAddressIfNeeded(agent.etaAddress);
    } catch (err) {
      console.warn(
        `[x402/sign] agent=${agent.id} pre-spend SOL top-up failed (continuing):`,
        err instanceof Error ? err.message : err,
      );
    }

    const tBeforeMixer = Date.now();
    const result = await createReceiverClaimableUtxo({
      fromSubject: "agent",
      fromSubjectId: agent.id,
      recipientEtaAddress: requirements.payTo,
      amountMicros: amount,
    });
    const mixerMs = Date.now() - tBeforeMixer;

    const settlement = classifyCallback(result.callbackStatus);
    await db
      .update(transactions)
      .set({
        queueSignature: result.queueSignature,
        callbackSignature: result.callbackSignature ?? null,
        callbackStatus: result.callbackStatus ?? null,
        solanaSig: result.callbackSignature ?? null,
        status: settlement,
        confirmedAt: settlement === "confirmed" ? sql`now()` : null,
      })
      .where(eq(transactions.id, pendingTxId));

    if (settlement === "failed") {
      // pruned: MPC dropped before callback, so the credit did NOT land.
      // Refund the cap — the agent wasn't charged.
      await safeRevertCap(budget.id, amount);
      await releaseLock(idemLockKey, idemToken); // credit didn't land → allow a retry
      console.warn(
        `[x402/sign] tx=${pendingTxId} agent=${agent.id} callbackStatus=pruned ` +
          `— credit did not land; cap reverted`,
      );
      return apiError(
        "signing_failed",
        "payment did not go through; you were not charged — safe to retry",
      );
    }

    if (settlement === "pending") {
      // T0-2: timed-out/unknown — the queue tx is on-chain, so the merchant SDK
      // can already verify it (it grants on queue-tx-without-error), and the cap
      // is held so issuing the header can't double-spend. DON'T bail: fall through
      // and return the header so the agent can complete the call it paid for.
      // Reconcile confirms the row async (T0-1). The row stays 'pending' here.
      console.warn(
        `[x402/sign] tx=${pendingTxId} agent=${agent.id} ` +
          `callbackStatus=${result.callbackStatus ?? "(none)"} ` +
          `queueSig=${result.queueSignature} — in flight; cap held, ` +
          "issuing header, reconcile will confirm",
      );
    }

    // Sign the payment so the merchant can verify recipient/amount/resource
    // (the mixer hides them on-chain). attestedAt is captured once and signed.
    const attestedAt = Date.now().toString();
    const attestation = signAttestation(
      {
        network: requirements.network,
        asset: requirements.asset,
        amount: requirements.amount,
        recipient: requirements.payTo,
        resource: body.resourceUrl,
        queueSignature: result.queueSignature,
        callbackSignature: result.callbackSignature ?? "",
        attestedAt,
      },
      env.OBSCURA_ATTESTATION_SECRET,
    );

    const paymentSignatureHeader = encodePaymentHeader({
      scheme: "umbra-mixer-v1",
      network: requirements.network,
      asset: requirements.asset,
      amount: requirements.amount,
      recipientEtaAddress: requirements.payTo,
      resource: body.resourceUrl,
      queueSignature: result.queueSignature,
      callbackSignature: result.callbackSignature ?? undefined,
      attestation,
      attestedAt,
    });
    // Timing: pre-mixer (DB+balance) vs mixer (ZK+MPC) vs total.
    console.info(
      `[x402/sign] timing preMixer=${tBeforeMixer - t0}ms mixer=${mixerMs}ms total=${Date.now() - t0}ms`,
    );
    return apiOk({ paymentSignatureHeader });
  } catch (err) {
    console.error(
      `[x402/sign] umbra mixer failed for agent=${agent.id} tx=${pendingTxId}:`,
      err,
    );
    await safeRevertCap(budget.id, amount);
    await safeMarkTxFailed(pendingTxId, err);
    await releaseLock(idemLockKey, idemToken); // exception before settlement → allow a retry
    return apiError("signing_failed");
  }
}

function decodePaymentRequirements(
  headerB64: string,
): PaymentRequirements | null {
  try {
    const raw = Buffer.from(headerB64, "base64").toString("utf8");
    const parsed = JSON.parse(raw) as PaymentRequired;
    if (!Array.isArray(parsed.accepts) || parsed.accepts.length === 0) {
      return null;
    }

    const allowed = acceptedNetworks();
    const match = parsed.accepts.find(
      (r) => r.scheme === "exact" && allowed.includes(r.network as string),
    );
    return match ?? null;
  } catch {
    return null;
  }
}

function validateRequirements(r: PaymentRequirements): string | null {
  if (r.asset !== env.STABLECOIN_MINT) {
    return "asset mint does not match configured stablecoin";
  }
  if (!isValidPubkey(r.asset)) return "asset is not a valid Solana pubkey";
  if (!r.payTo) return "payTo missing";
  if (!isValidPubkey(r.payTo)) return "payTo is not a valid Solana pubkey";

  const networkStr = r.network as unknown as string | undefined;
  if (networkStr && !acceptedNetworks().includes(networkStr)) {
    return `network mismatch: requirements ask for ${networkStr}, this server is on ${env.NEXT_PUBLIC_SOLANA_CLUSTER}`;
  }

  // Canonical decimal only — BigInt() tolerates "0x10"/whitespace, which
  // would make the signed amount non-canonical. Reject upfront.
  if (!/^[0-9]+$/.test(r.amount)) return "amount is not a canonical integer";
  let amt: bigint;
  try {
    amt = BigInt(r.amount);
  } catch {
    return "amount is not an integer";
  }
  if (amt <= 0n) return "amount must be positive";
  return null;
}

function isValidPubkey(s: string): boolean {
  try {
    new PublicKey(s);
    return true;
  } catch {
    return false;
  }
}

type UmbraPaymentEnvelope = {
  scheme: "umbra-mixer-v1";
  network: string;
  asset: string;
  amount: string;
  recipientEtaAddress: string;
  resource: string;
  queueSignature: string;
  callbackSignature?: string;
  // Obscura's ed25519 signature over the payment (base64); merchant verifies it.
  attestation: string;
  attestedAt: string; // unix-ms when signed (freshness)
};

function encodePaymentHeader(envelope: UmbraPaymentEnvelope): string {
  return Buffer.from(JSON.stringify(envelope), "utf8").toString("base64");
}

async function safeRevertCap(
  budgetId: string,
  amount: bigint,
): Promise<void> {
  try {
    // GREATEST(…, 0): naive subtraction can drive spent_usdg negative under contention.
    await db
      .update(budgets)
      .set({
        spentUsdg: sql`GREATEST(${budgets.spentUsdg} - ${amount}, 0)`,
      })
      .where(eq(budgets.id, budgetId));
  } catch (err) {
    console.error(
      `[x402/sign] CRITICAL: revertCap failed for budget=${budgetId} amount=${amount}:`,
      err,
    );
  }
}

async function safeMarkTxFailed(txId: string, err: unknown): Promise<void> {
  try {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(transactions)
      .set({ status: "failed", memo: message.slice(0, 500) })
      .where(eq(transactions.id, txId));
  } catch (dbErr) {
    console.error(
      `[x402/sign] failed to mark tx=${txId} failed (non-critical):`,
      dbErr,
    );
  }
}

function safeHost(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

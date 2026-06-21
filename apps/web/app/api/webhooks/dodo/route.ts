import { z } from "zod";
import { and, eq } from "drizzle-orm";
import type {
  DisputeOpenedWebhookEvent,
  PaymentFailedWebhookEvent,
  PaymentSucceededWebhookEvent,
  RefundSucceededWebhookEvent,
  UnwrapWebhookEvent,
} from "dodopayments/resources/webhooks/webhooks";
import {
  db,
  agents,
  transactions,
  webhookLog,
  type WebhookLog,
} from "@/lib/db";
import { apiError, apiOk } from "@/lib/api";
import { verifyDodoWebhook, WebhookVerifyError } from "@/lib/dodo/webhook";
import { calculateTopupBreakdown } from "@/lib/pricing";
import { depositTreasuryToEncryptedAccount } from "@/lib/umbra";
import { shortAddr } from "@/lib/log-redact";
import { tryAcquireLock, releaseLock } from "@/lib/ratelimit";

// Covers a slow Umbra deposit; auto-expires if a delivery crashes mid-credit.
const DODO_CREDIT_LOCK_TTL_MS = 3 * 60 * 1000;
import { assertU64 } from "@umbra-privacy/sdk/types";

// Sentinel on transactions.memo while the Umbra deposit is in-flight. Cleared on success.
const DEPOSIT_IN_FLIGHT_MEMO = "umbra_deposit_in_flight";

const PaymentMetadata = z.object({
  agent_id: z.string().uuid(),
  amount_inr_paise: z.string().regex(/^\d+$/),
  user_id: z.string().uuid(),
  rate_snapshot: z.string().regex(/^\d+(\.\d+)?$/),
});

// Idempotency layers, in order:
//   1. Signature verification.
//   2. webhook_log UNIQUE (provider, event_id) — same delivery never double-processes.
//   3. transactions UNIQUE (dodo_payment_id) — duplicate-credit defense.
//   4. DEPOSIT_IN_FLIGHT_MEMO bracket on the SDK call — refuses retry while a deposit may be mid-flight.
export async function POST(req: Request) {
  const rawBody = await req.text();
  const deliveryId = req.headers.get("webhook-id");
  console.info(
    `[dodo/webhook] ↓ delivery=${deliveryId ?? "(missing)"} bytes=${rawBody.length}`,
  );

  let event;
  try {
    event = verifyDodoWebhook(rawBody, req.headers);
  } catch (err) {
    if (err instanceof WebhookVerifyError) {
      console.warn("[dodo/webhook] signature verify FAILED", err.message);
      return apiError("invalid_signature");
    }
    throw err;
  }
  console.info(
    `[dodo/webhook] signature OK delivery=${deliveryId} type=${event.type}`,
  );

  if (!deliveryId) return apiError("bad_request");

  const claim = await claimEvent(deliveryId, rawBody);
  if (claim instanceof Response) return claim;

  try {
    await dispatchEvent(event);
    await markProcessed(claim.id);
    console.info(
      `[dodo/webhook] ✓ delivery=${deliveryId} type=${event.type} processed`,
    );
    return apiOk({ ok: true });
  } catch (err) {
    console.error(
      `[dodo/webhook] ✗ delivery=${deliveryId} type=${event.type} processing FAILED`,
      err,
    );
    await markErrored(claim.id, err);
    return apiError("server_error");
  }
}

async function dispatchEvent(event: UnwrapWebhookEvent): Promise<void> {
  switch (event.type) {
    case "payment.succeeded": {
      // Serialize crediting per payment so two deliveries (concurrent same-id, or
      // distinct delivery-ids for one payment) can't both fire a treasury deposit.
      // Backstops remain: transactions UNIQUE(dodo_payment_id) + existing-tx check.
      const lockKey = `dodo:credit:${event.data.payment_id}`;
      if (!(await tryAcquireLock(lockKey, DODO_CREDIT_LOCK_TTL_MS))) {
        console.info(
          `[dodo/webhook] payment ${event.data.payment_id} already being credited — skipping duplicate delivery`,
        );
        return;
      }
      try {
        await creditAgentForPayment(event);
      } finally {
        await releaseLock(lockKey);
      }
      return;
    }
    case "payment.failed":
      await recordPaymentFailed(event);
      return;
    case "refund.succeeded":
      await recordRefund(event);
      return;
    case "dispute.opened":
      await recordDisputeOpened(event);
      return;
    default:
      return;
  }
}

async function claimEvent(
  deliveryId: string,
  rawBody: string,
): Promise<WebhookLog | Response> {
  const [inserted] = await db
    .insert(webhookLog)
    .values({
      provider: "dodo",
      eventId: deliveryId,
      payload: JSON.parse(rawBody),
    })
    .onConflictDoNothing({
      target: [webhookLog.provider, webhookLog.eventId],
    })
    .returning();

  if (inserted) return inserted;

  const [existing] = await db
    .select()
    .from(webhookLog)
    .where(
      and(
        eq(webhookLog.provider, "dodo"),
        eq(webhookLog.eventId, deliveryId),
      ),
    )
    .limit(1);

  if (!existing) {
    return apiError("server_error");
  }

  if (existing.processedAt) return apiOk({ ok: true });

  await db
    .update(webhookLog)
    .set({ error: null })
    .where(eq(webhookLog.id, existing.id));
  return existing;
}

async function markProcessed(claimId: string) {
  await db
    .update(webhookLog)
    .set({ processedAt: new Date(), error: null })
    .where(eq(webhookLog.id, claimId));
}

async function markErrored(claimId: string, err: unknown) {
  await db
    .update(webhookLog)
    .set({ error: err instanceof Error ? err.message : String(err) })
    .where(eq(webhookLog.id, claimId));
}

async function creditAgentForPayment(event: PaymentSucceededWebhookEvent) {
  const metadata = PaymentMetadata.parse(event.data.metadata);
  const paymentId = event.data.payment_id;
  console.info(
    `[topup ${paymentId}] payment.succeeded agent=${metadata.agent_id}`,
  );

  // Defense-in-depth: amount/currency mismatch guards.
  if (event.data.currency !== "INR") {
    throw new Error(
      `currency_mismatch: expected=INR actual=${event.data.currency}`,
    );
  }

  const expectedPaise = BigInt(metadata.amount_inr_paise);
  const actualPaise = BigInt(event.data.total_amount);
  if (expectedPaise !== actualPaise) {
    throw new Error(
      `amount_mismatch: expected=${expectedPaise} actual=${actualPaise} ` +
        `(check Dodo product: Pay What You Want + no discount code)`,
    );
  }
  console.info(`[topup ${paymentId}] guards passed currency=INR`);

  const [existingTx] = await db
    .select({
      id: transactions.id,
      status: transactions.status,
      memo: transactions.memo,
      callbackSignature: transactions.callbackSignature,
    })
    .from(transactions)
    .where(eq(transactions.dodoPaymentId, paymentId))
    .limit(1);

  if (existingTx?.status === "confirmed") {
    console.info(
      `[topup ${paymentId}] tx ${existingTx.id} already confirmed — no-op`,
    );
    return;
  }

  if (existingTx?.status === "failed") {
    throw new Error(
      `pending tx ${existingTx.id} for payment_id=${paymentId} is marked ` +
        `failed — operator must decide whether to retry or write off.`,
    );
  }

  // Refuse retry while a prior deposit may still be mid-flight on-chain
  // (no TransferAlreadyLanded equivalent in Umbra; operator must reconcile).
  if (
    existingTx?.memo === DEPOSIT_IN_FLIGHT_MEMO &&
    !existingTx.callbackSignature
  ) {
    throw new Error(
      `pending tx ${existingTx.id} for payment_id=${paymentId} found with ` +
        `in-flight deposit memo on retry — manual reconciliation needed ` +
        `(check encrypted balance for the agent before clearing).`,
    );
  }

  const [agent] = await db
    .select({
      id: agents.id,
      etaAddress: agents.etaAddress,
      umbraStatus: agents.umbraStatus,
    })
    .from(agents)
    .where(eq(agents.id, metadata.agent_id))
    .limit(1);
  if (!agent) throw new Error(`agent ${metadata.agent_id} not found`);
  if (agent.umbraStatus !== "active") {
    throw new Error(
      `agent ${agent.id} umbraStatus=${agent.umbraStatus ?? "null"} — ` +
        `not registered on Umbra; cannot deposit`,
    );
  }
  console.info(
    `[topup ${paymentId}] agent loaded id=${agent.id} ` +
      `etaAddress=${shortAddr(agent.etaAddress)} umbraStatus=${agent.umbraStatus}`,
  );

  const inrPaise = expectedPaise;
  const rate = Number(metadata.rate_snapshot);
  const { usdgMicros } = calculateTopupBreakdown(inrPaise, rate);
  assertU64(usdgMicros);
  // Privacy: amounts dropped from logs; paymentId correlates for debugging.
  console.info(`[topup ${paymentId}] breakdown computed → calling deposit`);

  const pendingTxId =
    existingTx?.id ??
    (
      await db
        .insert(transactions)
        .values({
          agentId: agent.id,
          kind: "topup",
          direction: "in",
          amountUsdg: usdgMicros,
          amountInr: inrPaise,
          rateSnapshot: rate.toString(),
          counterparty: "TREASURY",
          dodoPaymentId: paymentId,
          status: "pending",
        })
        .returning({ id: transactions.id })
    )[0]!.id;
  console.info(
    `[topup ${paymentId}] pending tx ${existingTx ? "reused" : "inserted"} id=${pendingTxId}`,
  );

  await db
    .update(transactions)
    .set({ memo: DEPOSIT_IN_FLIGHT_MEMO })
    .where(eq(transactions.id, pendingTxId));
  console.info(
    `[topup ${paymentId}] in-flight memo set on tx ${pendingTxId} → calling Umbra deposit`,
  );

  const result = await depositTreasuryToEncryptedAccount({
    subject: "agent",
    subjectId: agent.id,
    amountMicros: usdgMicros,
  });

  // Success is gated on finalization status, not on the callback signature:
  // v5 can finalize a deposit without returning a callback signature, so gating
  // on the signature would falsely flag a landed deposit for reconciliation.
  if (result.callbackStatus !== "finalized") {
    throw new Error(
      `umbra deposit not finalized (status=${result.callbackStatus ?? "missing"}): ` +
        `queue=${result.queueSignature} — in-flight memo retained, ` +
        `manual reconciliation needed`,
    );
  }

  // Prefer the callback signature (proves encrypted-state finalised); fall back
  // to the queue signature when v5 finalizes without one.
  const solanaSig = String(result.callbackSignature ?? result.queueSignature);
  await db
    .update(transactions)
    .set({
      status: "confirmed",
      solanaSig,
      queueSignature: String(result.queueSignature),
      callbackSignature: result.callbackSignature
        ? String(result.callbackSignature)
        : null,
      callbackStatus: result.callbackStatus ?? null,
      memo: null,
      confirmedAt: new Date(),
    })
    .where(eq(transactions.id, pendingTxId));
  console.info(
    `[topup ${paymentId}] ✓ tx ${pendingTxId} confirmed — landed in encrypted ` +
      `account ${shortAddr(agent.etaAddress)} callbackSig=${result.callbackSignature ?? "(none)"}`,
  );
}

async function recordPaymentFailed(
  event: PaymentFailedWebhookEvent,
): Promise<void> {
  console.info(
    `[dodo/webhook] payment.failed payment_id=${event.data.payment_id} ` +
      `currency=${event.data.currency}`,
  );
}

// refund.succeeded — no auto-action; operator decides.
async function recordRefund(
  event: RefundSucceededWebhookEvent,
): Promise<void> {
  const refund = event.data;
  console.error(
    `[dodo/webhook] REFUND: payment_id=${refund.payment_id} ` +
      `amount=${refund.amount ?? "full"} currency=${refund.currency ?? "n/a"} ` +
      `reason=${refund.reason ?? "n/a"} — no automated action, operator must decide`,
  );
  if (!refund.payment_id) return;
  const memo = `dodoRefunded:${refund.refund_id ?? "unknown"}:${refund.amount ?? "full"}`;
  const updated = await db
    .update(transactions)
    .set({ memo })
    .where(eq(transactions.dodoPaymentId, refund.payment_id))
    .returning({ id: transactions.id });
  if (updated.length === 0) {
    console.warn(
      `[dodo/webhook] REFUND: no transactions row found for payment_id=${refund.payment_id}`,
    );
  }
}

// dispute.opened — no auto-action; operator decides.
async function recordDisputeOpened(
  event: DisputeOpenedWebhookEvent,
): Promise<void> {
  const dispute = event.data;
  console.error(
    `[dodo/webhook] DISPUTE OPENED: payment_id=${dispute.payment_id} ` +
      `dispute_id=${dispute.dispute_id} amount=${dispute.amount} ` +
      `currency=${dispute.currency} stage=${dispute.dispute_stage} ` +
      `— operator action may be required`,
  );
  if (!dispute.payment_id) return;
  const memo = `dodoDisputed:${dispute.dispute_id}:${dispute.dispute_stage}`;
  const updated = await db
    .update(transactions)
    .set({ memo })
    .where(eq(transactions.dodoPaymentId, dispute.payment_id))
    .returning({ id: transactions.id });
  if (updated.length === 0) {
    console.warn(
      `[dodo/webhook] DISPUTE: no transactions row found for payment_id=${dispute.payment_id}`,
    );
  }
}

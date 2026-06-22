import { createHash, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import { PublicKey } from "@obscura-app/solana";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  db,
  transactions,
  agents,
  merchants,
  webhookLog,
} from "@/lib/db";
import { env } from "@/lib/env";
import { eventBroker, merchantPaymentTopic } from "@/lib/event-broker";
import { checkLimit } from "@/lib/ratelimit";
import { getConnection } from "@/lib/solana";
import { selfDepositAtaIntoEta } from "@/lib/umbra";
import { splitDeposit } from "@/lib/deposit-fee";
import { classifyCallback } from "@/lib/settlement";
import { shortAddr } from "@/lib/log-redact";
import { clientIp } from "@/lib/client-ip";

// Pin to nodejs — the in-process eventBroker singleton is process-pinned, so
// flipping to edge would silently break realtime SSE updates.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CONFIRM_WINDOW_MINUTES = 60; // don't auto-confirm orphan pending rows older than this

// Ignore dust deposits — each one triggers a full MPC sweep. Tunable ($0.01).
const MIN_DEPOSIT_MICROS = 10_000n;

// Pre-filter malformed signatures before any RPC/DB write — leaked-token defense.
const SOLANA_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{87,88}$/;

const TokenTransferSchema = z.object({
  mint: z.string(),
  tokenAmount: z.number().optional(),
  rawTokenAmount: z
    .object({
      tokenAmount: z.string(),
      decimals: z.number(),
    })
    .optional(),
  fromUserAccount: z.string().nullable().optional(),
  toUserAccount: z.string().nullable().optional(),
});

const EventSchema = z.object({
  signature: z.string(),
  timestamp: z.number().optional(),
  tokenTransfers: z.array(TokenTransferSchema).optional().default([]),
});

const MAX_EVENTS_PER_BATCH = 100;

const BodySchema = z
  .array(EventSchema)
  .max(MAX_EVENTS_PER_BATCH);

// Decline idempotency on no-match within this window so Helius retries us
// rather than wedging on a sign-route INSERT race.
const PENDING_RACE_WINDOW_SECONDS = 120;

export async function POST(req: Request) {
  if (!verifyAuth(req)) {
    return new Response(null, { status: 401 });
  }

  const sourceIp = clientIp(
    req.headers.get("x-forwarded-for"),
    req.headers.get("x-real-ip"),
  );
  const ok = await checkLimit("helius-webhook", sourceIp, 600, "1 m");
  if (!ok) {
    console.warn(`[helius-webhook] rate-limited source=${sourceIp}`);
    return new Response(null, { status: 429 });
  }

  let events: z.infer<typeof BodySchema>;
  try {
    events = BodySchema.parse(await req.json());
  } catch {
    console.error("[helius-webhook] malformed body");
    return new Response(null, { status: 400 });
  }

  let processed = 0;
  let skipped = 0;
  let retryNeeded = false;

  for (const event of events) {
    try {
      const outcome = await handleEvent(event);
      if (outcome === "processed") processed += 1;
      else if (outcome === "retry") retryNeeded = true;
      else skipped += 1;
    } catch (err) {
      console.error(
        `[helius-webhook] event ${event.signature} failed:`,
        err,
      );
      skipped += 1;
    }
  }

  if (retryNeeded && processed === 0) {
    return new Response(
      JSON.stringify({ status: "retry", reason: "pending_match_race_window" }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }

  return Response.json({ processed, skipped });
}

function verifyAuth(req: Request): boolean {
  const expected = env.HELIUS_WEBHOOK_AUTH_TOKEN;
  if (!expected) {
    console.warn(
      "[helius-webhook] HELIUS_WEBHOOK_AUTH_TOKEN not set; rejecting all inbound",
    );
    return false;
  }
  const received = req.headers.get("authorization");
  if (!received) return false;

  const expDigest = createHash("sha256").update(expected).digest();
  const recvDigest = createHash("sha256").update(received).digest();
  return timingSafeEqual(expDigest, recvDigest);
}

type HandleOutcome = "processed" | "skipped" | "retry";

async function handleEvent(
  event: z.infer<typeof EventSchema>,
): Promise<HandleOutcome> {
  const transfers = event.tokenTransfers ?? [];
  const stablecoinTransfers = transfers.filter(
    (t) => t.mint === env.STABLECOIN_MINT,
  );
  if (stablecoinTransfers.length === 0) return "skipped";

  if (!SOLANA_SIG_RE.test(event.signature)) {
    console.warn(
      `[helius-webhook] rejecting event with malformed signature: ${event.signature.slice(0, 20)}…`,
    );
    return "skipped";
  }

  // On-chain re-verify: even with a leaked auth token, an attacker cannot forge a Solana signature.
  const onchainOk = await verifySignatureOnChain(event.signature);
  if (!onchainOk) {
    console.warn(
      `[helius-webhook] signature not confirmed on-chain: ${event.signature.slice(0, 12)}…`,
    );
    return "skipped";
  }

  // Claim the event first: this partial insert is the atomic guard against a
  // concurrent re-delivery double-processing. processedAt stays null until we
  // finish; no row back → another delivery owns it → skip.
  const [claim] = await db
    .insert(webhookLog)
    .values({ provider: "helius", eventId: event.signature, payload: event })
    .onConflictDoNothing({
      target: [webhookLog.provider, webhookLog.eventId],
    })
    .returning({ id: webhookLog.id });
  if (!claim) return "skipped";

  try {
    let matched = 0;
    for (const transfer of stablecoinTransfers) {
      // A transfer is either an outbound spend settlement (from=agent → merchant,
      // matches a pending spend) or an inbound direct deposit (→ agent address).
      if (await confirmPendingTx(event.signature, transfer)) matched += 1;
      else if (await handleDeposit(event.signature, transfer)) matched += 1;
    }

    // Inside the race window with no match → release the claim and decline
    // idempotency so Helius retries (closes the race where on-chain confirmation
    // lands before the sign-route INSERT commits).
    const eventAgeSeconds = event.timestamp
      ? Math.max(0, Math.floor(Date.now() / 1000) - event.timestamp)
      : Number.MAX_SAFE_INTEGER;
    if (matched === 0 && eventAgeSeconds < PENDING_RACE_WINDOW_SECONDS) {
      await db.delete(webhookLog).where(eq(webhookLog.id, claim.id));
      console.warn(
        `[helius-webhook] no pending match yet for sig=${event.signature.slice(0, 12)}…; ` +
          `eventAge=${eventAgeSeconds}s < ${PENDING_RACE_WINDOW_SECONDS}s — declining idempotency to allow retry`,
      );
      return "retry";
    }

    await db
      .update(webhookLog)
      .set({ processedAt: new Date() })
      .where(eq(webhookLog.id, claim.id));
    return matched > 0 ? "processed" : "skipped";
  } catch (err) {
    // Free the claim so Helius's retry can reprocess — the downstream money ops
    // (deposit-sig unique, status='pending' guard) are independently idempotent.
    await db
      .delete(webhookLog)
      .where(eq(webhookLog.id, claim.id))
      .catch(() => {});
    throw err;
  }
}

async function verifySignatureOnChain(signature: string): Promise<boolean> {
  try {
    const connection = getConnection();
    const { value } = await connection.getSignatureStatuses([signature], {
      searchTransactionHistory: true,
    });
    const status = value[0];
    if (!status) return false;
    if (status.err) return false;
    return (
      status.confirmationStatus === "confirmed" ||
      status.confirmationStatus === "finalized"
    );
  } catch (err) {
    console.error(
      `[helius-webhook] getSignatureStatuses failed for ${signature.slice(0, 12)}…:`,
      err,
    );
    return false;
  }
}

// Confirm a claimed deposit via on-chain balance deltas (the webhook payload is
// an untrusted hint): recipient owner must have gained >= claimedAmount of the mint.
async function verifyDepositOnChain(
  signature: string,
  toOwner: string,
  claimedAmount: bigint,
): Promise<boolean> {
  try {
    const tx = await getConnection().getTransaction(signature, {
      maxSupportedTransactionVersion: 0,
      // 'confirmed' (NOT finalized): Helius enhanced webhooks fire at the
      // confirmed level, and getTransaction(finalized) returns null until ~32
      // more blocks land — which would silently drop real deposits. Crediting
      // here is safe anyway because the ATA→ETA MPC sweep is the true money gate:
      // a forked-away deposit simply isn't in the ATA, so the sweep fails and
      // nothing is credited to the spendable balance.
      commitment: "confirmed",
    });
    if (!tx || tx.meta?.err) return false;
    const mint = env.STABLECOIN_MINT;
    const pre = tx.meta?.preTokenBalances ?? [];
    const post = tx.meta?.postTokenBalances ?? [];
    // `owner` is optional on TokenBalance and some RPCs omit it. Derive the
    // recipient's ATA ourselves (trustlessly) and match by owner OR that ATA so
    // a missing `owner` can't make a real deposit silently undercount to 0.
    let expectedAta: string | null = null;
    try {
      expectedAta = getAssociatedTokenAddressSync(
        new PublicKey(mint),
        new PublicKey(toOwner),
        true,
      ).toBase58();
    } catch {
      expectedAta = null;
    }
    const keys = tx.transaction.message.getAccountKeys({
      accountKeysFromLookups: tx.meta?.loadedAddresses,
    });
    let delta = 0n;
    for (const p of post) {
      if (p.mint !== mint) continue;
      const acct = keys.get(p.accountIndex)?.toBase58() ?? null;
      const isOurs =
        p.owner === toOwner || (expectedAta !== null && acct === expectedAta);
      if (!isOurs) continue;
      const postAmt = BigInt(p.uiTokenAmount.amount);
      const preEntry = pre.find((x) => x.accountIndex === p.accountIndex);
      const preAmt = preEntry ? BigInt(preEntry.uiTokenAmount.amount) : 0n;
      delta += postAmt - preAmt;
    }
    return delta >= claimedAmount;
  } catch (err) {
    console.error(
      `[helius-webhook] deposit on-chain verify failed for ${signature.slice(0, 12)}…:`,
      err,
    );
    return false;
  }
}

async function confirmPendingTx(
  signature: string,
  transfer: z.infer<typeof TokenTransferSchema>,
): Promise<boolean> {
  if (!transfer.toUserAccount || !transfer.fromUserAccount) return false;

  const amount = extractAtomicAmount(transfer);
  if (amount === null) return false;

  const windowStart = new Date(
    Date.now() - CONFIRM_WINDOW_MINUTES * 60 * 1000,
  );
  const matches = await db
    .select({ id: transactions.id })
    .from(transactions)
    .innerJoin(agents, eq(agents.id, transactions.agentId))
    .where(
      and(
        eq(transactions.counterparty, transfer.toUserAccount),
        eq(transactions.amountUsdg, amount),
        eq(transactions.status, "pending"),
        eq(transactions.kind, "spend"),
        eq(agents.etaAddress, transfer.fromUserAccount),
        gte(transactions.createdAt, windowStart),
      ),
    )
    .orderBy(desc(transactions.createdAt))
    .limit(1);

  const match = matches[0];
  if (!match) {
    console.warn(
      `[helius-webhook] no pending tx matched sig=${signature.slice(0, 12)}… ` +
        `to=${shortAddr(transfer.toUserAccount)} from=${shortAddr(transfer.fromUserAccount)}`,
    );
    return false;
  }

  const [updated] = await db
    .update(transactions)
    .set({
      status: "confirmed",
      solanaSig: signature,
      confirmedAt: new Date(),
    })
    // status='pending' guard: never resurrect a row a concurrent reconcile already
    // failed+cap-reverted (that would credit the merchant while the cap is gone).
    .where(and(eq(transactions.id, match.id), eq(transactions.status, "pending")))
    .returning();
  if (!updated) return false;

  const [merchantRow] = await db
    .select({ etaAddress: merchants.etaAddress })
    .from(merchants)
    .where(eq(merchants.etaAddress, updated.counterparty))
    .limit(1);
  const topicKey = merchantRow?.etaAddress ?? updated.counterparty;

  eventBroker.publish(merchantPaymentTopic(topicKey), {
    kind: "payment",
    transactionId: updated.id,
    amountUsdg: updated.amountUsdg.toString(),
    counterparty: updated.counterparty,
    merchantHost: updated.merchantHost,
    solanaSig: signature,
    createdAt: updated.createdAt.toISOString(),
    confirmedAt: (updated.confirmedAt ?? new Date()).toISOString(),
  });
  return true;
}

/**
 * Direct on-chain deposit: a dev sends USDC straight to an agent's deposit
 * address (the agent ETA keypair's ATA). Sweep it ATA→ETA via the agent's own
 * key. Idempotent by the deposit signature (unique index). Returns true if this
 * transfer was a deposit we recorded (regardless of MPC settlement outcome).
 */
async function handleDeposit(
  signature: string,
  transfer: z.infer<typeof TokenTransferSchema>,
): Promise<boolean> {
  const to = transfer.toUserAccount;
  const from = transfer.fromUserAccount;
  if (!to || !from) return false;

  // Treasury-originated transfers (no longer produced post-Dodo) are never
  // direct deposits — skip defensively.
  if (from === env.TREASURY_PUBLIC_KEY) return false;

  // Direct deposit = inbound transfer to a known, active agent's address.
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.etaAddress, to), eq(agents.umbraStatus, "active")))
    .limit(1);
  if (!agent) return false;

  const gross = extractAtomicAmount(transfer);
  if (gross === null || gross <= 0n) return false;
  if (gross < MIN_DEPOSIT_MICROS) {
    console.info(
      `[helius-webhook] deposit below minimum ignored: ${gross} < ${MIN_DEPOSIT_MICROS}`,
    );
    return false;
  }

  // Payload is untrusted — confirm the credit actually landed on-chain.
  if (!(await verifyDepositOnChain(signature, to, gross))) {
    console.warn(
      `[helius-webhook] deposit NOT verified on-chain, ignored: sig=${signature.slice(0, 12)}… ` +
        `to=${shortAddr(to)}`,
    );
    return false;
  }

  const { netMicros, feeMicros } = splitDeposit(gross);

  // Idempotency: one credit per on-chain deposit signature (unique index). A
  // re-delivery hits onConflictDoNothing and returns no row → already handled.
  // KNOWN LIMITATION: the dedup key is the signature alone, so a SINGLE tx
  // carrying multiple stablecoin transfers into (distinct) agent addresses
  // credits only the first — batched multi-recipient deposits under-credit. A
  // normal direct deposit is one transfer per tx, so this is deferred; the fix
  // is a (signature, agent) key + per-recipient summing.
  const [pending] = await db
    .insert(transactions)
    .values({
      agentId: agent.id,
      kind: "deposit",
      direction: "in",
      amountUsdg: netMicros,
      counterparty: from,
      depositTxSignature: signature,
      status: "pending",
    })
    .onConflictDoNothing({ target: transactions.depositTxSignature })
    .returning({ id: transactions.id });
  if (!pending) return false;

  // Sweep the net into the agent's ETA (Arcium MPC; only 'finalized' confirms).
  // With DEPOSIT_FEE_BPS=0, net===gross. When a fee is enabled, feeMicros stays
  // in the agent ATA and must be swept to the fee wallet by the deposit-sweep
  // reconcile (P1.8 / #108) before turning the fee on.
  try {
    const settlement = await selfDepositAtaIntoEta({
      subject: "agent",
      subjectId: agent.id,
      amountMicros: netMicros,
    });
    const status = classifyCallback(settlement.callbackStatus);
    // A deposit's funds are already on-chain in the agent ATA, so a non-confirmed
    // sweep is NEVER terminal — it's recoverable by re-running the sweep. Map a
    // 'failed' (pruned) sweep to 'uncertain' so it's surfaced (monitor) + admin-
    // resolvable, not silently dropped (reconcile only re-scans 'pending'). A
    // 'pending' (timed-out) sweep stays pending for reconcile to re-check.
    const depositStatus = status === "failed" ? "uncertain" : status;
    await db
      .update(transactions)
      .set({
        queueSignature: settlement.queueSignature,
        callbackSignature: settlement.callbackSignature ?? null,
        callbackStatus: settlement.callbackStatus ?? null,
        // No solanaSig: it carries a UNIQUE index and an MPC callback sig could
        // collide and throw mid-deposit. deposit_tx_signature is the dedup key.
        status: depositStatus,
        confirmedAt: depositStatus === "confirmed" ? new Date() : null,
      })
      .where(eq(transactions.id, pending.id));
    console.info(
      `[helius-webhook] deposit agent=${agent.id} sig=${signature.slice(0, 12)}… ` +
        `fee=${feeMicros} status=${depositStatus}`,
    );
  } catch (err) {
    // Sweep threw → funds are still in the agent ATA (recoverable via re-sweep:
    // admin resolve / deposit-sweep reconcile #108). 'uncertain', not 'failed',
    // so it's surfaced and not treated as a terminal drop of real money.
    await db
      .update(transactions)
      .set({
        status: "uncertain",
        memo: err instanceof Error ? err.message.slice(0, 500) : String(err),
      })
      .where(eq(transactions.id, pending.id));
    console.error(
      `[helius-webhook] deposit sweep failed agent=${agent.id} sig=${signature.slice(0, 12)}… ` +
        "(funds remain in agent ATA; recoverable by re-sweep):",
      err,
    );
  }
  return true;
}

function extractAtomicAmount(
  transfer: z.infer<typeof TokenTransferSchema>,
): bigint | null {
  if (transfer.rawTokenAmount) {
    try {
      return BigInt(transfer.rawTokenAmount.tokenAmount);
    } catch {
      return null;
    }
  }
  if (typeof transfer.tokenAmount === "number") {
    // Math.round (not floor) — IEEE-754 scaling can land at .999… and silently miss the match.
    const scale = 10 ** env.STABLECOIN_DECIMALS;
    return BigInt(Math.round(transfer.tokenAmount * scale));
  }
  return null;
}

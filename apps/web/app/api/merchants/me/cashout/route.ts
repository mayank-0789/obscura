import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, payouts } from "@/lib/db";
import { apiError, apiOk } from "@/lib/api";
import { merchantAuthGuard } from "@/lib/merchant-auth";
import {
  getEncryptedBalance,
  withdrawEtaIntoAta,
  ensureDestinationAta,
  fundSubjectAddressIfNeeded,
  deriveMerchantEtaAddress,
} from "@/lib/umbra";
import {
  splitWithdrawal,
  EXIT_FEE_BPS,
  maxWithdrawableMicros,
  UMBRA_PROTOCOL_FEE_BPS_16384,
  MIN_WITHDRAWAL_MICROS,
} from "@/lib/withdrawal-fee";
import { classifyCallback } from "@/lib/settlement";
import { tryAcquireLock, releaseLock, hasRedis } from "@/lib/ratelimit";

// MPC withdrawal can take ~30s; keep this on nodejs (no edge deadline games).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CashoutBody = z.object({
  // Whole USDC dollars to withdraw from the merchant's ETA to the payout wallet.
  amountUsdc: z.number().int().positive().max(1_000_000),
  // Client-generated; reused across retries of one cash-out.
  idempotencyKey: z.string().min(1).max(200),
});

// Longer than the worst-case MPC settlement so the lock can't expire mid-withdraw
// and re-open the double-withdraw window.
const LOCK_TTL_MS = 15 * 60 * 1000;

export async function POST(req: Request) {
  const ctx = await merchantAuthGuard(req);
  if (ctx instanceof Response) return ctx;
  const { merchant } = ctx;

  // Fail closed without Redis: the per-merchant lock becomes a no-op, and
  // money-out must never run without that serialization.
  if (!hasRedis()) {
    console.error("[cashout] refusing — Redis unavailable, per-merchant lock would be a no-op");
    return apiError("server_error", "cash-out temporarily unavailable");
  }

  // Fee collection isn't wired yet: a non-zero exit fee would be recorded as
  // collected but actually stay in the merchant's ETA. Fail closed until a
  // fee-sweep job lands.
  if (EXIT_FEE_BPS !== 0n) {
    console.error("[cashout] refusing — EXIT_FEE_BPS > 0 but no fee-collection sweep is wired");
    return apiError("server_error", "cash-out temporarily unavailable");
  }

  let body: z.infer<typeof CashoutBody>;
  try {
    body = CashoutBody.parse(await req.json());
  } catch {
    return apiError("bad_request");
  }

  if (!merchant.payoutWallet) {
    return apiError(
      "bad_request",
      "no payout wallet on file; set one before cashing out",
    );
  }

  const grossMicros = BigInt(body.amountUsdc) * 1_000_000n;

  // Enforce a minimum so the slow per-cashout claim is a rare event and the
  // withdrawal always dwarfs its gas + Umbra protocol fee.
  if (grossMicros < MIN_WITHDRAWAL_MICROS) {
    return apiError(
      "bad_request",
      `minimum cash-out is ${MIN_WITHDRAWAL_MICROS / 1_000_000n} USDC`,
    );
  }

  // Per-merchant lock: never let two cash-outs for one merchant run concurrently.
  const lockKey = `cashout:merchant:${merchant.id}`;
  const lockToken = await tryAcquireLock(lockKey, LOCK_TTL_MS);
  if (!lockToken) {
    return apiError("conflict", "a cash-out is already in progress");
  }
  try {
    // One open payout per merchant — refuse if any is pending/uncertain.
    // Blocks a new-key retry of an unresolved withdraw (the unique index only
    // dedupes the same key), so it can't be re-issued and double-withdraw.
    const open = await db
      .select({ id: payouts.id })
      .from(payouts)
      .where(
        and(
          eq(payouts.merchantId, merchant.id),
          inArray(payouts.status, ["pending", "uncertain"]),
        ),
      )
      .limit(1);
    if (open.length > 0) {
      return apiError(
        "conflict",
        "a previous cash-out is still settling or under review; resolve it before starting another",
      );
    }

    // Gate against the on-chain ETA balance — the true settled number. Never
    // over-withdraw. Don't echo the balance back (confidential product).
    // T1-5: reserve headroom for Umbra's own protocol fee (the MPC requires
    // balance >= amount + fee), else a full-balance cash-out fails and strands
    // the fee-sized tail forever.
    const balance = (await getEncryptedBalance("merchant", merchant.id)) ?? 0n;
    const maxWithdrawable = maxWithdrawableMicros(
      balance,
      UMBRA_PROTOCOL_FEE_BPS_16384,
    );
    if (grossMicros > maxWithdrawable) {
      return apiError(
        "insufficient_funds",
        "requested amount exceeds your available balance (after network fee headroom)",
      );
    }

    const { netMicros, feeMicros } = splitWithdrawal(grossMicros);

    // Two unique indexes are the real double-withdraw guard (the SELECT is just
    // a fast path):
    //   - (merchant, idempotency_key) WHERE status<>'failed' → same-key dedupe
    //   - (merchant) WHERE status IN (pending,uncertain) → one open payout
    // A different-key race past the SELECT still trips the second → 23505. Failed
    // rows drop out of both, so retries work.
    let payoutId: string;
    try {
      const inserted = await db
        .insert(payouts)
        .values({
          merchantId: merchant.id,
          destinationWallet: merchant.payoutWallet,
          grossUsdg: grossMicros,
          netUsdg: netMicros,
          feeUsdg: feeMicros,
          idempotencyKey: body.idempotencyKey,
          status: "pending",
        })
        .returning({ id: payouts.id });
      const id = inserted[0]?.id;
      if (!id) throw new Error("payouts insert returned no rows");
      payoutId = id;
    } catch (err) {
      if (isUniqueViolation(err)) {
        return apiError(
          "conflict",
          "a cash-out for this request is already in progress, under review, or completed",
        );
      }
      throw err;
    }

    // Pre-withdraw prep (dest-ATA + gas float). A failure here means NO debit
    // happened → mark 'failed' (retryable) not 'uncertain' (would block merchant).
    try {
      await ensureDestinationAta(merchant.payoutWallet);
      await fundSubjectAddressIfNeeded(deriveMerchantEtaAddress(merchant.id));
    } catch (err) {
      await markPayout(payoutId, "failed", err);
      console.error(
        `[cashout] merchant=${merchant.id} payout=${payoutId} pre-withdraw prep failed (no debit):`,
        err,
      );
      return apiError("server_error", "cash-out could not be started; safe to retry");
    }

    // The withdraw itself. From here a thrown error is uncertain (ETA may already
    // be debited) → 'uncertain' (manual review, never a blind retry).
    try {
      const settlement = await withdrawEtaIntoAta({
        subject: "merchant",
        subjectId: merchant.id,
        destinationOwner: merchant.payoutWallet,
        amountMicros: netMicros,
      });
      const status = classifyCallback(settlement.callbackStatus);
      await db
        .update(payouts)
        .set({
          queueSignature: settlement.queueSignature,
          callbackSignature: settlement.callbackSignature ?? null,
          callbackStatus: settlement.callbackStatus ?? null,
          status,
          // Only stamp on confirm; never null it back out.
          ...(status === "confirmed" ? { confirmedAt: new Date() } : {}),
        })
        .where(eq(payouts.id, payoutId));

      if (status === "confirmed") {
        return apiOk({
          payoutId,
          status,
          netUsdg: netMicros.toString(),
          feeUsdg: feeMicros.toString(),
          queueSignature: settlement.queueSignature,
        });
      }
      if (status === "failed") {
        // pruned: MPC dropped before the callback, so the ETA debit did NOT
        // land — safe to retry.
        return apiError(
          "signing_failed",
          "cash-out did not go through; your balance was not debited — safe to retry",
        );
      }
      // pending/unknown: the debit may still land. Leave pending; reconcile resolves.
      return apiError(
        "signing_failed",
        "cash-out is in flight; check payout status before retrying",
      );
    } catch (err) {
      await markPayout(payoutId, "uncertain", err);
      console.error(
        `[cashout] merchant=${merchant.id} payout=${payoutId} withdraw failed (uncertain):`,
        err,
      );
      return apiError("server_error", "cash-out could not be confirmed; under review");
    }
  } finally {
    await releaseLock(lockKey, lockToken);
  }
}

async function markPayout(
  payoutId: string,
  status: "failed" | "uncertain",
  err: unknown,
): Promise<void> {
  await db
    .update(payouts)
    .set({
      status,
      memo: err instanceof Error ? err.message.slice(0, 500) : String(err),
    })
    .where(eq(payouts.id, payoutId));
}

/** Postgres unique-violation (SQLSTATE 23505) — a duplicate-key/open-payout race. */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}

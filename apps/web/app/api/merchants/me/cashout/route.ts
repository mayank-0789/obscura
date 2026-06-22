import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, payouts } from "@/lib/db";
import { apiError, apiOk } from "@/lib/api";
import { merchantAuthGuard } from "@/lib/merchant-auth";
import {
  getEncryptedBalance,
  withdrawEtaIntoAta,
  fundSubjectAddressIfNeeded,
  deriveMerchantEtaAddress,
} from "@/lib/umbra";
import { splitWithdrawal } from "@/lib/withdrawal-fee";
import { classifyCallback } from "@/lib/settlement";
import { tryAcquireLock, releaseLock } from "@/lib/ratelimit";

// MPC withdrawal can take ~30s; keep this on nodejs (no edge deadline games).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CashoutBody = z.object({
  // Whole USDC dollars to withdraw from the merchant's ETA to the payout wallet.
  amountUsdc: z.number().int().positive().max(1_000_000),
  // Durable, client-generated; reused across retries of one logical cash-out.
  idempotencyKey: z.string().min(1).max(200),
});

const LOCK_TTL_MS = 5 * 60 * 1000;

export async function POST(req: Request) {
  const ctx = await merchantAuthGuard(req);
  if (ctx instanceof Response) return ctx;
  const { merchant } = ctx;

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

  // Per-merchant lock: never let two cash-outs for one merchant run concurrently.
  const lockKey = `cashout:merchant:${merchant.id}`;
  if (!(await tryAcquireLock(lockKey, LOCK_TTL_MS))) {
    return apiError("conflict", "a cash-out is already in progress");
  }
  try {
    // Balance gate against the on-chain ETA balance — the true settled, claimed-in
    // number (earnings rows are looser; see merchant-queries). Never over-withdraw.
    const balance = (await getEncryptedBalance("merchant", merchant.id)) ?? 0n;
    if (grossMicros > balance) {
      return apiError(
        "insufficient_funds",
        `cash-out ${grossMicros} exceeds available ETA balance ${balance}`,
      );
    }

    const { netMicros, feeMicros } = splitWithdrawal(grossMicros);

    // Durable idempotency backstop: one live payout per (merchant, key). A failed
    // row drops out of the partial index so a real retry can re-insert.
    const [row] = await db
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
      .onConflictDoNothing({
        target: [payouts.merchantId, payouts.idempotencyKey],
        where: sql`${payouts.idempotencyKey} is not null and ${payouts.status} <> 'failed'`,
      })
      .returning({ id: payouts.id });
    if (!row) {
      return apiError(
        "conflict",
        "duplicate cash-out: this idempotency key was already processed",
      );
    }
    const payoutId = row.id;

    try {
      // The merchant ETA keypair pays the withdrawal gas — keep its float topped.
      await fundSubjectAddressIfNeeded(deriveMerchantEtaAddress(merchant.id));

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
          confirmedAt: status === "confirmed" ? new Date() : null,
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
        // pruned → the debit did NOT land; the row is now 'failed' (retryable).
        return apiError(
          "signing_failed",
          "cash-out did not go through; your balance was not debited — safe to retry",
        );
      }
      // pending/unknown: the debit may still land. Leave pending; reconcile/admin resolves.
      return apiError(
        "signing_failed",
        "cash-out is in flight; check payout status before retrying",
      );
    } catch (err) {
      // We can't prove whether the ETA was debited → uncertain (manual review),
      // never a blind auto-retry that could double-withdraw.
      await db
        .update(payouts)
        .set({
          status: "uncertain",
          memo: err instanceof Error ? err.message.slice(0, 500) : String(err),
        })
        .where(eq(payouts.id, payoutId));
      console.error(
        `[cashout] merchant=${merchant.id} payout=${payoutId} withdraw failed:`,
        err,
      );
      return apiError("server_error", "cash-out could not be confirmed; under review");
    }
  } finally {
    await releaseLock(lockKey);
  }
}

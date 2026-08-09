import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, payouts } from "@/lib/db";
import { apiError, apiOk } from "@/lib/api";
import { merchantAuthGuard } from "@/lib/merchant-auth";
import {
  getEncryptedBalance,
  withdrawEtaIntoOwnAtaViaNote,
  sweepOwnAtaToPayout,
  ensureDestinationAta,
  fundSubjectAddressIfNeeded,
  deriveMerchantEtaAddress,
} from "@/lib/umbra";
import {
  splitWithdrawal,
  EXIT_FEE_BPS,
  maxWithdrawableMicros,
  UMBRA_PROTOCOL_FEE_BPS_16384,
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

  // No minimum cash-out (beta — reduce friction, prioritise traction). Merchants
  // can withdraw any amount they hold.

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
    // T1-5: reserve headroom for Umbra's protocol fee (MPC needs balance >= amount +
    // fee), else a full-balance cash-out fails and strands the fee-sized tail.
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

    // STEP A: Umbra withdraw ETA → the merchant's OWN ATA. The row stays 'pending'
    // through step A — 'confirmed' means step B (delivery to the payout wallet)
    // landed. A thrown error is 'uncertain' (ETA may already be debited).
    try {
      const settlement = await withdrawEtaIntoOwnAtaViaNote({
        subject: "merchant",
        subjectId: merchant.id,
        amountMicros: netMicros,
      });
      const status = classifyCallback(settlement.callbackStatus);
      await db
        .update(payouts)
        .set({
          queueSignature: settlement.queueSignature,
          callbackSignature: settlement.callbackSignature ?? null,
          callbackStatus: settlement.callbackStatus ?? null,
          // pruned ⇒ ETA NOT debited ⇒ 'failed' (retryable); else stay 'pending'.
          status: status === "failed" ? "failed" : "pending",
        })
        .where(eq(payouts.id, payoutId));

      if (status === "failed") {
        return apiError(
          "signing_failed",
          "cash-out did not go through; your balance was not debited — safe to retry",
        );
      }
      if (status !== "confirmed") {
        // timed-out: the ETA debit may still land later (devnet showed ~5min lag).
        // Leave pending; reconcile does step B once the own-ATA shows the funds.
        return apiError(
          "signing_failed",
          "cash-out is in flight; check payout status before retrying",
        );
      }
    } catch (err) {
      await markPayout(payoutId, "uncertain", err);
      console.error(
        `[cashout] merchant=${merchant.id} payout=${payoutId} step-A withdraw failed (uncertain):`,
        err,
      );
      return apiError("server_error", "cash-out could not be confirmed; under review");
    }

    // STEP B: sweep the merchant's own ATA → the payout wallet. Step A debited the
    // ETA, so funds are SAFE in the own-ATA from here — a step-B failure leaves the
    // payout 'pending' (NOT failed/uncertain) and reconcile retries the sweep.
    try {
      const swept = await sweepOwnAtaToPayout({
        subject: "merchant",
        subjectId: merchant.id,
        payoutOwner: merchant.payoutWallet,
      });
      if (!swept) {
        // own-ATA empty after a "finalized" withdraw. The Umbra MPC can finalize as a
        // ClaimFailure (no debit) yet still report callbackStatus="finalized", so step A
        // looked confirmed but moved nothing. Verify the ETA: if it's untouched, the
        // withdraw was a no-op → mark FAILED (retryable, and it drops out of `committed`
        // so it can't strand a 'pending' row that locks the merchant's available balance).
        // Only if the ETA WAS actually debited do we leave it pending for reconcile.
        const postBalance = (await getEncryptedBalance("merchant", merchant.id)) ?? 0n;
        if (postBalance >= balance) {
          await markPayout(
            payoutId,
            "failed",
            new Error("umbra withdraw finalized as no-op (ClaimFailure); ETA not debited"),
          );
          return apiError(
            "signing_failed",
            "cash-out did not go through; your balance was not debited — safe to retry",
          );
        }
        // ETA was debited but own-ATA is empty: funds genuinely in flight — leave pending.
        return apiError(
          "signing_failed",
          "cash-out is in flight; check payout status before retrying",
        );
      }
      // Step B sweeps the FULL own-ATA balance, which can exceed this payout's gross
      // when step A also burned a residual self-burnable note from an earlier
      // interrupted cash-out. Record what actually moved, and never derive a
      // negative fee: `gross` is also what `getMerchantWithdrawable` counts as
      // committed, so under-recording it would overstate the available balance.
      const delivered = swept.amountMicros;
      const overshoot = delivered > grossMicros;
      const recordedGross = overshoot ? delivered : grossMicros;
      const recordedFee = overshoot ? 0n : grossMicros - delivered;
      if (overshoot) {
        console.warn(
          `[cashout] merchant=${merchant.id} payout=${payoutId} delivered ${delivered} > ` +
            `requested ${grossMicros} — residual note(s) from an earlier cash-out were swept; ` +
            "recording the delivered amount as gross",
        );
      }
      await db
        .update(payouts)
        .set({
          status: "confirmed",
          payoutTransferSignature: swept.signature,
          grossUsdg: recordedGross,
          netUsdg: delivered, // actual delivered (gross − Umbra fee)
          feeUsdg: recordedFee,
          ...(overshoot
            ? { memo: "included residual balance from an earlier interrupted cash-out" }
            : {}),
          confirmedAt: new Date(),
        })
        .where(eq(payouts.id, payoutId));
      return apiOk({
        payoutId,
        status: "confirmed",
        netUsdg: delivered.toString(),
        feeUsdg: recordedFee.toString(),
        transferSignature: swept.signature,
      });
    } catch (err) {
      console.error(
        `[cashout] merchant=${merchant.id} payout=${payoutId} step-B sweep failed ` +
          "(funds safe in own-ATA; reconcile will retry):",
        err,
      );
      return apiError(
        "server_error",
        "cash-out is settling; your funds are secured and delivery will complete shortly",
      );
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

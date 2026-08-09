import "server-only";
import { and, countDistinct, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db, transactions, payouts, type Transaction } from "@/lib/db";
import {
  computeAvailableMicros,
  netOfProtocolFee,
  maxWithdrawableMicros,
  UMBRA_PROTOCOL_FEE_BPS_16384,
} from "@/lib/withdrawal-fee";

// Earnings = confirmed spends addressed to this merchant ("payments received").
// NOT the spendable balance — the claim daemon sweeps notes async, so the real
// cash-out figure is the on-chain ETA balance read at cash-out time.

/** Sums kept as strings — JS numbers overflow past ~$9B. */
export type MerchantStats = {
  callsCount: number;
  uniquePayersCount: number;
  totalEarnedUsdg: string;
  thisMonthEarnedUsdg: string;
};

export async function getMerchantStats(
  etaAddress: string | readonly string[],
): Promise<MerchantStats> {
  // Accepts every address the merchant has been paid at. After a custody migration
  // that is two, and keying on the current one alone would silently truncate their
  // whole earnings history to zero at cutover.
  const addresses = Array.isArray(etaAddress) ? etaAddress : [etaAddress as string];
  const [row] = await db
    .select({
      callsCount: sql<number>`cast(count(*) as integer)`,
      uniquePayers: countDistinct(transactions.agentId),
      totalEarned: sql<string>`coalesce(sum(${transactions.amountUsdg}), 0)::text`,
      thisMonthEarned: sql<string>`coalesce(sum(case when ${transactions.createdAt} >= date_trunc('month', now()) then ${transactions.amountUsdg} else 0 end), 0)::text`,
    })
    .from(transactions)
    .where(
      and(
        inArray(transactions.counterparty, addresses),
        eq(transactions.kind, "spend"),
        eq(transactions.status, "confirmed"),
      ),
    );

  return {
    callsCount: row?.callsCount ?? 0,
    uniquePayersCount: row?.uniquePayers ?? 0,
    totalEarnedUsdg: row?.totalEarned ?? "0",
    thisMonthEarnedUsdg: row?.thisMonthEarned ?? "0",
  };
}

/** Ledger-derived earned + available (6-dec micros, strings): confirmed earnings −
 *  non-failed payouts. From our records, not the ETA; cash-out still gates on the ETA. */
export async function getMerchantWithdrawable(input: {
  merchantId: string;
  etaAddress: string | readonly string[];
}): Promise<{ earnedUsdg: string; availableUsdg: string }> {
  // Same union rule as getMerchantStats — a migrated merchant's available balance
  // must still count what they earned before taking custody.
  const addresses = Array.isArray(input.etaAddress)
    ? input.etaAddress
    : [input.etaAddress as string];
  const [earnedRow] = await db
    .select({
      earned: sql<string>`coalesce(sum(${transactions.amountUsdg}), 0)::text`,
    })
    .from(transactions)
    .where(
      and(
        inArray(transactions.counterparty, addresses),
        eq(transactions.kind, "spend"),
        eq(transactions.status, "confirmed"),
      ),
    );

  // Not-'failed' = taken or in-flight; a failed payout never debited, so it doesn't count.
  const [committedRow] = await db
    .select({
      committed: sql<string>`coalesce(sum(${payouts.grossUsdg}), 0)::text`,
    })
    .from(payouts)
    .where(
      and(eq(payouts.merchantId, input.merchantId), ne(payouts.status, "failed")),
    );

  const earned = BigInt(earnedRow?.earned ?? "0");
  const committed = BigInt(committedRow?.committed ?? "0");
  // `earned` is GROSS (what agents paid). The create-UTXO fee already reduced the
  // merchant's real ETA (fee borne by the receiver, devnet-measured), so net it out;
  // subtract committed payouts; then reserve the withdraw-fee headroom so the figure
  // equals what the cash-out route will actually let them request.
  const etaApprox = computeAvailableMicros(
    netOfProtocolFee(earned, UMBRA_PROTOCOL_FEE_BPS_16384),
    committed,
  );
  return {
    earnedUsdg: earned.toString(), // gross revenue
    availableUsdg: maxWithdrawableMicros(
      etaApprox,
      UMBRA_PROTOCOL_FEE_BPS_16384,
    ).toString(),
  };
}

/** Cursor `(created_at, id)`. id tiebreak avoids dropped rows on equal timestamps. */
export type MerchantTxCursor = { createdAt: string; id: string };

export function encodeMerchantTxCursor(c: MerchantTxCursor): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

export function decodeMerchantTxCursor(
  s: string,
): MerchantTxCursor | null {
  try {
    const raw = Buffer.from(s, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      "createdAt" in parsed &&
      "id" in parsed &&
      typeof (parsed as MerchantTxCursor).createdAt === "string" &&
      typeof (parsed as MerchantTxCursor).id === "string"
    ) {
      return parsed as MerchantTxCursor;
    }
    return null;
  } catch {
    return null;
  }
}

/** Confirmed spends to this merchant. Tuple-compare keeps ordering stable. */
export async function getMerchantTransactions(input: {
  etaAddress: string | readonly string[];
  limit: number;
  cursor?: MerchantTxCursor;
}): Promise<{ rows: Transaction[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(input.limit, 1), 100);
  const addresses = Array.isArray(input.etaAddress)
    ? input.etaAddress
    : [input.etaAddress as string];
  const whereClauses = [
    inArray(transactions.counterparty, addresses),
    eq(transactions.kind, "spend"),
    eq(transactions.status, "confirmed"),
  ];
  if (input.cursor) {
    whereClauses.push(
      sql`(${transactions.createdAt}, ${transactions.id}) < (${new Date(input.cursor.createdAt)}, ${input.cursor.id})`,
    );
  }

  const rows = await db
    .select()
    .from(transactions)
    .where(and(...whereClauses))
    .orderBy(desc(transactions.createdAt), desc(transactions.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const trimmed = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = trimmed[trimmed.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeMerchantTxCursor({
          createdAt: lastRow.createdAt.toISOString(),
          id: lastRow.id,
        })
      : null;
  return { rows: trimmed, nextCursor };
}

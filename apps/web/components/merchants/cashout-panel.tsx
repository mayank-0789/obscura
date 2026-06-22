"use client";

import { useState } from "react";
import { toast } from "sonner";
import { SectionMarker } from "@/components/ui/section-marker";
import { formatUsdg, STABLECOIN_TICKER } from "@/lib/money-format";
import { useMerchantBalance, useCashout } from "@/hooks/use-merchant-cashout";

export function CashoutPanel({
  payoutWallet,
}: {
  payoutWallet: string | null;
}) {
  const balanceQuery = useMerchantBalance(true);
  const cashout = useCashout();
  const [amount, setAmount] = useState("");

  const availableMicros = balanceQuery.data
    ? BigInt(balanceQuery.data.availableUsdg)
    : 0n;
  // Cash-out is whole-USDC; floor to the largest dollar amount available.
  const maxDollars = Number(availableMicros / 1_000_000n);

  const parsed = Number(amount);
  const amountValid =
    Number.isInteger(parsed) && parsed > 0 && parsed <= maxDollars;

  const disabledReason = !payoutWallet
    ? "Set a payout wallet first"
    : maxDollars < 1
      ? "No balance available to cash out"
      : null;

  const submit = () => {
    if (!amountValid || disabledReason) return;
    cashout.mutate(
      { amountUsdc: parsed, idempotencyKey: crypto.randomUUID() },
      {
        onSuccess: (r) => {
          toast.success(`Cashed out $${formatUsdg(r.netUsdg)} ${STABLECOIN_TICKER}`);
          setAmount("");
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  return (
    <section aria-labelledby="cashout-heading">
      <div id="cashout-heading">
        <SectionMarker index="02" label="Cash out" />
      </div>

      <div
        className="mt-6 px-1 py-6"
        style={{ borderTop: "1px solid #f5f5f5", borderBottom: "1px solid #1f1f1f" }}
      >
        <div className="flex items-baseline justify-between gap-4">
          <span className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#5a5a5a]">
            available
          </span>
          <span className="font-mono text-[22px] tabular-nums text-[#f5f5f5] sm:text-[26px]">
            {balanceQuery.isLoading ? (
              <span className="text-[#5a5a5a]">…</span>
            ) : (
              <>
                ${formatUsdg(availableMicros)}{" "}
                <span className="text-[12px] text-[#888]">{STABLECOIN_TICKER}</span>
              </>
            )}
          </span>
        </div>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-stretch">
          <div className="relative flex-1">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-[14px] text-[#5a5a5a]">
              $
            </span>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={Math.max(maxDollars, 1)}
              step={1}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              disabled={!!disabledReason}
              placeholder="0"
              className="w-full border bg-transparent py-2.5 pl-7 pr-3 font-mono text-[15px] tabular-nums text-[#f5f5f5] outline-none placeholder:text-[#5a5a5a] focus:border-[#e63946] disabled:opacity-40"
              style={{ borderColor: "#1f1f1f" }}
            />
          </div>
          <button
            type="button"
            onClick={submit}
            disabled={!amountValid || !!disabledReason || cashout.isPending}
            className="shrink-0 border px-6 py-2.5 font-mono text-[11px] uppercase tracking-[0.18em] transition disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#e63946]"
            style={{ borderColor: "#e63946", color: "#e63946" }}
          >
            {cashout.isPending ? "withdrawing…" : "cash out"}
          </button>
        </div>

        <p className="mt-3 text-[12px] leading-[1.55] text-[#888]">
          {disabledReason ??
            `Whole ${STABLECOIN_TICKER} only. Funds are withdrawn from your private balance to your payout wallet — this can take up to a minute to confirm on-chain.`}
        </p>
      </div>
    </section>
  );
}

"use client";

import { useState } from "react";
import { toast } from "sonner";
import { SectionMarker } from "@/components/ui/section-marker";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { formatUsdg, STABLECOIN_TICKER } from "@/lib/money-format";
import { useMerchantBalance, useCashout } from "@/hooks/use-merchant-cashout";

export function CashoutPanel({ payoutWallet }: { payoutWallet: string | null }) {
  const balanceQuery = useMerchantBalance(true);
  const cashout = useCashout();
  const [amount, setAmount] = useState("");

  const availableMicros = balanceQuery.data ? BigInt(balanceQuery.data.availableUsdg) : 0n;
  const maxDollars = Number(availableMicros / 1_000_000n);

  const parsed = Number(amount);
  const amountValid = Number.isInteger(parsed) && parsed > 0 && parsed <= maxDollars;

  const disabledReason = !payoutWallet
    ? "Set a payout wallet first."
    : maxDollars < 1
      ? "No balance available to cash out yet."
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

      {disabledReason ? (
        <div className="mt-6 bg-hazard p-4 brut-border-thin">
          <p className="font-mono text-[12px] uppercase tracking-wider text-ink">
            {disabledReason}
          </p>
        </div>
      ) : null}

      <Card className="mt-6 p-5">
        <div className="flex items-baseline justify-between gap-4">
          <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
            Available
          </span>
          <span className="font-display text-[clamp(22px,5vw,28px)] tabular-nums text-ink">
            {balanceQuery.isLoading ? (
              "…"
            ) : (
              <>
                ${formatUsdg(availableMicros)}{" "}
                <span className="font-mono text-[12px] text-muted">{STABLECOIN_TICKER}</span>
              </>
            )}
          </span>
        </div>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field
            className="flex-1"
            label={`Amount (whole ${STABLECOIN_TICKER})`}
            type="number"
            inputMode="numeric"
            min={1}
            max={Math.max(maxDollars, 1)}
            step={1}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            disabled={!!disabledReason}
            placeholder="0"
            error={amount !== "" && !amountValid ? `Enter a whole amount up to $${maxDollars}` : undefined}
          />
          <Button
            variant="signal"
            onClick={submit}
            disabled={!amountValid || !!disabledReason || cashout.isPending}
          >
            {cashout.isPending ? "Processing…" : "Cash out"}
          </Button>
        </div>

        {cashout.isPending ? (
          <div className="mt-4 flex items-start gap-3 brut-border-thin bg-paper p-4">
            <span
              aria-hidden
              className="mt-0.5 h-3 w-3 shrink-0 animate-pulse bg-signal motion-reduce:animate-none"
            />
            <p className="text-[12px] leading-relaxed text-ink">
              <span className="font-medium">Processing your cash-out…</span> Moving funds
              from your private balance to your payout wallet over 3 on-chain steps — this
              can take up to ~90 seconds. You can stay on this page or leave; it&apos;ll
              finish on its own and appear in your history below.
            </p>
          </div>
        ) : (
          <p className="mt-3 text-[12px] leading-relaxed text-muted">
            Whole {STABLECOIN_TICKER} only. Funds move from your private balance to your
            payout wallet — this can take up to ~90 seconds to confirm on-chain.
          </p>
        )}
      </Card>
    </section>
  );
}

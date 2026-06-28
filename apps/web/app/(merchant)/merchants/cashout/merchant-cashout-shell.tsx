"use client";

import { MerchantAppShell } from "@/components/merchants/merchant-app-shell";
import { PayoutDestinationCard } from "@/components/merchants/payout-destination-card";
import { CashoutPanel } from "@/components/merchants/cashout-panel";
import { PayoutHistoryList } from "@/components/merchants/payout-history-list";
import { useMerchant } from "@/hooks/use-merchant";
import { useMerchantPayouts } from "@/hooks/use-merchant-cashout";

export function MerchantCashoutShell() {
  const merchantQuery = useMerchant();
  const payoutsQuery = useMerchantPayouts(true);
  const payoutWallet = merchantQuery.data?.merchant.payoutWallet ?? null;

  return (
    <MerchantAppShell>
      <div className="mx-auto max-w-[960px] px-4 py-6 sm:px-6 sm:py-8 md:px-8 md:py-10">
        <div className="mb-8 flex flex-wrap items-baseline justify-between gap-3 border-b-[3px] border-ink pb-6">
          <div>
            <h1 className="font-display text-[clamp(24px,5vw,36px)] uppercase leading-none tracking-tight text-ink">
              Cash out
            </h1>
            <p className="mt-2 text-[13px] text-muted">
              Withdraw your private USDC balance to your payout wallet.
            </p>
          </div>
          <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
            {payoutsQuery.isFetching ? "Refreshing…" : "Updated now"}
          </p>
        </div>

        <div className="space-y-10">
          <PayoutDestinationCard payoutWallet={payoutWallet} />
          <CashoutPanel payoutWallet={payoutWallet} />
          <PayoutHistoryList
            payouts={payoutsQuery.data?.payouts}
            isLoading={payoutsQuery.isLoading}
          />
        </div>
      </div>
    </MerchantAppShell>
  );
}

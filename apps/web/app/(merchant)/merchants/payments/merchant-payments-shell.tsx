"use client";

import { MerchantAppShell } from "@/components/merchants/merchant-app-shell";
import { RecentPaymentsList } from "@/components/merchants/recent-payments-list";
import { Button } from "@/components/ui/button";
import { useMerchantPaymentsPage } from "@/hooks/use-merchant-payments-page";

export function MerchantPaymentsShell() {
  const payments = useMerchantPaymentsPage(50);
  const hasRows = (payments.data?.transactions?.length ?? 0) > 0;

  return (
    <MerchantAppShell>
      <div className="mx-auto max-w-[960px] px-4 py-6 sm:px-6 sm:py-8 md:px-8 md:py-10">
        <div className="mb-8 flex flex-wrap items-baseline justify-between gap-3 border-b-[3px] border-ink pb-6">
          <div>
            <h1 className="font-display text-[clamp(24px,5vw,36px)] uppercase leading-none tracking-tight text-ink">
              Payments
            </h1>
            <p className="mt-2 text-[13px] text-muted">
              Every confirmed on-chain payment to your payout wallet.
            </p>
          </div>
          <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
            {payments.isFetching ? "Refreshing…" : "Updated now"}
          </p>
        </div>

        <RecentPaymentsList
          transactions={payments.data?.transactions}
          isLoading={payments.isLoading}
        />

        {payments.pageIndex > 0 || hasRows ? (
          <nav aria-label="Pagination" className="mt-6 flex items-center justify-between gap-3">
            <span className="font-mono text-[11px] uppercase tracking-wider text-muted">
              Page {payments.pageIndex + 1}
            </span>
            <div className="flex items-center gap-2">
              <Button variant="surface" size="sm" onClick={payments.goPrev} disabled={!payments.canGoPrev}>
                Prev
              </Button>
              <Button variant="surface" size="sm" onClick={payments.goNext} disabled={!payments.canGoNext}>
                Next
              </Button>
            </div>
          </nav>
        ) : null}
      </div>
    </MerchantAppShell>
  );
}

"use client";

import { formatUsdg } from "@/lib/money-format";
import { env } from "@/lib/env";
import { SectionMarker } from "@/components/ui/section-marker";
import type { Payout, PayoutStatus } from "@/hooks/use-merchant-cashout";

const STATUS: Record<PayoutStatus, { label: string; color: string }> = {
  confirmed: { label: "confirmed", color: "#3fb950" },
  pending: { label: "pending", color: "#888888" },
  failed: { label: "failed", color: "#e63946" },
  uncertain: { label: "under review", color: "#d6a02a" },
};

export function PayoutHistoryList({
  payouts,
  isLoading,
}: {
  payouts: Payout[] | undefined;
  isLoading: boolean;
}) {
  return (
    <section aria-labelledby="payout-history-heading">
      <div id="payout-history-heading">
        <SectionMarker index="03" label="Cash-out history" />
      </div>

      <div className="mt-6" style={{ borderTop: "1px solid #f5f5f5" }}>
        {isLoading && !payouts ? (
          <LoadingRows />
        ) : !payouts || payouts.length === 0 ? (
          <EmptyState />
        ) : (
          <ul>
            {payouts.map((p) => (
              <li key={p.id}>
                <PayoutRow payout={p} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function PayoutRow({ payout }: { payout: Payout }) {
  const status = STATUS[payout.status];
  const when = new Date(payout.createdAt).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
  const solscanUrl = payout.queueSignature
    ? env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta"
      ? `https://solscan.io/tx/${payout.queueSignature}`
      : `https://solscan.io/tx/${payout.queueSignature}?cluster=devnet`
    : null;

  return (
    <div
      className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-1 px-1 py-3 sm:grid-cols-[90px_1fr_120px_90px] sm:gap-4"
      style={{ borderBottom: "1px solid #1f1f1f" }}
    >
      <span className="order-1 font-mono text-[11px] text-[#888] sm:order-none">
        {when}
      </span>
      <span className="order-2 text-right font-mono text-[12px] tabular-nums text-[#f5f5f5] sm:order-4">
        −${formatUsdg(payout.netUsdg)}
      </span>
      <span
        className="order-3 col-span-2 font-mono text-[11px] uppercase tracking-[0.18em] sm:order-none sm:col-span-1"
        style={{ color: status.color }}
      >
        {payout.status === "pending" && (
          <span
            aria-hidden
            className="mr-2 inline-block h-1.5 w-1.5 animate-pulse rounded-full align-middle"
            style={{ backgroundColor: status.color }}
          />
        )}
        {status.label}
      </span>
      <span className="order-4 col-span-2 font-mono text-[11px] uppercase tracking-[0.18em] sm:order-none sm:col-span-1 sm:text-right">
        {solscanUrl ? (
          <a
            href={solscanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#888] transition hover:text-[#f5f5f5] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#e63946]"
            title="View on Solscan"
          >
            tx ↗
          </a>
        ) : (
          <span className="text-[#5a5a5a]">—</span>
        )}
      </span>
    </div>
  );
}

function LoadingRows() {
  return (
    <div>
      {[0, 1].map((i) => (
        <div
          key={i}
          className="px-1 py-3"
          style={{ borderBottom: "1px solid #1f1f1f" }}
        >
          <div className="h-5 w-full animate-pulse bg-[#141414]" />
        </div>
      ))}
    </div>
  );
}

function EmptyState() {
  return (
    <div
      className="px-1 py-10 text-center"
      style={{ borderBottom: "1px solid #1f1f1f" }}
    >
      <p className="text-[13px] text-[#888]">
        No cash-outs yet. Withdraw your balance and it&apos;ll show up here.
      </p>
    </div>
  );
}

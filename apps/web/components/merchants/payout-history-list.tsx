"use client";

import { formatUsdg } from "@/lib/money-format";
import { env } from "@/lib/env";
import { SectionMarker } from "@/components/ui/section-marker";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Badge, type BadgeStatus } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import type { Payout, PayoutStatus } from "@/hooks/use-merchant-cashout";

const LABEL: Record<PayoutStatus, string> = {
  confirmed: "confirmed",
  pending: "pending",
  failed: "failed",
  uncertain: "under review",
};

export function PayoutHistoryList({
  payouts,
  isLoading,
}: {
  payouts: Payout[] | undefined;
  isLoading: boolean;
}) {
  const columns: Column<Payout>[] = [
    {
      key: "when",
      header: "When",
      render: (p) => <span className="font-mono text-[12px] text-muted">{fmtDate(p.createdAt)}</span>,
    },
    {
      key: "status",
      header: "Status",
      render: (p) => <Badge status={p.status as BadgeStatus}>{LABEL[p.status]}</Badge>,
    },
    {
      key: "amount",
      header: "Amount",
      className: "text-right",
      render: (p) => <span className="font-mono tabular-nums text-ink">−${formatUsdg(p.netUsdg)}</span>,
    },
    {
      key: "tx",
      header: "Tx",
      className: "text-right",
      render: (p) => <TxLink payout={p} />,
    },
  ];

  return (
    <section aria-labelledby="payout-history-heading">
      <div id="payout-history-heading">
        <SectionMarker index="03" label="Cash-out history" />
      </div>
      <div className="mt-6">
        {isLoading && !payouts ? (
          <div className="flex flex-col gap-2">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-12 brut-border-thin" />
            ))}
          </div>
        ) : !payouts || payouts.length === 0 ? (
          <EmptyState
            title="No cash-outs yet"
            description="Withdraw your balance and it'll show up here. A failed cash-out returns funds to your available balance — just cash out again."
          />
        ) : (
          <DataTable
            rows={payouts}
            getRowKey={(p) => p.id}
            columns={columns}
            renderCard={(p) => <PayoutCard payout={p} />}
          />
        )}
      </div>
    </section>
  );
}

function PayoutCard({ payout }: { payout: Payout }) {
  return (
    <Card className="flex items-center justify-between gap-3 p-4">
      <div className="flex flex-col gap-1">
        <Badge status={payout.status as BadgeStatus}>{LABEL[payout.status]}</Badge>
        <span className="font-mono text-[11px] text-muted">{fmtDate(payout.createdAt)}</span>
      </div>
      <div className="flex flex-col items-end gap-1">
        <span className="font-mono tabular-nums text-ink">−${formatUsdg(payout.netUsdg)}</span>
        <TxLink payout={payout} />
      </div>
    </Card>
  );
}

function TxLink({ payout }: { payout: Payout }) {
  const url = payout.queueSignature
    ? env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta"
      ? `https://solscan.io/tx/${payout.queueSignature}`
      : `https://solscan.io/tx/${payout.queueSignature}?cluster=devnet`
    : null;
  if (!url) return <span className="font-mono text-[11px] text-muted">—</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="font-mono text-[11px] uppercase tracking-wider text-ink outline-none hover:text-accent focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent"
      title="View on Solscan"
    >
      tx ↗
    </a>
  );
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

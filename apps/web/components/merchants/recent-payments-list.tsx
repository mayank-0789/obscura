"use client";

import Link from "next/link";
import { formatUsdg } from "@/lib/money-format";
import { env } from "@/lib/env";
import type { MerchantTransaction } from "@/hooks/use-merchant-transactions";
import { SectionMarker } from "@/components/ui/section-marker";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";

type Props = {
  transactions: MerchantTransaction[] | undefined;
  isLoading: boolean;
  viewAllHref?: string;
};

export function RecentPaymentsList({ transactions, isLoading, viewAllHref }: Props) {
  const columns: Column<MerchantTransaction>[] = [
    {
      key: "when",
      header: "When",
      render: (t) => (
        <span className="font-mono text-[12px] text-muted">{timeAgo(new Date(t.createdAt))}</span>
      ),
    },
    {
      key: "from",
      header: "From",
      render: (t) => (
        <div className="min-w-0">
          <div className="truncate text-ink">{t.merchantHost ?? "—"}</div>
          <div className="truncate font-mono text-[11px] text-muted">
            agent {shortId(t.payerRef)}
          </div>
        </div>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      className: "text-right",
      render: (t) => (
        <span className="font-mono tabular-nums text-ink">+${formatUsdg(t.amountUsdg)}</span>
      ),
    },
    {
      key: "sig",
      header: "Sig",
      className: "text-right",
      render: (t) => <SigLink tx={t} />,
    },
  ];

  return (
    <section aria-labelledby="recent-payments-heading">
      <div className="flex items-center justify-between">
        <div id="recent-payments-heading">
          <SectionMarker index="02" label="Recent payments" />
        </div>
        {viewAllHref ? (
          <Link
            href={viewAllHref}
            className="font-mono text-[10px] uppercase tracking-wider text-ink outline-none hover:text-signal focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-signal"
          >
            View all →
          </Link>
        ) : null}
      </div>

      <div className="mt-6">
        {isLoading && !transactions ? (
          <div className="flex flex-col gap-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12 brut-border-thin" />
            ))}
          </div>
        ) : !transactions || transactions.length === 0 ? (
          <EmptyState
            title="No payments yet"
            description="Your first earning will show up here in real time."
          />
        ) : (
          <DataTable
            rows={transactions}
            getRowKey={(t) => t.id}
            columns={columns}
            renderCard={(t) => <PaymentCard tx={t} />}
          />
        )}
      </div>
    </section>
  );
}

function PaymentCard({ tx }: { tx: MerchantTransaction }) {
  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="truncate text-[13px] text-ink">{tx.merchantHost ?? "—"}</span>
        <span className="font-mono tabular-nums text-ink">+${formatUsdg(tx.amountUsdg)}</span>
      </div>
      <div className="flex items-center justify-between gap-3 font-mono text-[11px] text-muted">
        <span className="truncate">
          agent {shortId(tx.payerRef)} · {timeAgo(new Date(tx.createdAt))}
        </span>
        <SigLink tx={tx} />
      </div>
    </Card>
  );
}

function SigLink({ tx }: { tx: MerchantTransaction }) {
  const url = tx.solanaSig
    ? env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta"
      ? `https://solscan.io/tx/${tx.solanaSig}`
      : `https://solscan.io/tx/${tx.solanaSig}?cluster=devnet`
    : null;
  if (!url) {
    return <span className="font-mono text-[11px] uppercase tracking-wider text-muted">pending</span>;
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="font-mono text-[11px] uppercase tracking-wider text-ink outline-none hover:text-signal focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-signal"
      title="View on Solscan"
    >
      sig ↗
    </a>
  );
}

function shortId(id: string): string {
  if (id.length <= 10) return id;
  return `${id.slice(0, 4)}…${id.slice(-4)}`;
}

function timeAgo(date: Date): string {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

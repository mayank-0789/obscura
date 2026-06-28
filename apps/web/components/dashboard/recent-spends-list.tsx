"use client";

import Link from "next/link";
import { formatUsdg } from "@/lib/money-format";
import { env } from "@/lib/env";
import type { AgentTransaction } from "@/hooks/use-agent-transactions";
import { SectionMarker } from "@/components/ui/section-marker";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";

type Props = {
  transactions: AgentTransaction[] | undefined;
  isLoading: boolean;
  viewAllHref?: string;
};

export function RecentSpendsList({ transactions, isLoading, viewAllHref }: Props) {
  const columns: Column<AgentTransaction>[] = [
    {
      key: "when",
      header: "When",
      render: (t) => (
        <span className="font-mono text-[12px] text-muted">
          {timeAgo(new Date(t.createdAt))}
        </span>
      ),
    },
    {
      key: "to",
      header: "To",
      render: (t) => (
        <div className="min-w-0">
          <div className="truncate text-ink">{t.merchantHost ?? "—"}</div>
          <div className="truncate font-mono text-[11px] text-muted" title={t.counterparty}>
            to {shortPk(t.counterparty)}
          </div>
        </div>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      className: "text-right",
      render: (t) => (
        <span className="font-mono tabular-nums text-ink">−${formatUsdg(t.amountUsdg)}</span>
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
    <section aria-labelledby="recent-spends-heading">
      <div className="flex items-center justify-between">
        <div id="recent-spends-heading">
          <SectionMarker index="04" label="Recent spends" />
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
            title="No spends yet"
            description="Once your agent calls a paid API, payments show up here with on-chain signatures."
          />
        ) : (
          <DataTable
            rows={transactions}
            getRowKey={(t) => t.id}
            columns={columns}
            renderCard={(t) => <SpendCard tx={t} />}
          />
        )}
      </div>
    </section>
  );
}

function SpendCard({ tx }: { tx: AgentTransaction }) {
  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="truncate text-[13px] text-ink">{tx.merchantHost ?? "—"}</span>
        <span className="font-mono tabular-nums text-ink">−${formatUsdg(tx.amountUsdg)}</span>
      </div>
      <div className="flex items-center justify-between gap-3 font-mono text-[11px] text-muted">
        <span className="truncate" title={tx.counterparty}>
          to {shortPk(tx.counterparty)} · {timeAgo(new Date(tx.createdAt))}
        </span>
        <SigLink tx={tx} />
      </div>
    </Card>
  );
}

function SigLink({ tx }: { tx: AgentTransaction }) {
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

function shortPk(pk: string): string {
  if (pk.length <= 12) return pk;
  return `${pk.slice(0, 6)}…${pk.slice(-4)}`;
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

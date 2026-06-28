"use client";

import { useAgentBalance } from "@/hooks/use-agent-balance";
import { useAgentTransactions } from "@/hooks/use-agent-transactions";
import { solscanAccountUrl } from "@/lib/solscan";
import { formatUsdg, STABLECOIN_TICKER } from "@/lib/money-format";
import type { AgentDTO } from "@/types/agent";
import { RecentSpendsList } from "./recent-spends-list";
import { DepositAddressCard } from "./deposit-address-card";
import { SectionMarker } from "@/components/ui/section-marker";
import { Badge, type BadgeStatus } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";

export function AgentDetailPanel({ agent }: { agent: AgentDTO }) {
  const { data: balance } = useAgentBalance(agent.id);
  const spends = useAgentTransactions(agent.id, { limit: 10 });
  const solscanUrl = solscanAccountUrl(agent.etaAddress);

  const budget = agent.budget;
  const percent =
    budget && BigInt(budget.capUsdg) > 0n
      ? Math.min(
          100,
          Number((BigInt(budget.spentUsdg) * 10000n) / BigInt(budget.capUsdg)) / 100,
        )
      : 0;

  return (
    <div className="px-4 py-6 sm:px-6 sm:py-8 md:px-8 md:py-10 lg:px-12">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b-[3px] border-ink pb-6 sm:gap-6 sm:pb-8">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Badge status={agent.status as BadgeStatus}>{agent.status}</Badge>
            <span className="font-mono text-[11px] text-muted">
              Created {formatDate(agent.createdAt)}
            </span>
          </div>
          <h1 className="mt-4 break-words font-display text-[clamp(24px,5vw,36px)] uppercase leading-none tracking-tight text-ink">
            {agent.name}
          </h1>
          <a
            href={solscanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-flex items-center gap-1.5 font-mono text-[12px] text-muted outline-none hover:text-signal focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-signal"
            title={agent.etaAddress}
          >
            {shortPk(agent.etaAddress)} <span aria-hidden>↗</span>
          </a>
        </div>
        <Button as="a" href={`/agents/${agent.id}`} variant="surface" size="sm">
          Full page →
        </Button>
      </header>

      <section className="mt-8 sm:mt-10">
        <SectionMarker index="01" label="Fund this agent" />
        <div className="mt-6">
          <DepositAddressCard address={agent.etaAddress} />
        </div>
      </section>

      <section className="mt-10">
        <SectionMarker index="02" label="Status" />
        <div className="mt-6 grid grid-cols-1 gap-px bg-ink brut-border sm:grid-cols-3">
          <Metric
            label="In wallet"
            value={balance ? `$${formatUsdg(balance.amount)}` : "…"}
            sub={`${STABLECOIN_TICKER} · held by agent`}
          />
          <Metric
            label="Spent this cycle"
            value={budget ? `$${formatUsdg(budget.spentUsdg)}` : "—"}
            sub={budget ? `${percent.toFixed(0)}% of cap` : ""}
          />
          <Metric
            label={budget ? `${budget.period} cap` : "Cap"}
            value={budget ? `$${formatUsdg(budget.capUsdg)}` : "—"}
            sub={budget ? `${STABLECOIN_TICKER} · read-only` : ""}
          />
        </div>
      </section>

      {budget ? (
        <section className="mt-10">
          <SectionMarker index="03" label="Monthly burn" />
          <div className="mt-6 flex items-baseline justify-between font-mono text-[12px]">
            <span className="uppercase tracking-wider text-muted">
              {percent.toFixed(0)}% of cap
            </span>
            <span className="tabular-nums">
              <span className={percent > 85 ? "text-signal" : "text-ink"}>
                ${formatUsdg(budget.spentUsdg)}
              </span>
              <span className="text-muted"> / ${formatUsdg(budget.capUsdg)}</span>
            </span>
          </div>
          <div className="relative mt-3 h-[3px] w-full bg-ink/15">
            <div
              className={cn(
                "absolute left-0 top-0 h-full transition-[width] duration-500 motion-reduce:transition-none",
                percent > 85 ? "bg-signal" : "bg-ink",
              )}
              style={{ width: `${percent.toFixed(2)}%` }}
            />
          </div>
        </section>
      ) : null}

      <section className="mt-12">
        <RecentSpendsList
          transactions={spends.data?.transactions}
          isLoading={spends.isLoading}
          viewAllHref={`/agents/${agent.id}/spends`}
        />
      </section>

      {agent.status !== "active" ? (
        <section className="mt-10 bg-surface p-5 brut-border">
          <Badge status={agent.status as BadgeStatus}>{agent.status}</Badge>
          <p className="mt-3 text-[13px] leading-relaxed text-ink">
            {agent.status === "paused"
              ? "This agent is paused. x402 payments are rejected until it's resumed."
              : "This agent is cancelled. Its wallet still exists on-chain but cannot sign new payments."}
          </p>
        </section>
      ) : null}
    </div>
  );
}

function Metric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="bg-paper px-5 py-5 sm:py-6">
      <div className="font-display text-[clamp(22px,5vw,28px)] tabular-nums leading-none text-ink">
        {value}
      </div>
      <p className="mt-4 text-[12.5px] text-ink">{label}</p>
      {sub ? (
        <p className="mt-2 font-mono text-[10px] uppercase tracking-wider text-muted">
          {sub}
        </p>
      ) : null}
    </div>
  );
}

function shortPk(pk: string) {
  if (pk.length <= 16) return pk;
  return `${pk.slice(0, 8)}…${pk.slice(-6)}`;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { solscanAccountUrl } from "@/lib/solscan";
import { formatUsdg, STABLECOIN_TICKER } from "@/lib/money-format";
import { useAgent } from "@/hooks/use-agent";
import { useAgentBalance } from "@/hooks/use-agent-balance";
import { useAgentTransactions } from "@/hooks/use-agent-transactions";
import type { AgentDTO } from "@/types/agent";
import { AppShell } from "@/components/dashboard/app-shell";
import { RecentSpendsList } from "@/components/dashboard/recent-spends-list";
import { DepositAddressCard } from "@/components/dashboard/deposit-address-card";
import { SectionMarker } from "@/components/ui/section-marker";
import { Badge, type BadgeStatus } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/components/ui/cn";

export function AgentDetail({ id }: { id: string }) {
  const { data: agent, isLoading, error } = useAgent(id);
  const router = useRouter();

  return (
    <AppShell
      selectedAgentId={id}
      onSelectAgent={(nextId) => router.push(`/agents/${nextId}`)}
    >
      {isLoading ? (
        <LoadingState />
      ) : error?.message === "not_found" ? (
        <EmptyState
          title="Agent not found"
          description="This agent doesn't exist or isn't yours."
          action={
            <Button as="a" href="/dashboard" variant="surface" size="sm">
              ← Back to dashboard
            </Button>
          }
          className="m-6"
        />
      ) : error || !agent ? (
        <EmptyState title="Couldn't load this agent" description="Try refreshing the page." className="m-6" />
      ) : (
        <Content agent={agent} />
      )}
    </AppShell>
  );
}

function Content({ agent }: { agent: AgentDTO }) {
  const solscanUrl = solscanAccountUrl(agent.etaAddress);
  const { data: balance } = useAgentBalance(agent.id);
  const spends = useAgentTransactions(agent.id, { limit: 10 });
  const budget = agent.budget;
  const percent =
    budget && BigInt(budget.capUsdg) > 0n
      ? Math.min(100, Number((BigInt(budget.spentUsdg) * 10000n) / BigInt(budget.capUsdg)) / 100)
      : 0;

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6 sm:py-8 md:py-10 lg:px-10">
      <div className="flex items-center gap-2 overflow-x-auto font-mono text-[11px] uppercase tracking-wider text-muted">
        <Link href="/dashboard" className="whitespace-nowrap text-ink hover:text-accent">
          ← Dashboard
        </Link>
        <span>/</span>
        <span className="truncate text-ink">{agent.name}</span>
      </div>

      <header className="mt-6 flex flex-wrap items-start justify-between gap-4 border-b-[3px] border-ink pb-6 sm:gap-6 sm:pb-8">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Badge status={agent.status as BadgeStatus}>{agent.status}</Badge>
            <span className="font-mono text-[11px] text-muted">
              Created {formatDate(agent.createdAt)}
            </span>
          </div>
          <h1 className="mt-4 break-words font-display text-[clamp(28px,6vw,44px)] uppercase leading-none tracking-tight text-ink">
            {agent.name}
          </h1>
        </div>
        <Button as="a" href={`/dashboard?agent=${agent.id}`} variant="surface" size="sm">
          Open in dashboard
        </Button>
      </header>

      {agent.status !== "active" ? (
        <div className="mt-8 bg-surface p-5 brut-border">
          <Badge status={agent.status as BadgeStatus}>{agent.status}</Badge>
          <p className="mt-3 text-[13px] leading-relaxed text-ink">
            {agent.status === "paused"
              ? "x402 payments are rejected until it's resumed. Top-ups are held in the wallet."
              : "Archived — no new payments will be signed. The on-chain wallet still exists but is inactive."}
          </p>
        </div>
      ) : null}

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
            value={balance ? `$${formatUsdg(balance.amount)}` : "…"}
            label="In wallet"
            sub={`${STABLECOIN_TICKER} · held by agent`}
          />
          <Metric
            value={budget ? `$${formatUsdg(budget.spentUsdg)}` : "—"}
            label="Spent this cycle"
            sub={budget ? `${percent.toFixed(0)}% of cap` : ""}
          />
          <Metric
            value={budget ? `$${formatUsdg(budget.capUsdg)}` : "—"}
            label={budget ? `${budget.period} cap` : "Cap"}
            sub={budget ? `${STABLECOIN_TICKER} · read-only` : ""}
          />
        </div>
      </section>

      <section className="mt-10">
        <SectionMarker index="03" label="Credentials" />
        <div className="mt-6 flex flex-col gap-4">
          <CredRow
            label="Encrypted account"
            hint="Solana pubkey of the agent's keypair — payments land here as encrypted balance."
            value={agent.etaAddress}
            trailing={
              <div className="flex items-center gap-2">
                <CopyButton value={agent.etaAddress} label="Copy" className="min-h-0 px-2 py-1" />
                <Button as="a" href={solscanUrl} variant="ghost" size="sm">
                  Solscan ↗
                </Button>
              </div>
            }
          />
          <CredRow
            label="API key"
            hint="Only the hash is stored. Lost it? Rotation ships soon."
            value={`${agent.id.slice(0, 8)}••••••••••••••••`}
            muted
            trailing={<Badge>rotate · soon</Badge>}
          />
        </div>
      </section>

      <section className="mt-10">
        <RecentSpendsList
          transactions={spends.data?.transactions}
          isLoading={spends.isLoading}
          viewAllHref={`/agents/${agent.id}/spends`}
        />
      </section>

      <section className="mt-10 pb-16">
        <SectionMarker index="05" label="Danger zone" />
        <div className="mt-6 flex flex-col gap-4">
          <DangerRow
            title="Pause agent"
            body="Temporarily reject new x402 payments. Re-activate anytime."
          />
          <DangerRow
            title="Cancel agent"
            body="Archives the agent. The on-chain wallet remains but will not sign again."
          />
        </div>
      </section>
    </div>
  );
}

function Metric({ value, label, sub }: { value: string; label: string; sub?: string }) {
  return (
    <div className="bg-paper px-5 py-6">
      <div className="font-display text-[clamp(24px,5vw,32px)] tabular-nums leading-none text-ink">
        {value}
      </div>
      <p className="mt-4 text-[12.5px] text-ink">{label}</p>
      {sub ? (
        <p className="mt-2 font-mono text-[10px] uppercase tracking-wider text-muted">{sub}</p>
      ) : null}
    </div>
  );
}

function CredRow({
  label,
  hint,
  value,
  muted,
  trailing,
}: {
  label: string;
  hint: string;
  value: string;
  muted?: boolean;
  trailing: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 bg-surface p-4 brut-border sm:items-center">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-[13px] font-medium text-ink">{label}</span>
          <span className="text-[11.5px] text-muted">{hint}</span>
        </div>
        <div className={cn("mt-2 truncate font-mono text-[12.5px]", muted ? "text-muted" : "text-ink")}>
          {value}
        </div>
      </div>
      <div className="shrink-0">{trailing}</div>
    </div>
  );
}

function DangerRow({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-signal bg-surface p-4 brut-border sm:items-center">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-ink">{title}</div>
        <div className="mt-1 text-[12.5px] text-muted">{body}</div>
      </div>
      <Badge>soon</Badge>
    </div>
  );
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function LoadingState() {
  return (
    <div className="mx-auto max-w-[1280px] space-y-6 px-4 py-6 sm:px-6 sm:py-8 md:py-10 lg:px-10">
      <Skeleton className="h-4 w-48 brut-border-thin" />
      <Skeleton className="h-12 w-72 brut-border-thin" />
      <div className="grid grid-cols-1 gap-px bg-ink brut-border sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[140px] bg-ink/10" />
        ))}
      </div>
    </div>
  );
}

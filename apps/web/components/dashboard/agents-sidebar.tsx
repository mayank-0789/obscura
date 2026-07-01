"use client";

import { useAgentBalance } from "@/hooks/use-agent-balance";
import { formatUsdg } from "@/lib/money-format";
import { solscanAccountUrl } from "@/lib/solscan";
import type { AgentDTO } from "@/types/agent";
import { cn } from "@/components/ui/cn";
import { Kbd } from "./kbd";

type Props = {
  agents: AgentDTO[] | undefined;
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  onNewAgent: () => void;
  walletAddress: string | null;
};

export function AgentsSidebar({
  agents,
  selectedId,
  onSelect,
  onNewAgent,
  walletAddress,
}: Props) {
  const count = agents?.length ?? 0;

  return (
    <aside className="flex h-[calc(100vh-3.5rem)] w-[280px] max-w-[85vw] shrink-0 flex-col border-r-[3px] border-ink bg-surface">
      <div className="flex items-center justify-between border-b-[3px] border-ink px-5 py-4">
        <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider">
          <span className="text-signal">00</span>
          <span className="inline-block h-[2px] w-4 bg-ink" />
          <span className="text-ink">Agents</span>
          {count > 0 ? <span className="tabular-nums text-muted">({count})</span> : null}
        </div>
        <button
          type="button"
          onClick={onNewAgent}
          title="New agent"
          className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-ink outline-none hover:text-accent focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent"
        >
          <span aria-hidden>+</span>
          <Kbd>⌘N</Kbd>
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto py-2">
        {agents === undefined ? (
          <SidebarSkeleton />
        ) : agents.length === 0 ? (
          <EmptySidebarHint onNewAgent={onNewAgent} />
        ) : (
          <ul>
            {agents.map((agent) => (
              <li key={agent.id}>
                <AgentRow
                  agent={agent}
                  selected={agent.id === selectedId}
                  onSelect={() => onSelect(agent.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </nav>

      <div className="border-t-[3px] border-ink px-5 py-4">
        <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
          Your wallet
        </div>
        {walletAddress ? (
          <>
            <div className="mt-2 truncate font-mono text-[12px] text-ink" title={walletAddress}>
              {shortPk(walletAddress)}
            </div>
            <a
              href={solscanAccountUrl(walletAddress)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-muted outline-none hover:text-accent focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent"
            >
              Solscan <span aria-hidden>↗</span>
            </a>
          </>
        ) : (
          <div className="mt-2 font-mono text-[11px] text-muted">Provisioning…</div>
        )}
      </div>
    </aside>
  );
}

function AgentRow({
  agent,
  selected,
  onSelect,
}: {
  agent: AgentDTO;
  selected: boolean;
  onSelect: () => void;
}) {
  const { data: balance } = useAgentBalance(agent.id);
  const budget = agent.budget;
  const percent =
    budget && BigInt(budget.capUsdg) > 0n
      ? Math.min(
          100,
          Number((BigInt(budget.spentUsdg) * 10000n) / BigInt(budget.capUsdg)) / 100,
        )
      : 0;

  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "group relative block w-full px-5 py-3 text-left outline-none transition-colors focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent",
        selected ? "bg-ink/[0.06]" : "hover:bg-ink/5",
      )}
    >
      {selected ? (
        <span aria-hidden className="absolute left-0 top-0 h-full w-[3px] bg-accent" />
      ) : null}
      <div className="flex items-baseline gap-2.5">
        <span className="flex-1 truncate text-[13px] text-ink">{agent.name}</span>
        <span className="font-mono text-[11px] tabular-nums text-ink">
          {balance ? `$${formatUsdg(balance.amount)}` : "—"}
        </span>
      </div>
      {budget ? (
        <div className="mt-2.5 flex items-center gap-2">
          <div className="relative h-[3px] flex-1 bg-ink/15">
            <div
              className={cn(
                "absolute left-0 top-0 h-full",
                percent > 85 ? "bg-signal" : "bg-ink",
              )}
              style={{ width: `${percent.toFixed(1)}%` }}
            />
          </div>
          <span className="font-mono text-[10px] tabular-nums text-muted">
            {percent.toFixed(0)}%
          </span>
        </div>
      ) : null}
    </button>
  );
}

function SidebarSkeleton() {
  return (
    <div className="space-y-2 px-5 py-2">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-12 animate-pulse bg-ink/10 motion-reduce:animate-none" />
      ))}
    </div>
  );
}

function EmptySidebarHint({ onNewAgent }: { onNewAgent: () => void }) {
  return (
    <div className="px-5 py-8">
      <p className="text-[12px] leading-relaxed text-muted">
        No agents yet. Create your first one to get started.
      </p>
      <button
        type="button"
        onClick={onNewAgent}
        className="mt-5 inline-flex items-center gap-3 brut-border-thin px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-ink outline-none hover:bg-ink/5 focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent"
      >
        <span aria-hidden>+</span> New agent <Kbd>⌘N</Kbd>
      </button>
    </div>
  );
}

function shortPk(pk: string) {
  if (pk.length <= 12) return pk;
  return `${pk.slice(0, 6)}…${pk.slice(-4)}`;
}

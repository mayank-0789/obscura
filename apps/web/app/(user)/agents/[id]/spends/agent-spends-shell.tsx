"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/dashboard/app-shell";
import { RecentSpendsList } from "@/components/dashboard/recent-spends-list";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useAgent } from "@/hooks/use-agent";
import { useAgentSpendsPage } from "@/hooks/use-agent-spends-page";

export function AgentSpendsShell({ id }: { id: string }) {
  const router = useRouter();
  const { data: agent, error } = useAgent(id);
  const spends = useAgentSpendsPage(id, 50);

  if (error?.message === "not_found") {
    return (
      <AppShell selectedAgentId={id} onSelectAgent={(next) => router.push(`/agents/${next}`)}>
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
      </AppShell>
    );
  }

  const hasRows = (spends.data?.transactions?.length ?? 0) > 0;

  return (
    <AppShell selectedAgentId={id} onSelectAgent={(next) => router.push(`/agents/${next}`)}>
      <div className="px-4 py-6 sm:px-6 sm:py-8 md:px-8 lg:px-12">
        <div className="flex items-center gap-2 overflow-x-auto font-mono text-[11px] uppercase tracking-wider text-muted">
          <Link href="/dashboard" className="whitespace-nowrap text-ink hover:text-signal">
            Dashboard
          </Link>
          <span>/</span>
          {agent?.name ? (
            <Link href={`/agents/${id}`} className="truncate text-ink hover:text-signal">
              {agent.name}
            </Link>
          ) : (
            <Skeleton className="inline-block h-3 w-20 align-middle" />
          )}
          <span>/</span>
          <span className="whitespace-nowrap text-ink">Spends</span>
        </div>

        <div className="mt-6 flex flex-wrap items-baseline justify-between gap-3 border-b-[3px] border-ink pb-6">
          <div>
            <h1 className="font-display text-[clamp(24px,5vw,36px)] uppercase leading-none tracking-tight text-ink">
              Spends
            </h1>
            <p className="mt-2 text-[13px] text-muted">
              Every confirmed on-chain payment {agent?.name ?? "this agent"} has signed.
            </p>
          </div>
          <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
            {spends.isFetching ? "Refreshing…" : "Updated now"}
          </p>
        </div>

        <div className="mt-6">
          <RecentSpendsList transactions={spends.data?.transactions} isLoading={spends.isLoading} />
        </div>

        {spends.pageIndex > 0 || hasRows ? (
          <nav aria-label="Pagination" className="mt-6 flex items-center justify-between gap-3">
            <span className="font-mono text-[11px] uppercase tracking-wider text-muted">
              Page {spends.pageIndex + 1}
            </span>
            <div className="flex items-center gap-2">
              <Button variant="surface" size="sm" onClick={spends.goPrev} disabled={!spends.canGoPrev}>
                Prev
              </Button>
              <Button variant="surface" size="sm" onClick={spends.goNext} disabled={!spends.canGoNext}>
                Next
              </Button>
            </div>
          </nav>
        ) : null}
      </div>
    </AppShell>
  );
}

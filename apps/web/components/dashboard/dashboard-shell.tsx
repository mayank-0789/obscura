"use client";

import { useEffect, useMemo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAgents } from "@/hooks/use-agents";
import { AgentDetailPanel } from "./agent-detail-panel";
import { EmptyDetailPanel } from "./empty-detail-panel";

// Just the master-detail content. The shell (top bar + sidebar) lives in
// (user)/layout.tsx and stays mounted across navigation.
export function DashboardShell() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: agents } = useAgents();

  const selectedId = searchParams.get("agent") ?? undefined;
  const selectedAgent = useMemo(
    () => agents?.find((a) => a.id === selectedId),
    [agents, selectedId],
  );

  // Auto-select first agent so detail pane isn't empty on first paint.
  useEffect(() => {
    if (!agents || agents.length === 0) return;
    if (selectedId) return;
    const first = agents[0];
    if (!first) return;
    router.replace(`/dashboard?agent=${first.id}`, { scroll: false });
  }, [agents, selectedId, router]);

  return selectedAgent ? (
    <AgentDetailPanel agent={selectedAgent} />
  ) : (
    <EmptyDetailPanel hasAgents={!!agents && agents.length > 0} />
  );
}

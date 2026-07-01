"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { toast } from "sonner";
import { useAgents } from "@/hooks/use-agents";
import { useUser } from "@/hooks/use-user";
import { STABLECOIN_TICKER } from "@/lib/money-format";
import type { CreateAgentResult } from "@/hooks/use-create-agent";
import { AppShell as Shell } from "@/components/ui/app-shell";
import { BottomTabs, type BottomTab } from "@/components/ui/bottom-tabs";
import { DashboardTopBar } from "./dashboard-top-bar";
import { AgentsSidebar } from "./agents-sidebar";
import { CreateAgentModal } from "./create-agent-modal";
import { RevealApiKeyCard } from "./reveal-api-key-card";
import { CommandPalette } from "./command-palette";

type AppShellContextValue = {
  openCreateModal: () => void;
  openPalette: () => void;
};

const AppShellContext = createContext<AppShellContextValue | null>(null);

const JUST_CREATED_KEY = "obscura:just-created-agent";

const TABS: BottomTab[] = [
  { label: "Agents", href: "/dashboard", deep: true },
  { label: "Docs", href: "/docs/agents/quickstart" },
  { label: "Demo", href: "/demo" },
];

export function useAppShell(): AppShellContextValue {
  const ctx = useContext(AppShellContext);
  if (!ctx) {
    throw new Error("useAppShell must be used within an <AppShell>");
  }
  return ctx;
}

type Props = {
  selectedAgentId: string | undefined;
  onSelectAgent: (id: string) => void;
  children: React.ReactNode;
};

export function AppShell({ selectedAgentId, onSelectAgent, children }: Props) {
  const { data: agents } = useAgents();
  const { data: me } = useUser();

  const [createOpen, setCreateOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [justCreated, setJustCreated] = useState<CreateAgentResult | null>(null);

  const handleSelectAgent = useCallback(
    (id: string) => {
      setSidebarOpen(false);
      onSelectAgent(id);
    },
    [onSelectAgent],
  );

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(JUST_CREATED_KEY);
      if (!raw) return;
      setJustCreated(JSON.parse(raw) as CreateAgentResult);
    } catch {
      sessionStorage.removeItem(JUST_CREATED_KEY);
    }
  }, []);

  const moveSelection = useCallback(
    (delta: 1 | -1) => {
      if (!agents || agents.length === 0) return;
      const idx = selectedAgentId
        ? agents.findIndex((a) => a.id === selectedAgentId)
        : -1;
      const nextIdx =
        idx === -1
          ? delta > 0
            ? 0
            : agents.length - 1
          : (idx + delta + agents.length) % agents.length;
      const target = agents[nextIdx];
      if (target) onSelectAgent(target.id);
    },
    [agents, selectedAgentId, onSelectAgent],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (createOpen || paletteOpen) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        setCreateOpen(true);
        return;
      }
      if (e.key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        moveSelection(1);
      } else if (e.key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        moveSelection(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [createOpen, paletteOpen, moveSelection]);

  const contextValue: AppShellContextValue = {
    openCreateModal: () => setCreateOpen(true),
    openPalette: () => setPaletteOpen(true),
  };

  return (
    <AppShellContext.Provider value={contextValue}>
      <Shell
        sidebarOpen={sidebarOpen}
        onCloseSidebar={() => setSidebarOpen(false)}
        topBar={
          <DashboardTopBar
            onOpenPalette={() => setPaletteOpen(true)}
            onToggleSidebar={() => setSidebarOpen((v) => !v)}
          />
        }
        sidebar={
          <AgentsSidebar
            agents={agents}
            selectedId={selectedAgentId}
            onSelect={handleSelectAgent}
            onNewAgent={() => {
              setSidebarOpen(false);
              setCreateOpen(true);
            }}
            walletAddress={me?.user.authId ?? null}
          />
        }
        bottomTabs={<BottomTabs tabs={TABS} />}
      >
        {justCreated ? (
          <div className="border-b-[3px] border-ink bg-surface px-4 py-4 sm:px-8 sm:py-5">
            <RevealApiKeyCard
              agentName={justCreated.agent.name}
              apiKey={justCreated.apiKey}
              onDismiss={() => {
                setJustCreated(null);
                sessionStorage.removeItem(JUST_CREATED_KEY);
              }}
            />
          </div>
        ) : null}
        {children}
      </Shell>

      <CreateAgentModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(result) => {
          setCreateOpen(false);
          sessionStorage.setItem(JUST_CREATED_KEY, JSON.stringify(result));
          setJustCreated(result);
          onSelectAgent(result.agent.id);
          if (result.airdrop) {
            toast.success(
              `Agent funded with ${result.airdrop.fundedUsdc} test ${STABLECOIN_TICKER}`,
              { description: "Arriving in your balance shortly (devnet)." },
            );
          }
        }}
      />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        agents={agents}
        onNewAgent={() => {
          setPaletteOpen(false);
          setCreateOpen(true);
        }}
        onSelectAgent={(id) => {
          setPaletteOpen(false);
          onSelectAgent(id);
        }}
      />
    </AppShellContext.Provider>
  );
}

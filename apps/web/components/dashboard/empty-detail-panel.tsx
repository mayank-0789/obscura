"use client";

import { useAppShell } from "./app-shell";
import { SectionMarker } from "@/components/ui/section-marker";
import { Button } from "@/components/ui/button";
import { Kbd } from "./kbd";

export function EmptyDetailPanel({ hasAgents }: { hasAgents: boolean }) {
  const { openCreateModal } = useAppShell();

  if (!hasAgents) {
    return (
      <div className="flex min-h-full items-center justify-center px-4 py-12 sm:px-8">
        <div className="max-w-md text-center">
          <div className="flex justify-center">
            <SectionMarker index="00" label="No agents yet" />
          </div>
          <h2 className="mt-8 font-display text-[clamp(26px,5vw,32px)] uppercase leading-none tracking-tight text-ink">
            Create your first agent
          </h2>
          <p className="mx-auto mt-5 max-w-sm text-[14px] leading-relaxed text-muted">
            We&apos;ll provision a dedicated Solana wallet, an API key, and a
            monthly spend cap. You fund it with USDC — your agent spends it
            on-chain.
          </p>
          <div className="mt-8 flex justify-center">
            <Button variant="accent" onClick={openCreateModal}>
              + New agent
            </Button>
          </div>
          <p className="mt-6 font-mono text-[10px] uppercase tracking-wider text-muted">
            takes about thirty seconds
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-full items-center justify-center px-4 py-12 sm:px-8">
      <div className="max-w-sm text-center">
        <p className="font-mono text-[11px] uppercase tracking-wider text-muted">
          Select an agent
        </p>
        <p className="mt-4 font-mono text-[11px] text-muted">
          <Kbd>J</Kbd> <Kbd>K</Kbd> navigate · <Kbd>⌘N</Kbd> create ·{" "}
          <Kbd>⌘K</Kbd> search
        </p>
      </div>
    </div>
  );
}

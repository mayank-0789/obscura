"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentDTO } from "@/types/agent";
import { cn } from "@/components/ui/cn";
import { Kbd } from "./kbd";

type CommandItem =
  | {
      kind: "action";
      id: string;
      label: string;
      hint?: string;
      shortcut?: string[];
      onRun: () => void;
    }
  | {
      kind: "agent";
      id: string;
      label: string;
      hint?: string;
      onRun: () => void;
    };

type Props = {
  open: boolean;
  onClose: () => void;
  agents: AgentDTO[] | undefined;
  onNewAgent: () => void;
  onSelectAgent: (id: string) => void;
};

export function CommandPalette({ open, onClose, agents, onNewAgent, onSelectAgent }: Props) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo<CommandItem[]>(() => {
    const base: CommandItem[] = [
      {
        kind: "action",
        id: "new-agent",
        label: "Create a new agent",
        hint: "Open the new-agent sheet",
        shortcut: ["⌘", "N"],
        onRun: onNewAgent,
      },
    ];
    const agentItems: CommandItem[] = (agents ?? []).map((a) => ({
      kind: "agent",
      id: `agent-${a.id}`,
      label: a.name,
      hint: shortPk(a.etaAddress),
      onRun: () => onSelectAgent(a.id),
    }));
    const all = [...base, ...agentItems];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (it) => it.label.toLowerCase().includes(q) || (it.hint && it.hint.toLowerCase().includes(q)),
    );
  }, [agents, query, onNewAgent, onSelectAgent]);

  const firstActionIdx = items.findIndex((it) => it.kind === "action");
  const firstAgentIdx = items.findIndex((it) => it.kind === "agent");

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCursor(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  useEffect(() => {
    setCursor((c) => Math.min(c, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setCursor((c) => (items.length === 0 ? 0 : (c + 1) % items.length));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setCursor((c) => (items.length === 0 ? 0 : (c - 1 + items.length) % items.length));
      } else if (e.key === "Enter") {
        e.preventDefault();
        items[cursor]?.onRun();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, items, cursor, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-ink/40 px-4 pt-[10vh]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl overflow-hidden bg-surface brut-border brut-shadow"
      >
        <div className="flex items-center gap-3 border-b-[3px] border-ink px-4 py-3">
          <span aria-hidden className="font-mono text-[10px] uppercase tracking-wider text-muted">
            ⌘K
          </span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search or jump to…"
            className="flex-1 bg-transparent text-[14px] text-ink placeholder:text-muted focus:outline-none"
          />
          <Kbd>esc</Kbd>
        </div>

        <ul className="max-h-[50vh] overflow-y-auto">
          {items.length === 0 ? (
            <li className="px-4 py-10 text-center font-mono text-[11px] uppercase tracking-wider text-muted">
              No matches
            </li>
          ) : (
            items.map((it, i) => {
              const selected = i === cursor;
              return (
                <li key={it.id}>
                  {it.kind === "action" && i === firstActionIdx ? <GroupHeader label="Jump to" /> : null}
                  {it.kind === "agent" && i === firstAgentIdx ? <GroupHeader label="Agents" /> : null}
                  <button
                    type="button"
                    onMouseEnter={() => setCursor(i)}
                    onClick={() => it.onRun()}
                    className={cn(
                      "relative flex w-full items-center gap-3 border-b-[2px] border-ink px-4 py-2.5 text-left",
                      selected ? "bg-ink/[0.06]" : "",
                    )}
                  >
                    {selected ? (
                      <span aria-hidden className="absolute left-0 top-0 h-full w-[3px] bg-accent" />
                    ) : null}
                    <span
                      aria-hidden
                      className={cn("h-2 w-2 shrink-0", it.kind === "agent" ? "bg-accent" : "bg-ink")}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] text-ink">{it.label}</span>
                      {it.hint ? (
                        <span className="mt-0.5 block truncate font-mono text-[10.5px] text-muted">
                          {it.hint}
                        </span>
                      ) : null}
                    </span>
                    {it.kind === "action" && it.shortcut ? (
                      <span className="flex items-center gap-1">
                        {it.shortcut.map((k) => (
                          <Kbd key={k}>{k}</Kbd>
                        ))}
                      </span>
                    ) : null}
                    {it.kind === "agent" ? (
                      <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                        open →
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })
          )}
        </ul>

        <div className="hidden items-center justify-between border-t-[3px] border-ink px-4 py-2.5 font-mono text-[10px] uppercase tracking-wider text-muted sm:flex">
          <div className="flex items-center gap-5">
            <span className="flex items-center gap-1.5">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              navigate
            </span>
            <span className="flex items-center gap-1.5">
              <Kbd>↵</Kbd>
              select
            </span>
          </div>
          <span>obscura · ⌘K</span>
        </div>
      </div>
    </div>
  );
}

function GroupHeader({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 px-4 pt-4 pb-2 font-mono text-[10px] uppercase tracking-wider text-muted">
      <span>{label}</span>
      <span aria-hidden className="inline-block h-px flex-1 bg-ink/20" />
    </div>
  );
}

function shortPk(pk: string) {
  if (pk.length <= 16) return pk;
  return `${pk.slice(0, 8)}…${pk.slice(-6)}`;
}

"use client";

import { useState } from "react";
import { cn } from "@/components/ui/cn";

type Mode = "public" | "obscura";

const ROWS = [
  { from: "agent_7fK2…q9", to: "weather.api", amt: "$0.004" },
  { from: "agent_7fK2…q9", to: "search.api", amt: "$0.011" },
  { from: "agent_7fK2…q9", to: "llm.proxy", amt: "$0.250" },
];

export function RedactionLedger() {
  const [mode, setMode] = useState<Mode>("obscura");
  const redacted = mode === "obscura";

  return (
    <div className="bg-surface brut-border brut-shadow">
      <div className="flex items-center justify-between gap-3 border-b-[3px] border-ink px-4 py-3">
        <span className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-ink">
          <span aria-hidden className="h-2 w-2 bg-accent" />
          On-chain ledger
        </span>
        <div className="flex brut-border-thin" role="group" aria-label="View mode">
          <ToggleBtn active={mode === "public"} onClick={() => setMode("public")}>
            Public
          </ToggleBtn>
          <ToggleBtn active={mode === "obscura"} onClick={() => setMode("obscura")}>
            Obscura
          </ToggleBtn>
        </div>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-3 px-4 py-2.5 font-mono text-[10px] uppercase tracking-wider text-muted">
        <span>From</span>
        <span>To</span>
        <span className="text-right">Amount</span>
      </div>

      <ul>
        {ROWS.map((row, i) => (
          <li
            key={i}
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-3 border-t-[2px] border-ink px-4 py-3 font-mono text-[12px]"
          >
            <Cell redacted={redacted} value={row.from} label="sender" />
            <span className="truncate text-ink">{row.to}</span>
            <Cell redacted={redacted} value={row.amt} label="amount" align="right" />
          </li>
        ))}
      </ul>

      <p className="border-t-[3px] border-ink px-4 py-3 text-[12px] leading-relaxed text-muted">
        {redacted
          ? "Observers see only that a payment happened — sender and amount stay encrypted."
          : "Every sender and amount is public on-chain, forever."}
      </p>
    </div>
  );
}

function ToggleBtn({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "px-3 py-1 font-mono text-[11px] uppercase tracking-wider outline-none transition-colors focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent",
        active ? "bg-ink text-surface" : "bg-surface text-ink hover:bg-ink/5",
      )}
    >
      {children}
    </button>
  );
}

function Cell({
  redacted,
  value,
  label,
  align,
}: {
  redacted: boolean;
  value: string;
  label: string;
  align?: "right";
}) {
  return (
    <span className={cn("relative inline-block overflow-hidden", align === "right" ? "justify-self-end text-right" : "truncate")}>
      <span className={cn("text-ink transition-opacity", redacted && "opacity-0")} aria-hidden={redacted}>
        {value}
      </span>
      {redacted ? <span className="sr-only">{label} redacted</span> : null}
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-[2px] left-0 bg-ink transition-[width] duration-300 ease-out motion-reduce:transition-none",
          redacted ? "w-full" : "w-0",
        )}
      />
    </span>
  );
}

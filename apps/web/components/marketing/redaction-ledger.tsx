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
      <div className="flex border-b-[3px] border-ink">
        <ToggleBtn active={mode === "public"} onClick={() => setMode("public")}>
          Public x402
        </ToggleBtn>
        <ToggleBtn active={mode === "obscura"} onClick={() => setMode("obscura")}>
          Obscura
        </ToggleBtn>
      </div>

      <div className="grid grid-cols-[1fr_1fr_auto] gap-3 px-4 py-2.5 font-mono text-[10px] uppercase tracking-wider text-muted">
        <span>From</span>
        <span>To</span>
        <span className="text-right">Amount</span>
      </div>

      <ul>
        {ROWS.map((row, i) => (
          <li
            key={i}
            className="grid grid-cols-[1fr_1fr_auto] items-center gap-3 border-t-[2px] border-ink px-4 py-3 font-mono text-[12px]"
          >
            <Cell redacted={redacted} label="sender">
              {row.from}
            </Cell>
            <span className="truncate text-ink">{row.to}</span>
            <Cell redacted={redacted} align="right" label="amount">
              {row.amt}
            </Cell>
          </li>
        ))}
      </ul>

      <p className="border-t-[3px] border-ink px-4 py-3 text-[12px] leading-relaxed text-muted">
        {redacted
          ? "Sender and amount are encrypted — observers see only that a payment happened."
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
        "flex-1 px-4 py-3 font-display text-xs uppercase tracking-wide outline-none transition-colors focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-signal",
        active ? "bg-ink text-surface" : "bg-surface text-ink hover:bg-ink/5",
      )}
    >
      {children}
    </button>
  );
}

function Cell({
  redacted,
  align,
  label,
  children,
}: {
  redacted: boolean;
  align?: "right";
  label: string;
  children: React.ReactNode;
}) {
  if (redacted) {
    return (
      <span
        aria-label={`${label} redacted`}
        className={cn(
          "inline-block h-[14px] w-full max-w-[110px] bg-ink align-middle",
          align === "right" && "ml-auto max-w-[56px]",
        )}
      />
    );
  }
  return (
    <span className={cn("truncate text-ink", align === "right" && "text-right")}>
      {children}
    </span>
  );
}

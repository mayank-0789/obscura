"use client";

import { Card } from "@/components/ui/card";
import { cn } from "@/components/ui/cn";

type RoleCardProps = {
  kicker: string;
  title: string;
  body: string;
  features: string[];
  onClick: () => void;
  isLoading?: boolean;
  disabled?: boolean;
};

export function RoleCard({
  kicker,
  title,
  body,
  features,
  onClick,
  isLoading = false,
  disabled = false,
}: RoleCardProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || isLoading}
      aria-busy={isLoading}
      className="group block h-full text-left outline-none focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-signal disabled:cursor-not-allowed disabled:opacity-60"
    >
      <Card
        className={cn(
          "flex h-full flex-col gap-4 p-6",
          !disabled && !isLoading && "brut-press",
          isLoading && "bg-hazard",
        )}
      >
        <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
          {kicker}
        </p>
        <h2 className="font-display text-xl uppercase leading-tight tracking-tight text-ink">
          {title}
        </h2>
        <p className="text-[14px] leading-relaxed text-muted">{body}</p>
        <ul className="space-y-2.5 pt-1 text-[13px] text-ink">
          {features.map((f) => (
            <li key={f} className="flex items-start gap-3">
              <span aria-hidden className="mt-2 h-[2px] w-3 shrink-0 bg-signal" />
              <span>{f}</span>
            </li>
          ))}
        </ul>
        <div className="mt-auto flex items-center gap-2 pt-4 font-mono text-[11px] uppercase tracking-wider text-signal">
          <span>{isLoading ? "Setting up…" : "Choose this path"}</span>
          <span aria-hidden>→</span>
        </div>
      </Card>
    </button>
  );
}

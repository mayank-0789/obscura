import type { ReactNode } from "react";
import { cn } from "./cn";

export type BadgeStatus =
  | "active"
  | "paused"
  | "cancelled"
  | "pending"
  | "confirmed"
  | "failed"
  | "uncertain";

const statuses: Record<BadgeStatus, string> = {
  active: "bg-confidential text-ink",
  confirmed: "bg-confidential text-ink",
  pending: "bg-hazard text-ink",
  paused: "bg-muted text-surface",
  cancelled: "bg-ink text-surface",
  failed: "bg-signal text-surface",
  uncertain:
    "bg-hazard text-ink [background-image:repeating-linear-gradient(45deg,transparent,transparent_5px,rgba(11,11,11,0.16)_5px,rgba(11,11,11,0.16)_10px)]",
};

export function Badge({
  status,
  className,
  children,
}: {
  status?: BadgeStatus;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 brut-border-thin px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider",
        status ? statuses[status] : "bg-surface text-ink",
        className,
      )}
    >
      {children}
    </span>
  );
}

import type { ReactNode } from "react";
import { cn } from "./cn";

export function Stamp({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-block -rotate-3 brut-border px-3 py-1 font-display text-sm uppercase tracking-wide text-signal",
        className,
      )}
    >
      {children}
    </span>
  );
}

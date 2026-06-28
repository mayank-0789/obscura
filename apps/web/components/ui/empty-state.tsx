import type { ReactNode } from "react";
import { cn } from "./cn";

export function EmptyState({
  title,
  description,
  icon,
  action,
  className,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 bg-surface brut-border px-6 py-12 text-center",
        className,
      )}
    >
      {icon ? <div className="text-ink">{icon}</div> : null}
      <h3 className="font-display text-lg uppercase tracking-wide text-ink">
        {title}
      </h3>
      {description ? (
        <p className="max-w-sm text-sm text-muted">{description}</p>
      ) : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

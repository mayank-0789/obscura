import { cn } from "./cn";
import { CopyButton } from "./copy-button";

export function CodeBlock({
  code,
  label,
  copy = true,
  className,
}: {
  code: string;
  label?: string;
  copy?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("bg-ink brut-border", className)}>
      {label || copy ? (
        <div className="flex items-center justify-between gap-3 border-b-[2px] border-paper/20 px-4 py-2">
          <span className="font-mono text-[11px] uppercase tracking-wider text-paper/60">
            {label}
          </span>
          {copy ? (
            <CopyButton
              value={code}
              className="min-h-0 border-paper/30 bg-transparent px-2 py-1 text-paper hover:bg-paper/10"
            />
          ) : null}
        </div>
      ) : null}
      <pre className="overflow-x-auto px-4 py-4">
        <code className="font-mono text-sm text-paper">{code}</code>
      </pre>
    </div>
  );
}

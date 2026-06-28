import { cn } from "@/components/ui/cn";

type CalloutProps = {
  kind?: "info" | "warn" | "tip";
  title?: string;
  children: React.ReactNode;
};

export function Callout({ kind = "info", title, children }: CalloutProps) {
  const warn = kind === "warn";
  return (
    <aside
      role="note"
      className={cn(
        "my-6 border border-l-2 border-border px-5 py-4",
        warn ? "border-l-signal" : "border-l-accent",
      )}
    >
      <div
        className={cn(
          "mb-2 flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider",
          warn ? "text-signal" : "text-accent",
        )}
      >
        <span aria-hidden className={cn("h-1.5 w-1.5", warn ? "bg-signal" : "bg-accent")} />
        {title ?? kind}
      </div>
      <div className="text-[14px] leading-relaxed text-muted">{children}</div>
    </aside>
  );
}

import { cn } from "./cn";

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        "animate-pulse bg-ink/10 motion-reduce:animate-none",
        className,
      )}
    />
  );
}

import { Button } from "./button";
import { cn } from "./cn";

export function ErrorState({
  message = "Something went wrong.",
  onRetry,
  retryLabel = "Retry",
  className,
}: {
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center justify-center gap-4 bg-surface brut-border px-6 py-12 text-center",
        className,
      )}
    >
      <p className="max-w-sm text-sm text-ink">{message}</p>
      {onRetry ? (
        <Button variant="signal" size="sm" onClick={onRetry}>
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}

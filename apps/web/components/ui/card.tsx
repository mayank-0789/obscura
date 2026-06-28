import type { HTMLAttributes } from "react";
import { cn } from "./cn";

export function Card({
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("bg-surface brut-border brut-shadow", className)} {...rest}>
      {children}
    </div>
  );
}

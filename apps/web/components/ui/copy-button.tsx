"use client";

import { useState } from "react";
import { toast } from "sonner";
import { cn } from "./cn";

export function CopyButton({
  value,
  label = "Copy",
  className,
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success("Copied to clipboard");
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Could not copy");
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      className={cn(
        "inline-flex min-h-[44px] items-center gap-2 brut-border-thin bg-surface px-3 font-mono text-xs uppercase tracking-wider text-ink outline-none hover:bg-ink/5 focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-accent",
        className,
      )}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

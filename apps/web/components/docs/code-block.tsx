"use client";

import { useState } from "react";
import { cn } from "@/components/ui/cn";

type CodeBlockProps = {
  children: string;
  lang?: string;
  filename?: string;
  noCopy?: boolean;
};

export function CodeBlock({
  children,
  lang = "ts",
  filename,
  noCopy = false,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(children);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // clipboard unavailable; silent no-op is fine here
    }
  };

  return (
    <figure className="my-8 border border-border bg-surface">
      <header className="flex items-center justify-between border-b border-border px-4 py-2.5">
        <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-wider text-muted">
          {filename ? (
            <>
              <span aria-hidden className="h-1.5 w-1.5 bg-accent" />
              <span className="normal-case tracking-normal text-ink">{filename}</span>
              <span aria-hidden>·</span>
            </>
          ) : null}
          <span>{lang}</span>
        </div>
        {!noCopy ? (
          <button
            type="button"
            onClick={handleCopy}
            aria-label="Copy code"
            className={cn(
              "font-mono text-[10px] uppercase tracking-wider transition-colors outline-none focus-visible:text-accent",
              copied ? "text-accent" : "text-muted hover:text-ink",
            )}
          >
            {copied ? "copied ✓" : "copy"}
          </button>
        ) : null}
      </header>
      <pre className="overflow-x-auto p-4 font-mono text-[12px] leading-relaxed text-ink sm:p-5 sm:text-[13px]">
        <code>{children}</code>
      </pre>
    </figure>
  );
}

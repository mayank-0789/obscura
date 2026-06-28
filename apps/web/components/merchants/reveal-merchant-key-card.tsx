"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Button } from "@/components/ui/button";

export function RevealMerchantKeyCard({
  label,
  plaintext,
  onDismiss,
}: {
  label: string | null;
  plaintext: string;
  onDismiss: () => void;
}) {
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  return (
    <Card className="border-signal" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-[3px] border-ink bg-signal px-4 py-2.5">
        <span className="font-display text-xs uppercase tracking-wide text-surface">
          New key generated
        </span>
        {label ? <span className="font-mono text-[11px] text-surface">{label}</span> : null}
      </div>
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2 overflow-x-auto bg-ink px-3 py-2.5">
          <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-paper">
            {plaintext}
          </code>
        </div>
        <p className="text-[12px] leading-relaxed text-muted">
          This is the only time you&apos;ll see the plaintext key. Obscura stores
          only a hash — lose it and you&apos;ll need to generate a new one.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <CopyButton value={plaintext} label="Copy key" />
          <label className="flex items-center gap-2 text-[12px] text-ink">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="h-4 w-4 accent-signal"
            />
            I&apos;ve saved this key
          </label>
          <Button variant="ghost" size="sm" onClick={onDismiss} disabled={!acknowledged} className="ml-auto">
            Dismiss
          </Button>
        </div>
      </div>
    </Card>
  );
}

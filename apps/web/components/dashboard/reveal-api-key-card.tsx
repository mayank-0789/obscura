"use client";

import { useEffect } from "react";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Button } from "@/components/ui/button";

type Props = {
  agentName: string;
  apiKey: string;
  onDismiss: () => void;
};

export function RevealApiKeyCard({ agentName, apiKey, onDismiss }: Props) {
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  return (
    <Card className="border-signal">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-[3px] border-ink bg-signal px-4 py-2.5">
        <span className="font-display text-xs uppercase tracking-wide text-surface">
          Save this key
        </span>
        <span className="font-mono text-[11px] text-surface">
          shown once — store it now
        </span>
      </div>
      <div className="flex flex-col gap-3 p-4">
        <p className="text-[13px] text-ink">
          API key for <span className="font-medium">{agentName}</span>. You
          won&apos;t be able to see it again.
        </p>
        <div className="flex items-center gap-2 overflow-x-auto bg-ink px-3 py-2.5">
          <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-paper">
            {apiKey}
          </code>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <CopyButton value={apiKey} label="Copy key" />
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      </div>
    </Card>
  );
}

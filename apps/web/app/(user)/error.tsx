"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

export default function UserSegmentError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[user-segment]", error);
  }, [error]);

  return (
    <main className="mx-auto max-w-xl px-6 py-24 text-center">
      <p className="font-mono text-xs uppercase tracking-wider text-signal">
        Something broke
      </p>
      <h1 className="mt-3 font-display text-2xl uppercase tracking-tight text-ink">
        We hit a rendering error
      </h1>
      <p className="mt-3 text-sm text-muted">
        This usually clears on retry. If it keeps happening, sign out and sign
        back in.
      </p>
      <div className="mt-8 flex items-center justify-center gap-3">
        <Button variant="accent" size="sm" onClick={reset}>
          Try again
        </Button>
        <Button as="a" href="/" variant="surface" size="sm">
          Go home
        </Button>
      </div>
    </main>
  );
}

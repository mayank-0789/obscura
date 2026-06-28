"use client";

import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";

export function MissingMerchantState() {
  return (
    <div className="mx-auto max-w-[720px] px-4 py-16 sm:px-8">
      <EmptyState
        title="No merchant account on this login"
        description="Register as a merchant to get an Obscura-managed payout wallet, a live earnings dashboard, and ready-to-paste SDK snippets."
        action={
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button as="a" href="/onboarding?upgrade=merchant" variant="accent">
              Register as merchant →
            </Button>
            <Button as="a" href="/" variant="ghost">
              Back home
            </Button>
          </div>
        }
      />
    </div>
  );
}

"use client";

import { env } from "@/lib/env";
import { SectionMarker } from "@/components/ui/section-marker";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Button } from "@/components/ui/button";

export function PayoutWalletCard({
  merchantEtaAddress,
  provisionedAt,
}: {
  merchantEtaAddress: string | null;
  provisionedAt: string | null;
}) {
  if (!merchantEtaAddress) {
    return (
      <section aria-labelledby="payout-wallet-heading">
        <div id="payout-wallet-heading">
          <SectionMarker index="00" label="Payout wallet" />
        </div>
        <Card className="mt-6 flex items-center gap-2 p-5 text-[14px] text-muted">
          <span aria-hidden className="h-2 w-2 animate-pulse bg-muted motion-reduce:animate-none" />
          Provisioning your Solana wallet…
        </Card>
      </section>
    );
  }

  const solscanUrl =
    env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta"
      ? `https://solscan.io/account/${merchantEtaAddress}`
      : `https://solscan.io/account/${merchantEtaAddress}?cluster=devnet`;

  return (
    <section aria-labelledby="payout-wallet-heading">
      <div id="payout-wallet-heading">
        <SectionMarker index="00" label="Payout wallet" />
      </div>
      <Card className="mt-6 flex flex-wrap items-start justify-between gap-4 p-5">
        <div className="min-w-0 flex-1">
          <p className="break-all font-mono text-[14px] text-ink sm:text-[15px]" title={merchantEtaAddress}>
            {merchantEtaAddress}
          </p>
          <p className="mt-3 font-mono text-[10px] uppercase tracking-wider text-muted">
            Provisioned{" "}
            {provisionedAt
              ? new Date(provisionedAt).toLocaleDateString(undefined, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                })
              : "—"}
          </p>
          <p className="mt-2 text-[12px] leading-relaxed text-muted">
            Paste this into your @obscura-app/merchant-sdk config.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <CopyButton value={merchantEtaAddress} label="Copy" />
          <Button as="a" href={solscanUrl} variant="ghost" size="sm">
            Solscan ↗
          </Button>
        </div>
      </Card>
    </section>
  );
}

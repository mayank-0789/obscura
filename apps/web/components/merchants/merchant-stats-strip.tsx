"use client";

import { formatUsdg, STABLECOIN_TICKER } from "@/lib/money-format";
import type { MerchantMeResponse } from "@/hooks/use-merchant";
import { SectionMarker } from "@/components/ui/section-marker";

type Props = {
  stats: MerchantMeResponse["stats"] | undefined;
};

export function MerchantStatsStrip({ stats }: Props) {
  const cells = [
    {
      value: stats?.totalEarnedUsdg == null ? "—" : `$${formatUsdg(stats.totalEarnedUsdg)}`,
      label: "Total earned",
      sub: STABLECOIN_TICKER,
    },
    {
      value: stats?.thisMonthEarnedUsdg == null ? "—" : `$${formatUsdg(stats.thisMonthEarnedUsdg)}`,
      label: "This month",
      sub: STABLECOIN_TICKER,
    },
    {
      value: stats?.callsCount == null ? "—" : stats.callsCount.toLocaleString("en-US"),
      label: "Paid calls",
      sub: "lifetime",
    },
    {
      value: stats?.uniquePayersCount == null ? "—" : stats.uniquePayersCount.toLocaleString("en-US"),
      label: "Unique payers",
      sub: "distinct agents",
    },
  ];

  return (
    <section>
      <SectionMarker index="01" label="Earnings" />
      <div className="mt-6 grid grid-cols-1 gap-px bg-ink brut-border sm:grid-cols-2 lg:grid-cols-4">
        {cells.map((c) => (
          <div key={c.label} className="bg-paper px-5 py-6">
            <div className="font-display text-[clamp(24px,4vw,32px)] tabular-nums leading-none text-ink">
              {c.value}
            </div>
            <p className="mt-4 text-[12.5px] text-ink">{c.label}</p>
            <p className="mt-2 font-mono text-[10px] uppercase tracking-wider text-muted">
              {c.sub}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

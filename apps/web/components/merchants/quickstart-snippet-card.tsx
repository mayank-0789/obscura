"use client";

import { env } from "@/lib/env";
import { SectionMarker } from "@/components/ui/section-marker";
import { CodeBlock } from "@/components/ui/code-block";
import { Button } from "@/components/ui/button";
import { useMerchantApis } from "@/hooks/use-merchant-apis";
import { formatUsdg } from "@/lib/money-format";

// The API catalog is not read by the charging path — the SDK charges whatever the
// merchant passes to pay.charge(). Rather than add a runtime lookup (which would
// put an Obscura round-trip in front of every 402 and couple merchants to our
// uptime), the catalog drives the code they paste. Prices set here therefore DO
// reach production, at copy time rather than request time, with no extra hop.

export function QuickstartSnippetCard({
  merchantEtaAddress,
}: {
  merchantEtaAddress: string | null;
}) {
  const apis = useMerchantApis();
  const network =
    env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" ? "solana" : "solana-devnet";
  const etaDisplay = merchantEtaAddress ?? "<your-merchant-eta-address>";

  const active = (apis.data?.apis ?? []).filter((a) => a.status === "active");
  const routes =
    active.length > 0
      ? active
          .map(
            (a) => `app.get(
  "${a.endpoint}",
  pay.charge({ amount: "${a.defaultPriceUsdg}" }),  // $${formatUsdg(a.defaultPriceUsdg)} per call
  (req, res) => res.json({ ok: true }),
);`,
          )
          .join("\n\n")
      : `app.get(
  "/article/:id",
  pay.charge({ amount: "10000" }),  // $0.01 per call
  (req, res) => res.json({ id: req.params.id, body: "…" }),
);`;

  const snippet = `import express from "express";
import { obscura } from "@obscura-app/merchant-sdk";

const pay = obscura({
  merchantEtaAddress: "${etaDisplay}",
  network: "${network}",
});

const app = express();

${routes}

app.listen(3001);`;

  return (
    <section aria-labelledby="quickstart-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div id="quickstart-heading">
          <SectionMarker index="03" label="Quick integration" />
        </div>
        <Button
          as="a"
          href="/docs/merchants/quickstart"
          target="_blank"
          rel="noopener noreferrer"
          variant="ghost"
          size="sm"
        >
          Open quickstart ↗
        </Button>
      </div>
      <div className="mt-6">
        <CodeBlock label="merchant.ts" code={snippet} />
      </div>
    </section>
  );
}

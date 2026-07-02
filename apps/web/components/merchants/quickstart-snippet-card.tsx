"use client";

import { env } from "@/lib/env";
import { SectionMarker } from "@/components/ui/section-marker";
import { CodeBlock } from "@/components/ui/code-block";
import { Button } from "@/components/ui/button";

export function QuickstartSnippetCard({
  merchantEtaAddress,
}: {
  merchantEtaAddress: string | null;
}) {
  const network =
    env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" ? "solana" : "solana-devnet";
  const etaDisplay = merchantEtaAddress ?? "<your-merchant-eta-address>";

  const snippet = `import express from "express";
import { obscura } from "@obscura-app/merchant-sdk";

const pay = obscura({
  merchantEtaAddress: "${etaDisplay}",
  network: "${network}",
});

const app = express();

app.get(
  "/article/:id",
  pay.charge({ amount: "10000" }),  // $0.01 USDC per call
  (req, res) => res.json({ id: req.params.id, body: "…" }),
);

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

import { env } from "@/lib/env";
import { SectionMarker } from "@/components/ui/section-marker";
import { MarketingNav } from "@/components/marketing/nav";
import { MarketingFooter } from "@/components/marketing/footer";
import { DemoClient } from "./demo-client";

export const dynamic = "force-dynamic";

export default function DemoPage() {
  const configured = Boolean(env.DEMO_AGENT_API_KEY && env.DEMO_MERCHANT_URL);
  return (
    <div className="min-h-screen bg-paper text-ink">
      <MarketingNav />

      <main className="mx-auto max-w-[1280px] px-4 py-12 sm:px-6 lg:px-10 lg:py-16">
        <header className="mb-10 max-w-3xl">
          <SectionMarker label="Live demo · Solana devnet" />
          <h1 className="mt-7 font-display text-[clamp(28px,6vw,56px)] uppercase leading-[1.02] tracking-tight text-ink">
            Watch an agent pay a paywalled API —{" "}
            <span className="text-accent">without revealing</span> the amount or
            recipient.
          </h1>
          <p className="mt-5 max-w-[62ch] text-[14px] leading-relaxed text-muted sm:text-[15px]">
            Each click triggers a real on-chain payment through the mixer. The
            agent debits its encrypted balance and drops a note for the merchant
            — the payer↔payee link is broken and the amount stays encrypted.
          </p>
        </header>

        <DemoClient configured={configured} />
      </main>

      <MarketingFooter />
    </div>
  );
}

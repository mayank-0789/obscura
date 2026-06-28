import Link from "next/link";
import { Sparkline } from "@/components/ui/sparkline";
import { SectionMarker } from "@/components/ui/section-marker";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { MarketingNav } from "@/components/marketing/nav";
import { MarketingFooter } from "@/components/marketing/footer";
import { ConnectCta } from "@/components/marketing/connect-cta";
import { RedactionLedger } from "@/components/marketing/redaction-ledger";

export default function HomePage() {
  return (
    <div className="min-h-screen bg-paper text-ink">
      <MarketingNav />
      <Hero />
      <Numbers />
      <TwoSDKs />
      <Merchants />
      <Stack />
      <FAQSection />
      <CTA />
      <MarketingFooter />
    </div>
  );
}

function Hero() {
  return (
    <section className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-10">
      <div className="grid grid-cols-12 gap-8 pt-12 pb-12 sm:pt-16 md:pt-20 md:pb-16">
        <div className="col-span-12 md:col-span-7">
          <SectionMarker index="00" label="Confidential payments · live on devnet" />
          <h1 className="mt-8 font-display text-[clamp(40px,9vw,88px)] uppercase leading-[0.95] tracking-tight text-ink">
            Confidential
            <br />
            pay-per-call
            <br />
            <span className="text-muted">for AI agents.</span>
          </h1>
          <p className="mt-8 max-w-[54ch] text-[15px] leading-relaxed text-muted sm:text-base">
            x402 with the public spend graph removed. Agents pay merchants per
            API call from encrypted balances; the on-chain link between sender
            and receiver is broken via the mixer commitment tree.
          </p>
          <div className="mt-10 flex flex-wrap items-center gap-4">
            <ConnectCta variant="haz" />
            <Button as="a" href="/demo" variant="surface">
              Live demo →
            </Button>
            <span className="hidden font-mono text-[12px] text-muted sm:inline">
              npm i @obscura-app/sdk
            </span>
          </div>
        </div>

        <aside className="col-span-12 md:col-span-5 md:pt-2">
          <p className="mb-3 font-mono text-[10px] uppercase tracking-wider text-muted">
            Fig. 1 · the same three payments
          </p>
          <RedactionLedger />
        </aside>
      </div>

      <div className="grid grid-cols-12 gap-x-4 gap-y-3 border-y-[3px] border-ink py-6 font-mono text-[11px] uppercase tracking-wider text-muted">
        {[
          ["01", "the market"],
          ["02", "two sdks"],
          ["03", "for merchants"],
          ["04", "stack"],
          ["05", "faq"],
          ["06", "ship"],
        ].map(([n, l]) => (
          <div key={n} className="col-span-6 sm:col-span-4 md:col-span-2">
            <span className="text-signal">{n}</span> &nbsp;{l}
          </div>
        ))}
      </div>
    </section>
  );
}

const FIGURES = [
  { value: "$1.7T", label: "Agentic commerce volume projected for 2030", source: "McKinsey · Accenture", spark: [4, 5, 6, 8, 11, 14, 17, 22, 28, 35, 44, 55] },
  { value: "35M+", label: "x402 transactions already settled on Solana", source: "since Summer 2025", spark: [1, 2, 2, 3, 5, 7, 11, 14, 19, 24, 30, 35] },
  { value: "46%", label: "of YC Spring 2025 were AI agent companies", source: "Y Combinator", spark: [12, 18, 22, 28, 30, 33, 36, 38, 41, 43, 45, 46] },
  { value: "$1", label: "minimum deposit to ship your first agent", source: "Obscura", spark: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] },
];

function Numbers() {
  return (
    <section className="mx-auto max-w-[1280px] px-4 py-16 sm:px-6 sm:py-20 lg:px-10 lg:py-24">
      <SectionMarker index="01" label="The market, now" />
      <h2 className="mt-8 max-w-[26ch] font-display text-[clamp(28px,5vw,48px)] uppercase leading-[1.02] tracking-tight">
        Agent commerce isn&apos;t theoretical.
      </h2>
      <p className="mt-4 max-w-[56ch] text-[15px] leading-relaxed text-muted">
        It&apos;s already happening. Obscura is the rail between USDC deposits
        and the agents that transact on Solana — confidentially.
      </p>

      <div className="mt-12 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {FIGURES.map((f, i) => (
          <Card key={i} className="p-5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
              fig. 1.{i + 1}
            </div>
            <div className="mt-3 font-display text-[clamp(32px,5vw,44px)] tabular-nums leading-none text-ink">
              {f.value}
            </div>
            <div className="mt-4">
              <Sparkline values={f.spark} width={120} height={28} accent />
            </div>
            <p className="mt-4 text-[13px] leading-snug text-ink">{f.label}</p>
            <p className="mt-2 font-mono text-[10px] uppercase tracking-wider text-muted">
              {f.source}
            </p>
          </Card>
        ))}
      </div>
    </section>
  );
}

function TwoSDKs() {
  return (
    <section className="border-t-[3px] border-ink">
      <div className="mx-auto max-w-[1280px] px-4 py-16 sm:px-6 sm:py-20 lg:px-10 lg:py-24">
        <div className="grid grid-cols-12 gap-8">
          <div className="col-span-12 md:col-span-4">
            <SectionMarker index="02" label="Two sides of the rail" />
            <h2 className="mt-8 font-display text-[clamp(28px,5vw,48px)] uppercase leading-[1.02] tracking-tight">
              Two SDKs.
              <br />
              <span className="text-muted">One rail.</span>
            </h2>
          </div>
          <div className="col-span-12 grid grid-cols-1 gap-4 md:col-span-8 md:grid-cols-2">
            <SDKColumn
              tag="for agents"
              title="@obscura-app/sdk"
              blurb="Wrap fetch. Get an encrypted spending account. The SDK handles the 402 dance."
              bullets={[
                "Per-agent monthly cap, enforced at sign time",
                "No wallet code, no signer, no retry logic",
                "Errors carry typed codes (over_cap, insufficient_funds…)",
              ]}
              accent
            />
            <SDKColumn
              tag="for merchants"
              title="@obscura-app/merchant-sdk"
              blurb="One Express middleware. Issue 402, verify the umbra-mixer-v1 envelope on-chain, settle to your encrypted balance."
              bullets={[
                "No facilitator dependency",
                "Verifies queueSignature, payTo, mint, replay window",
                "Encrypted balance only you can decrypt",
              ]}
              ctaHref="/#merchants"
              cta="For API providers →"
            />
          </div>
        </div>
      </div>
    </section>
  );
}

function SDKColumn({
  tag,
  title,
  blurb,
  bullets,
  cta,
  ctaHref,
  accent = false,
}: {
  tag: string;
  title: string;
  blurb: string;
  bullets: string[];
  cta?: string;
  ctaHref?: string;
  accent?: boolean;
}) {
  return (
    <Card className="flex flex-col p-5 sm:p-6">
      <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider">
        <span className={accent ? "h-2 w-2 bg-signal" : "h-2 w-2 bg-ink"} aria-hidden />
        <span className="text-muted">{tag}</span>
      </div>
      <h3 className="mt-5 font-mono text-lg text-ink">{title}</h3>
      <p className="mt-3 text-[13.5px] leading-relaxed text-muted">{blurb}</p>
      <ul className="mt-6 space-y-3 text-[13px] leading-snug text-ink">
        {bullets.map((b, i) => (
          <li key={i} className="flex gap-3">
            <span className={accent ? "mt-2 h-[2px] w-3 shrink-0 bg-signal" : "mt-2 h-[2px] w-3 shrink-0 bg-ink"} />
            <span>{b}</span>
          </li>
        ))}
      </ul>
      <div className="mt-auto pt-8">
        {accent ? (
          <ConnectCta variant="signal" size="sm" />
        ) : ctaHref ? (
          <Button as="a" href={ctaHref} variant="surface" size="sm">
            {cta}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

const STEPS = [
  { tag: "register", title: "Connect endpoints.", blurb: "Sign up, register the routes you want to monetize, set a price per call." },
  { tag: "wrap", title: "Drop in the middleware.", blurb: "One line in your Express, Fastify, or Hono app — agents pay per call before your handler runs." },
  { tag: "earn", title: "Watch USDC accrue.", blurb: "Payments land in your encrypted balance per request. Cash out to your Solana wallet anytime." },
];

function Merchants() {
  return (
    <section id="merchants" className="border-t-[3px] border-ink bg-ink text-paper">
      <div className="mx-auto max-w-[1280px] px-4 py-16 sm:px-6 sm:py-20 lg:px-10 lg:py-24">
        <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-wider">
          <span className="text-hazard">03</span>
          <span aria-hidden className="h-[2px] w-8 bg-paper" />
          <span className="text-paper/60">For API providers</span>
        </div>
        <h2 className="mt-8 max-w-[20ch] font-display text-[clamp(28px,5vw,48px)] uppercase leading-[1.02] tracking-tight text-paper">
          Earn USDC per request.
        </h2>
        <p className="mt-4 max-w-[56ch] text-[15px] leading-relaxed text-paper/70">
          Drop one line of middleware into your server. Agents pay per call before
          your handler runs — settled on-chain in encrypted balances, cashable to
          your Solana wallet anytime.
        </p>

        <div className="mt-12 grid grid-cols-1 gap-4 md:grid-cols-3">
          {STEPS.map((s, i) => (
            <div key={i} className="bg-surface p-5 text-ink brut-border">
              <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider">
                <span className="text-signal">0{i + 1}</span>
                <span className="text-muted">{s.tag}</span>
              </div>
              <h3 className="mt-4 font-display text-lg uppercase tracking-tight">{s.title}</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-muted">{s.blurb}</p>
            </div>
          ))}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="bg-surface p-5 text-ink brut-border">
            <div className="font-mono text-[10px] uppercase tracking-wider text-muted">Card rails</div>
            <div className="mt-3 font-display text-2xl uppercase tracking-tight">$0.02 → $0.31 fees</div>
            <p className="mt-2 text-[13px] leading-relaxed text-muted">
              4% + $0.30 per charge. The floor is $0.31 before you break even —
              micropayments don&apos;t work.
            </p>
            <span className="mt-4 inline-block bg-signal px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider text-surface brut-border-thin">
              you lose money
            </span>
          </div>
          <div className="bg-surface p-5 text-ink brut-border">
            <div className="font-mono text-[10px] uppercase tracking-wider text-muted">Obscura</div>
            <div className="mt-3 font-display text-2xl uppercase tracking-tight">$0.02 → $0.0001 fees</div>
            <p className="mt-2 text-[13px] leading-relaxed text-muted">
              Solana settlement + 0% platform fee in beta. Verification is one RPC
              call your server makes — no third party in the loop.
            </p>
            <span className="mt-4 inline-block bg-confidential px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider text-ink brut-border-thin">
              99.5% lands
            </span>
          </div>
        </div>

        <div className="mt-10">
          <ConnectCta variant="haz" />
        </div>
      </div>
    </section>
  );
}

const STACK = [
  ["solana", "L1 settlement"],
  ["mixer", "encrypted balances + commitments"],
  ["arcium", "MPC compute"],
  ["helius", "RPC"],
  ["x402", "HTTP micropayments"],
  ["siws", "wallet sign-in"],
];

function Stack() {
  return (
    <section className="border-t-[3px] border-ink">
      <div className="mx-auto max-w-[1280px] px-4 py-16 sm:px-6 sm:py-20 lg:px-10">
        <SectionMarker index="04" label="Built on" />
        <div className="mt-10 grid grid-cols-1 gap-px bg-ink sm:grid-cols-2 lg:grid-cols-3">
          {STACK.map(([name, role], i) => (
            <div key={name} className="bg-paper px-4 py-6">
              <div className="font-mono text-[10px] uppercase tracking-wider text-signal">
                0{i + 1}
              </div>
              <div className="mt-3 font-display text-xl uppercase tracking-tight text-ink">
                {name}
              </div>
              <div className="mt-1 text-[13px] text-muted">{role}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const FAQ_ITEMS = [
  {
    q: "How do I fund an agent?",
    a: "You sign in with a Solana wallet, then send USDC straight to the agent's deposit address — it's swept into the agent's private balance automatically. Each agent's account is server-derived; there's no seed phrase to manage.",
  },
  {
    q: "Who controls the money?",
    a: "The operator (custodial in beta). Each agent's keypair is HMAC-derived server-side from a master seed and never leaves the backend. Every outgoing transfer runs through a spend-cap check before signing.",
  },
  {
    q: "What happens at the monthly cap?",
    a: "The signer rejects further transactions with a clean 402 back to the agent and the operator gets a dashboard alert. Caps are enforced off-chain in beta; a later version moves them into an Anchor program for trustless enforcement.",
  },
  {
    q: "What does it cost?",
    a: "Free during beta. Production pricing is a small fee at the deposit and cash-out boundaries — no FX, no fiat leg. Merchants receive USDC minus Solana network fees.",
  },
];

function FAQSection() {
  return (
    <section className="border-t-[3px] border-ink">
      <div className="mx-auto max-w-[1280px] px-4 py-16 sm:px-6 sm:py-20 lg:px-10 lg:py-24">
        <div className="grid grid-cols-12 gap-8">
          <div className="col-span-12 md:col-span-4">
            <SectionMarker index="05" label="FAQ" />
            <h2 className="mt-8 font-display text-[clamp(26px,5vw,44px)] uppercase leading-[1.02] tracking-tight">
              Questions, in order.
            </h2>
          </div>
          <div className="col-span-12 md:col-span-8">
            <div className="brut-border bg-surface">
              {FAQ_ITEMS.map((item, i) => (
                <details
                  key={i}
                  className="group border-b-[2px] border-ink last:border-b-0"
                >
                  <summary className="flex cursor-pointer list-none items-baseline gap-4 px-4 py-4 outline-none focus-visible:bg-hazard">
                    <span className="font-mono text-[12px] tabular-nums text-signal">
                      0{i + 1}
                    </span>
                    <span className="flex-1 text-[15px] font-medium text-ink">{item.q}</span>
                    <span className="font-mono text-base text-ink">
                      <span className="group-open:hidden">+</span>
                      <span className="hidden group-open:inline">−</span>
                    </span>
                  </summary>
                  <p className="px-4 pb-5 pl-12 text-[14px] leading-relaxed text-muted">
                    {item.a}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function CTA() {
  return (
    <section className="border-t-[3px] border-ink">
      <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 sm:py-24 lg:px-10 lg:py-32">
        <div className="grid grid-cols-12 gap-8">
          <div className="col-span-12 md:col-span-7">
            <SectionMarker index="06" label="Ship" />
            <h2 className="mt-8 font-display text-[clamp(36px,8vw,80px)] uppercase leading-[0.98] tracking-tight">
              Ship your agent
              <br />
              <span className="text-muted">this weekend.</span>
            </h2>
            <p className="mt-6 max-w-[42ch] text-[15px] leading-relaxed text-muted">
              Free during beta. Live in two minutes. The demo costs less than a chai.
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-4">
              <ConnectCta variant="haz" />
              <Button as="a" href="/#merchants" variant="surface">
                For API providers →
              </Button>
            </div>
          </div>
          <aside className="col-span-12 md:col-span-5 md:pt-2">
            <CodeBlock
              label="the entire integration"
              copy={false}
              code={`$ npm i @obscura-app/sdk
$ export OBSCURA_KEY=sk_...

const agent = new Obscura({ apiKey });
await agent.fetch(url);`}
            />
          </aside>
        </div>
      </div>
    </section>
  );
}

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
      <div className="grid grid-cols-12 items-center gap-x-0 gap-y-10 md:gap-x-10 pt-16 pb-16 md:pt-24 md:pb-24">
        <div className="col-span-12 min-w-0 md:col-span-7">
          <SectionMarker label="Confidential x402 · live on devnet" />
          <h1 className="mt-7 font-display text-[clamp(38px,8vw,80px)] uppercase leading-[0.98] tracking-tight text-ink">
            Agent payments,
            <br />
            <span className="box-decoration-clone bg-ink px-3 text-paper">redacted</span>{" "}
            by default.
          </h1>
          <p className="mt-7 max-w-[48ch] text-[15px] leading-relaxed text-muted sm:text-base">
            x402 pay-per-call on Solana. Your agents pay merchants per API call —
            the amount and the agent↔merchant link never touch the public ledger.
          </p>
          <div className="mt-9 flex flex-wrap items-center gap-4">
            <ConnectCta />
            <Button as="a" href="/demo" variant="ghost">
              Live demo →
            </Button>
          </div>
          <p className="mt-6 font-mono text-[12px] text-muted">npm i @obscura-app/sdk</p>
        </div>

        <aside className="col-span-12 min-w-0 md:col-span-5">
          <RedactionLedger />
        </aside>
      </div>
    </section>
  );
}

const FIGURES = [
  { value: "$1.7T", label: "Agentic commerce projected for 2030", source: "McKinsey · Accenture" },
  { value: "35M+", label: "x402 transactions settled on Solana", source: "since 2025" },
  { value: "46%", label: "of YC Spring 2025 were AI agents", source: "Y Combinator" },
  { value: "$1", label: "to ship your first agent", source: "Obscura" },
];

function Numbers() {
  return (
    <section className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 lg:px-10 lg:py-28">
      <SectionMarker label="The market" />
      <h2 className="mt-6 max-w-[22ch] font-display text-[clamp(28px,5vw,46px)] uppercase leading-[1.02] tracking-tight">
        Agent commerce isn&apos;t theoretical.
      </h2>
      <p className="mt-4 max-w-[52ch] text-[15px] leading-relaxed text-muted">
        It&apos;s already happening — Obscura is the private rail between USDC and
        the agents transacting on Solana.
      </p>

      <div className="mt-12 grid grid-cols-1 gap-px bg-ink brut-border sm:grid-cols-2 lg:grid-cols-4">
        {FIGURES.map((f) => (
          <div key={f.value} className="bg-surface px-6 py-7">
            <div className="font-display text-[clamp(32px,5vw,44px)] tabular-nums leading-none text-ink">
              {f.value}
            </div>
            <p className="mt-4 text-[13px] leading-snug text-ink">{f.label}</p>
            <p className="mt-2 font-mono text-[10px] uppercase tracking-wider text-muted">
              {f.source}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

function TwoSDKs() {
  return (
    <section className="border-t-[3px] border-ink">
      <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 lg:px-10 lg:py-28">
        <div className="grid grid-cols-12 gap-x-0 gap-y-10 md:gap-x-10">
          <div className="col-span-12 md:col-span-4">
            <SectionMarker label="Two sides of the rail" />
            <h2 className="mt-6 font-display text-[clamp(28px,5vw,46px)] uppercase leading-[1.02] tracking-tight">
              Two SDKs.
              <br />
              <span className="text-accent">One rail.</span>
            </h2>
          </div>
          <div className="col-span-12 grid grid-cols-1 gap-5 md:col-span-8 md:grid-cols-2">
            <SDKColumn
              tag="for agents"
              title="@obscura-app/sdk"
              blurb="Wrap fetch. Get an encrypted spending account. The SDK handles the 402 dance."
              bullets={[
                "Per-agent monthly cap, enforced at sign time",
                "No wallet code, no signer, no retry logic",
                "Typed error codes (over_cap, insufficient_funds…)",
              ]}
              cta={<ConnectCta variant="ink" size="sm" />}
            />
            <SDKColumn
              tag="for merchants"
              title="@obscura-app/merchant-sdk"
              blurb="One Express middleware. Issue a 402, verify the payment on-chain, settle to your encrypted balance."
              bullets={[
                "No facilitator dependency",
                "Verifies signature, recipient, mint, replay window",
                "Encrypted balance only you can decrypt",
              ]}
              cta={
                <Button as="a" href="/#merchants" variant="surface" size="sm">
                  For API providers →
                </Button>
              }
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
}: {
  tag: string;
  title: string;
  blurb: string;
  bullets: string[];
  cta: React.ReactNode;
}) {
  return (
    <Card className="flex flex-col p-6">
      <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider">
        <span className="h-2 w-2 bg-accent" aria-hidden />
        <span className="text-muted">{tag}</span>
      </div>
      <h3 className="mt-5 font-mono text-lg text-ink">{title}</h3>
      <p className="mt-3 text-[13.5px] leading-relaxed text-muted">{blurb}</p>
      <ul className="mt-6 space-y-3 text-[13px] leading-snug text-ink">
        {bullets.map((b) => (
          <li key={b} className="flex gap-3">
            <span className="mt-2 h-[2px] w-3 shrink-0 bg-accent" aria-hidden />
            <span>{b}</span>
          </li>
        ))}
      </ul>
      <div className="mt-auto pt-8">{cta}</div>
    </Card>
  );
}

const STEPS = [
  { tag: "register", title: "Connect endpoints.", blurb: "Register the routes you want to monetize and set a price per call." },
  { tag: "wrap", title: "Drop in the middleware.", blurb: "One line in your Express, Fastify, or Hono app — agents pay before your handler runs." },
  { tag: "earn", title: "Watch USDC accrue.", blurb: "Payments land in your encrypted balance. Cash out to your Solana wallet anytime." },
];

function Merchants() {
  return (
    <section id="merchants" className="scroll-mt-14 border-t-[3px] border-ink bg-ink text-paper">
      <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 lg:px-10 lg:py-28">
        <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-paper/60">
          <span aria-hidden className="h-2 w-2 bg-accent" />
          For API providers
        </div>
        <h2 className="mt-6 max-w-[18ch] font-display text-[clamp(28px,5vw,46px)] uppercase leading-[1.02] tracking-tight text-paper">
          Earn USDC per request.
        </h2>
        <p className="mt-4 max-w-[54ch] text-[15px] leading-relaxed text-paper/70">
          Drop one line of middleware into your server. Settled on-chain in
          encrypted balances, cashable to your Solana wallet anytime.
        </p>

        <div className="mt-12 grid grid-cols-1 gap-5 md:grid-cols-3">
          {STEPS.map((s) => (
            <div key={s.tag} className="bg-surface p-6 text-ink brut-border">
              <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
                {s.tag}
              </div>
              <h3 className="mt-3 font-display text-lg uppercase tracking-tight">{s.title}</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-muted">{s.blurb}</p>
            </div>
          ))}
        </div>

        <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-2">
          <div className="bg-surface p-6 text-ink brut-border">
            <div className="font-mono text-[10px] uppercase tracking-wider text-muted">Card rails</div>
            <div className="mt-3 font-display text-2xl uppercase tracking-tight">$0.02 → $0.31 fees</div>
            <p className="mt-2 text-[13px] leading-relaxed text-muted">
              4% + $0.30 per charge — the floor is $0.31 before you break even.
              Micropayments don&apos;t work.
            </p>
            <span className="mt-4 inline-block bg-signal px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider text-surface brut-border-thin">
              you lose money
            </span>
          </div>
          <div className="bg-surface p-6 text-ink brut-border">
            <div className="font-mono text-[10px] uppercase tracking-wider text-muted">Obscura</div>
            <div className="mt-3 font-display text-2xl uppercase tracking-tight">$0.02 → $0.0001 fees</div>
            <p className="mt-2 text-[13px] leading-relaxed text-muted">
              Solana settlement + 0% platform fee in beta. Verification is one RPC
              call your server makes — no third party.
            </p>
            <span className="mt-4 inline-block bg-confidential px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider text-ink brut-border-thin">
              99.5% lands
            </span>
          </div>
        </div>

        <div className="mt-10">
          <ConnectCta />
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
      <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 lg:px-10">
        <SectionMarker label="Built on" />
        <div className="mt-10 grid grid-cols-1 gap-px bg-ink brut-border sm:grid-cols-2 lg:grid-cols-3">
          {STACK.map(([name, role]) => (
            <div key={name} className="bg-paper px-6 py-7">
              <div className="font-display text-xl uppercase tracking-tight text-ink">{name}</div>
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
    a: "Sign in with a Solana wallet, then send USDC to the agent's deposit address — it's swept into the agent's private balance automatically. Each agent's account is server-derived; no seed phrase to manage.",
  },
  {
    q: "Who controls the money?",
    a: "The operator (custodial in beta). Each agent's keypair is HMAC-derived server-side from a master seed and never leaves the backend. Every transfer runs through a spend-cap check before signing.",
  },
  {
    q: "What happens at the monthly cap?",
    a: "The signer rejects further transactions with a clean 402 and the operator gets an alert. Caps are enforced off-chain in beta; a later version moves them into an Anchor program for trustless enforcement.",
  },
  {
    q: "What does it cost?",
    a: "Free during beta. Production pricing is a small fee at the deposit and cash-out boundaries — no FX, no fiat leg. Merchants receive USDC minus Solana network fees.",
  },
];

function FAQSection() {
  return (
    <section className="border-t-[3px] border-ink">
      <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 lg:px-10 lg:py-28">
        <div className="grid grid-cols-12 gap-x-0 gap-y-10 md:gap-x-10">
          <div className="col-span-12 md:col-span-4">
            <SectionMarker label="FAQ" />
            <h2 className="mt-6 font-display text-[clamp(26px,5vw,42px)] uppercase leading-[1.02] tracking-tight">
              Questions, in order.
            </h2>
          </div>
          <div className="col-span-12 md:col-span-8">
            <div className="brut-border bg-surface">
              {FAQ_ITEMS.map((item) => (
                <details key={item.q} className="group border-b-[2px] border-ink last:border-b-0">
                  <summary className="flex cursor-pointer list-none items-center gap-4 px-5 py-4 outline-none focus-visible:bg-ink/5">
                    <span className="flex-1 text-[15px] font-medium text-ink">{item.q}</span>
                    <span className="font-mono text-lg text-accent">
                      <span className="group-open:hidden">+</span>
                      <span className="hidden group-open:inline">−</span>
                    </span>
                  </summary>
                  <p className="px-5 pb-5 text-[14px] leading-relaxed text-muted">{item.a}</p>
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
      <div className="mx-auto max-w-[1280px] px-4 py-24 sm:px-6 lg:px-10 lg:py-32">
        <div className="grid grid-cols-12 items-center gap-x-0 gap-y-10 md:gap-x-10">
          <div className="col-span-12 min-w-0 md:col-span-7">
            <SectionMarker label="Ship" />
            <h2 className="mt-6 font-display text-[clamp(36px,8vw,76px)] uppercase leading-[0.98] tracking-tight">
              Ship your agent
              <br />
              <span className="text-accent">this weekend.</span>
            </h2>
            <p className="mt-6 max-w-[40ch] text-[15px] leading-relaxed text-muted">
              Free during beta. Live in two minutes.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-4">
              <ConnectCta />
              <Button as="a" href="/#merchants" variant="ghost">
                For API providers →
              </Button>
            </div>
          </div>
          <aside className="col-span-12 min-w-0 md:col-span-5">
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

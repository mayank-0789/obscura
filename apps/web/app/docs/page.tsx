import Link from "next/link";
import { SectionMarker } from "@/components/ui/section-marker";

export default function DocsIndexPage() {
  return (
    <article className="mx-auto max-w-[760px]">
      <SectionMarker label="Obscura docs" />

      <h1 className="mt-8 text-[clamp(34px,5vw,52px)] font-semibold leading-[1.05] tracking-tight text-ink">
        Build with the rail,{" "}
        <span className="text-muted">on either side.</span>
      </h1>

      <p className="mt-7 max-w-[64ch] text-[15.5px] leading-relaxed text-ink/80">
        Obscura turns stablecoin settlement on Solana into a single HTTP call.
        Your agent <code className="font-mono text-ink">fetch()</code>s a paid API
        and the payment handshake happens automatically — no wallets in your
        agent code, no crypto knowledge required.
      </p>

      <section className="mt-12 grid grid-cols-1 gap-4 md:grid-cols-2">
        <QuickstartCard
          tag="for agents"
          title="Ship an agent that pays for APIs."
          body="Install @obscura-app/sdk, drop in your agent's API key, point fetch at a paid endpoint. Obscura handles signing, spend caps, and retries."
          href="/docs/agents/quickstart"
          cta="Agent quickstart"
        />
        <QuickstartCard
          tag="for merchants"
          title="Monetize any route in one line."
          body="Install @obscura-app/merchant-sdk, wrap an Express route with the middleware. It returns x402 challenges and verifies confidential payments on-chain."
          href="/docs/merchants/quickstart"
          cta="Merchant quickstart"
        />
      </section>

      <section className="mt-16 border-t border-border pt-10">
        <SectionMarker label="What you'll need" />
        <ul className="mt-6 space-y-4 text-[14.5px] leading-relaxed text-ink/80">
          <Bullet>
            <strong className="font-semibold text-ink">Node 18 or later.</strong>{" "}
            Both SDKs target modern Node + edge runtimes.
          </Bullet>
          <Bullet>
            <strong className="font-semibold text-ink">An Obscura account.</strong>{" "}
            <Link href="/onboarding" className="text-accent underline decoration-accent/40 underline-offset-4">
              Sign in
            </Link>{" "}
            with your Solana wallet and pick a role. Your login wallet proves
            identity — Obscura holds the spend keypair on the server.
          </Bullet>
          <Bullet>
            <strong className="font-semibold text-ink">No crypto tooling.</strong>{" "}
            No seed phrase. Fund agents by sending USDC to their deposit address;
            merchants cash out to their own Solana wallet.
          </Bullet>
        </ul>
      </section>

      <section className="mt-16 border-t border-border pt-10">
        <SectionMarker label="Where things live" />
        <div className="mt-8 grid grid-cols-1 gap-px border border-border sm:grid-cols-2">
          <div className="bg-surface px-5 py-7">
            <div className="font-mono text-[10px] uppercase tracking-wider text-muted">GitHub</div>
            <a
              href="https://github.com/mayank-0789/obscura"
              className="mt-3 block font-mono text-[14px] text-ink hover:text-accent"
            >
              github.com/mayank-0789/obscura ↗
            </a>
            <p className="mt-3 text-[13px] leading-snug text-muted">
              Monorepo. SDKs live under <code className="font-mono text-ink">packages/</code>.
            </p>
          </div>
          <div className="bg-surface px-5 py-7">
            <div className="font-mono text-[10px] uppercase tracking-wider text-muted">Dashboard</div>
            <Link href="/dashboard" className="mt-3 block font-mono text-[14px] text-ink hover:text-accent">
              /dashboard
            </Link>
            <p className="mt-3 text-[13px] leading-snug text-muted">
              Create agents, fund them, grab API keys, watch spend.
            </p>
          </div>
        </div>
      </section>
    </article>
  );
}

function QuickstartCard({
  tag,
  title,
  body,
  href,
  cta,
}: {
  tag: string;
  title: string;
  body: string;
  href: string;
  cta: string;
}) {
  return (
    <Link
      href={href}
      className="group flex flex-col justify-between border border-border p-6 transition-colors hover:bg-surface"
    >
      <div>
        <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider">
          <span aria-hidden className="h-2 w-2 bg-accent" />
          <span className="text-muted">{tag}</span>
        </div>
        <h2 className="mt-5 text-[22px] font-semibold leading-tight tracking-tight text-ink">{title}</h2>
        <p className="mt-3 text-[13.5px] leading-relaxed text-muted">{body}</p>
      </div>
      <span className="mt-8 inline-flex items-center gap-2 self-start font-mono text-[11px] uppercase tracking-wider text-accent">
        {cta} →
      </span>
    </Link>
  );
}

function Bullet({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className="mt-[10px] inline-block h-[2px] w-3 shrink-0 bg-accent" />
      <span>{children}</span>
    </li>
  );
}

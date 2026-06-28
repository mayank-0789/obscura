import Link from "next/link";

const GROUPS = [
  {
    title: "Product",
    links: [
      { label: "For agent devs", href: "/" },
      { label: "For merchants", href: "/#merchants" },
      { label: "Dashboard", href: "/dashboard" },
    ],
  },
  {
    title: "Developers",
    links: [
      { label: "Docs", href: "/docs" },
      { label: "Agent SDK", href: "/docs/agents/quickstart" },
      { label: "Merchant SDK", href: "/docs/merchants/quickstart" },
      { label: "GitHub", href: "https://github.com/mayank-0789/obscura" },
    ],
  },
];

export function MarketingFooter() {
  return (
    <footer className="border-t-[3px] border-ink bg-paper">
      <div className="mx-auto max-w-[1280px] px-4 py-12 sm:px-6 sm:py-16 lg:px-10">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b-[2px] border-ink pb-5 font-mono text-[10px] uppercase tracking-wider text-muted">
          <span className="text-ink">Obscura Journal</span>
          <span>Issue No. 001</span>
          <span className="hidden sm:inline">Volume I · 2026</span>
          <span className="ml-auto hidden md:inline">Solana × x402</span>
        </div>

        <div className="mt-10 grid gap-10 sm:grid-cols-2 md:grid-cols-4">
          <div className="sm:col-span-2">
            <Link href="/" className="font-display text-xl uppercase tracking-tight text-ink">
              Obscura
            </Link>
            <p className="mt-2 font-mono text-[10px] uppercase tracking-wider text-muted">
              The payment rail for AI agents.
            </p>
            <p className="mt-6 max-w-xs text-[13px] leading-relaxed text-muted">
              Fund in USDC. Spend privately. Shipped from India.
            </p>
          </div>
          {GROUPS.map((group) => (
            <div key={group.title}>
              <div className="mb-4 font-mono text-[10px] uppercase tracking-wider text-signal">
                {group.title}
              </div>
              <ul className="space-y-2.5">
                {group.links.map((l) => (
                  <li key={l.label}>
                    <Link href={l.href} className="text-[13px] text-ink hover:text-signal">
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-12 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t-[2px] border-ink pt-8 font-mono text-[10px] uppercase tracking-wider text-muted">
          <span>obscurapp.com · built on Solana</span>
          <span>MIT · Bangalore, IN</span>
        </div>
      </div>
    </footer>
  );
}

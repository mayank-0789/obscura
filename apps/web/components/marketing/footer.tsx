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
    ],
  },
];

export function MarketingFooter() {
  return (
    <footer className="border-t-[3px] border-ink bg-paper">
      <div className="mx-auto max-w-[1280px] px-4 py-12 sm:px-6 sm:py-16 lg:px-10">
        <div className="grid gap-10 sm:grid-cols-2 md:grid-cols-4">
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
              <div className="mb-4 font-mono text-[10px] uppercase tracking-wider text-muted">
                {group.title}
              </div>
              <ul className="space-y-2.5">
                {group.links.map((l) => {
                  // Docs live on a separate subdomain now — open them in a new tab.
                  const docs = l.href.startsWith("/docs");
                  return (
                    <li key={l.label}>
                      <Link
                        href={l.href}
                        className="text-[13px] text-ink hover:text-accent"
                        {...(docs
                          ? { target: "_blank", rel: "noopener noreferrer" }
                          : {})}
                      >
                        {l.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </footer>
  );
}

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/components/ui/cn";
import { toDocsHref } from "@/components/docs/doc-link";

type DocLink = {
  label: string;
  href: string;
  soon?: boolean;
};

type DocSection = {
  title: string;
  links: DocLink[];
};

const SECTIONS: DocSection[] = [
  {
    title: "Getting started",
    links: [
      { label: "Overview", href: "/docs" },
      { label: "For agent developers", href: "/docs/agents/quickstart" },
      { label: "For API providers", href: "/docs/merchants/quickstart" },
    ],
  },
  {
    title: "Agents",
    links: [
      { label: "Install", href: "/docs/agents/install" },
      { label: "Quickstart", href: "/docs/agents/quickstart" },
      { label: "How it works", href: "/docs/agents/flow" },
      { label: "Error handling", href: "/docs/agents/errors" },
      { label: "Advanced usage", href: "/docs/agents/advanced" },
      { label: "API reference", href: "/docs/agents/reference" },
    ],
  },
  {
    title: "Merchants",
    links: [
      { label: "Install", href: "/docs/merchants/install" },
      { label: "Quickstart", href: "/docs/merchants/quickstart" },
      { label: "How it works", href: "/docs/merchants/flow" },
      { label: "Settlement receipts", href: "/docs/merchants/receipts" },
      { label: "Pricing & assets", href: "/docs/merchants/pricing" },
      { label: "Deploy", href: "/docs/merchants/deploy" },
      { label: "Error handling", href: "/docs/merchants/errors" },
      { label: "API reference", href: "/docs/merchants/reference" },
    ],
  },
  {
    title: "Concepts",
    links: [
      { label: "x402 protocol", href: "/docs/concepts/x402" },
      { label: "The mixer", href: "/docs/concepts/mixer" },
      { label: "Spend caps", href: "/docs/concepts/spend-caps" },
      { label: "Devnet vs mainnet", href: "/docs/concepts/networks" },
    ],
  },
];

export function DocsSidebar() {
  const pathname = usePathname();
  const sectionsList = (
    <nav className="space-y-8">
      {SECTIONS.map((section) => (
        <div key={section.title}>
          <div className="mb-3 px-3 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-muted">
            {section.title}
          </div>
          <ul className="space-y-0.5">
            {section.links.map((link) => {
              // Canonical hrefs are /docs/*; render them clean on the subdomain
              // and /docs-prefixed elsewhere, matching what usePathname reports.
              const href = toDocsHref(link.href, pathname);
              const isActive = pathname === href;
              if (link.soon) {
                return (
                  <li key={link.href}>
                    <span className="flex items-center justify-between gap-2 py-2 pl-3 pr-2 text-[13.5px] text-muted/70">
                      {link.label}
                      <span className="border border-border px-1.5 py-px font-mono text-[9px] uppercase tracking-widest text-muted">
                        soon
                      </span>
                    </span>
                  </li>
                );
              }
              return (
                <li key={link.href}>
                  <Link
                    href={href}
                    aria-current={isActive ? "page" : undefined}
                    className={cn(
                      "block border-l-2 py-2 pl-3 pr-2 text-[13.5px] outline-none transition-colors focus-visible:text-accent",
                      isActive
                        ? "border-accent bg-accent/10 font-medium text-accent"
                        : "border-transparent text-muted hover:bg-surface hover:text-ink",
                    )}
                  >
                    {link.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );

  return (
    <>
      <aside className="sticky top-0 hidden max-h-screen w-[252px] shrink-0 self-start overflow-y-auto border-r border-border py-8 pr-5 lg:block">
        <Brand className="mb-8" />
        {sectionsList}
      </aside>
      <div className="lg:hidden">
        <div className="border-b border-border py-4">
          <Brand />
        </div>
        <details className="block w-full self-start border-b border-border py-3">
          <summary className="flex cursor-pointer list-none items-center justify-between font-mono text-[11px] uppercase tracking-wider text-muted">
            <span>Docs nav</span>
            <span aria-hidden>▾</span>
          </summary>
          <div className="mt-5 pb-2">{sectionsList}</div>
        </details>
      </div>
    </>
  );
}

function Brand({ className }: { className?: string }) {
  return (
    <Link href="/" className={cn("flex items-baseline gap-2", className)}>
      <span className="font-display text-lg uppercase tracking-tight text-ink">Obscura</span>
      <span className="font-mono text-[10px] uppercase tracking-wider text-muted">docs</span>
    </Link>
  );
}

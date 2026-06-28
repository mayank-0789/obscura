import Link from "next/link";
import { ConnectCta } from "./connect-cta";

export function MarketingNav() {
  return (
    <header className="sticky top-0 z-50 border-b-[3px] border-ink bg-paper">
      <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-10">
        <div className="flex min-w-0 items-center gap-3">
          <Link href="/" className="font-display text-lg uppercase tracking-tight text-ink">
            Obscura
          </Link>
          <span className="hidden font-mono text-[10px] uppercase tracking-wider text-muted sm:inline">
            confidential x402
          </span>
        </div>
        <nav className="flex items-center gap-4 font-mono text-[11px] uppercase tracking-wider sm:gap-6">
          <Link href="/docs" className="text-ink hover:text-accent">
            Docs
          </Link>
          <Link href="/demo" className="text-ink hover:text-accent">
            Demo
          </Link>
          <ConnectCta size="sm" />
        </nav>
      </div>
    </header>
  );
}

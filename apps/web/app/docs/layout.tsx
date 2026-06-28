import type { Metadata } from "next";
import Link from "next/link";
import { DocsSidebar } from "@/components/docs/docs-sidebar";
import { ConnectCta } from "@/components/marketing/connect-cta";

export const metadata: Metadata = {
  title: "Docs · Obscura",
  description:
    "Build AI agents that pay for APIs autonomously, and monetize APIs per-call. Quickstarts and reference for @obscura-app/sdk and @obscura-app/merchant-sdk.",
};

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="theme-dark min-h-screen bg-paper text-ink">
      <header className="sticky top-0 z-40 h-14 border-b border-border bg-paper">
        <div className="mx-auto flex h-full max-w-[1280px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-10">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/" className="font-display text-lg uppercase tracking-tight text-ink">
              Obscura
            </Link>
            <span className="hidden font-mono text-[10px] uppercase tracking-wider text-muted sm:inline">
              docs
            </span>
          </div>
          <nav className="flex items-center gap-4 font-mono text-[11px] uppercase tracking-wider sm:gap-6">
            <Link href="/" className="text-muted hover:text-ink">
              Home
            </Link>
            <Link href="/demo" className="text-muted hover:text-ink">
              Demo
            </Link>
            <ConnectCta size="sm" />
          </nav>
        </div>
      </header>

      <div className="mx-auto flex max-w-[1280px] flex-col px-4 sm:px-6 lg:flex-row lg:gap-x-10 lg:px-10">
        <DocsSidebar />
        <main className="min-w-0 flex-1 py-8 sm:py-10 lg:py-14">{children}</main>
      </div>

      <footer className="mx-auto max-w-[1280px] border-t border-border px-4 py-8 sm:px-6 lg:px-10">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 font-mono text-[10px] uppercase tracking-wider text-muted">
          <span>obscurapp.com · built on Solana</span>
          <span>MIT</span>
        </div>
      </footer>
    </div>
  );
}

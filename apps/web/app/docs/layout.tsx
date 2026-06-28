import type { Metadata } from "next";
import { DocsSidebar } from "@/components/docs/docs-sidebar";

export const metadata: Metadata = {
  title: "Docs · Obscura",
  description:
    "Build AI agents that pay for APIs autonomously, and monetize APIs per-call. Quickstarts and reference for @obscura-app/sdk and @obscura-app/merchant-sdk.",
};

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="theme-dark min-h-screen bg-paper text-ink">
      <div className="mx-auto flex max-w-[1280px] flex-col px-4 sm:px-6 lg:flex-row lg:gap-x-10 lg:px-10">
        <DocsSidebar />
        <main className="min-w-0 flex-1 py-10 lg:py-14">{children}</main>
      </div>
    </div>
  );
}

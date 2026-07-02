"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/components/ui/cn";
import { solscanAccountUrl } from "@/lib/solscan";

type NavItem = {
  label: string;
  href: string;
  matchDeeper?: boolean;
};

type NavGroup = {
  title: string;
  items: NavItem[];
};

const GROUPS: NavGroup[] = [
  {
    title: "workspace",
    items: [
      { label: "dashboard", href: "/merchants/dashboard", matchDeeper: true },
      { label: "payments", href: "/merchants/payments" },
      { label: "apis", href: "/merchants/apis" },
      { label: "cash-out", href: "/merchants/cashout" },
    ],
  },
  {
    title: "account",
    items: [
      { label: "settings", href: "/merchants/settings" },
      { label: "docs", href: "/docs/merchants/quickstart" },
    ],
  },
];

export function MerchantSidebar({
  merchantEtaAddress,
}: {
  merchantEtaAddress: string | null;
}) {
  const pathname = usePathname();

  return (
    <aside className="flex h-[calc(100vh-3.5rem)] w-[240px] max-w-[85vw] shrink-0 flex-col border-r-[3px] border-ink bg-surface">
      <nav className="flex-1 overflow-y-auto py-5">
        {GROUPS.map((group, gi) => (
          <div key={group.title} className="mb-6 last:mb-0">
            <div className="mb-2 flex items-center gap-2 px-5 font-mono text-[10px] uppercase tracking-wider">
              <span className="text-signal">0{gi}</span>
              <span className="inline-block h-[2px] w-4 bg-ink" />
              <span className="text-muted">{group.title}</span>
            </div>
            <ul>
              {group.items.map((item) => (
                <li key={item.href}>
                  <SidebarLink item={item} pathname={pathname} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t-[3px] border-ink px-5 py-4">
        <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
          Receive address
        </div>
        {merchantEtaAddress ? (
          <>
            <div className="mt-2 truncate font-mono text-[12px] text-ink" title={merchantEtaAddress}>
              {shortPk(merchantEtaAddress)}
            </div>
            <a
              href={solscanAccountUrl(merchantEtaAddress)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-muted outline-none hover:text-accent focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent"
            >
              Solscan <span aria-hidden>↗</span>
            </a>
          </>
        ) : (
          <div className="mt-2 font-mono text-[11px] text-muted">Provisioning…</div>
        )}
      </div>
    </aside>
  );
}

function SidebarLink({ item, pathname }: { item: NavItem; pathname: string }) {
  const isActive = item.matchDeeper
    ? pathname === item.href || pathname.startsWith(item.href + "/")
    : pathname === item.href;

  // Docs live on a separate subdomain now — open them in a new tab.
  const external = item.href.startsWith("/docs");

  return (
    <Link
      href={item.href}
      aria-current={isActive ? "page" : undefined}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className={cn(
        "group relative flex items-center gap-2.5 px-5 py-2.5 text-[13px] outline-none transition-colors focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent",
        isActive ? "bg-ink/[0.06] text-ink" : "text-ink hover:bg-ink/5",
      )}
    >
      {isActive ? (
        <span aria-hidden className="absolute left-0 top-0 h-full w-[3px] bg-accent" />
      ) : null}
      <span>{item.label}</span>
    </Link>
  );
}

function shortPk(pk: string) {
  if (pk.length <= 12) return pk;
  return `${pk.slice(0, 6)}…${pk.slice(-4)}`;
}

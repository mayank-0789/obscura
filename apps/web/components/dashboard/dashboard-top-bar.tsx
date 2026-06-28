"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "@/lib/session";
import { toast } from "sonner";
import { useSignout } from "@/hooks/use-signout";
import { useUser } from "@/hooks/use-user";
import { useSetRole } from "@/hooks/use-set-role";
import { Kbd } from "./kbd";
import { RoleSwitcher } from "./role-switcher";
import { LAST_ROLE_KEY, type Role } from "@/lib/onboarding";

type Props = {
  onOpenPalette?: () => void;
  onToggleSidebar?: () => void;
};

export function DashboardTopBar({ onOpenPalette, onToggleSidebar }: Props) {
  const router = useRouter();
  const { data: session } = useSession();
  const signOut = useSignout();
  const { data: me } = useUser();
  const setRole = useSetRole();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const identity = session?.user?.email ?? "account";
  const role = me?.user.role as Role | undefined;
  const canRegisterMerchant = role === "user";
  const canRegisterAgent = role === "merchant";

  const upgradeRole = async (target: "agent" | "merchant") => {
    try {
      await setRole.mutateAsync("both");
      if (typeof window !== "undefined") {
        localStorage.setItem(LAST_ROLE_KEY, target);
      }
      setMenuOpen(false);
      router.push(target === "merchant" ? "/merchants/dashboard" : "/dashboard");
      toast.success(
        target === "merchant"
          ? "Merchant side registered"
          : "Agent side ready — create your first agent",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast.error("Couldn't register the other side", { description: msg });
    }
  };

  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [menuOpen]);

  return (
    <header className="sticky top-0 z-40 grid h-14 grid-cols-[1fr_auto_1fr] items-center gap-2 border-b-[3px] border-ink bg-surface px-3 sm:gap-4 sm:px-5">
      <div className="flex items-center gap-2 justify-self-start sm:gap-3">
        {onToggleSidebar ? (
          <button
            type="button"
            onClick={onToggleSidebar}
            aria-label="Toggle navigation"
            className="-ml-1 flex h-11 w-11 items-center justify-center text-ink outline-none hover:bg-ink/5 focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-signal md:hidden"
          >
            <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" aria-hidden="true">
              <path
                d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </button>
        ) : null}
        <Link
          href="/"
          className="font-display text-base uppercase tracking-tight text-ink"
        >
          Obscura
        </Link>
      </div>

      <div className="flex items-center gap-3 justify-self-center sm:gap-4">
        <RoleSwitcher />
        {onOpenPalette ? (
          <button
            type="button"
            onClick={onOpenPalette}
            className="hidden items-center gap-3 brut-border-thin bg-paper px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-muted outline-none hover:text-ink focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-signal md:inline-flex"
          >
            <span>Search</span>
            <span className="flex items-center gap-1">
              <Kbd>⌘</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
        ) : null}
      </div>

      <div className="relative justify-self-end" ref={menuRef}>
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className="flex min-h-11 items-center gap-2 px-2 py-1 text-ink outline-none hover:bg-ink/5 focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-signal"
        >
          <span className="h-2 w-2 bg-confidential" aria-hidden="true" />
          <span className="hidden max-w-[180px] truncate font-mono text-[12px] md:inline">
            {identity}
          </span>
        </button>

        {menuOpen ? (
          <div
            role="menu"
            className="absolute right-0 top-full mt-2 w-60 bg-surface brut-border brut-shadow-sm"
          >
            <div className="border-b-[2px] border-ink px-4 py-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
                Signed in
              </div>
              <div className="mt-1.5 truncate font-mono text-[12px] text-ink">
                {identity}
              </div>
            </div>
            <MenuLink href="/">Marketing site</MenuLink>
            <MenuLink href="/docs">Docs</MenuLink>
            {canRegisterMerchant ? (
              <MenuButton onClick={() => upgradeRole("merchant")} disabled={setRole.isPending}>
                {setRole.isPending ? "Registering…" : "Add merchant →"}
              </MenuButton>
            ) : null}
            {canRegisterAgent ? (
              <MenuButton onClick={() => upgradeRole("agent")} disabled={setRole.isPending}>
                {setRole.isPending ? "Registering…" : "Add agent →"}
              </MenuButton>
            ) : null}
            <MenuButton onClick={signOut}>Sign out</MenuButton>
          </div>
        ) : null}
      </div>
    </header>
  );
}

function MenuLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      role="menuitem"
      className="block border-t-[2px] border-ink px-4 py-2.5 font-mono text-[11px] uppercase tracking-wider text-ink outline-none hover:bg-ink/5 focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-signal"
    >
      {children}
    </Link>
  );
}

function MenuButton({
  onClick,
  disabled,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
      className="block w-full border-t-[2px] border-ink px-4 py-2.5 text-left font-mono text-[11px] uppercase tracking-wider text-ink outline-none hover:bg-ink/5 focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-signal disabled:opacity-50"
    >
      {children}
    </button>
  );
}

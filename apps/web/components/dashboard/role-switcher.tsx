"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useUser } from "@/hooks/use-user";
import {
  LAST_ROLE_KEY,
  isDualRole,
  type ActiveRole,
  type Role,
} from "@/lib/onboarding";
import { cn } from "@/components/ui/cn";

export function RoleSwitcher() {
  const router = useRouter();
  const pathname = usePathname();
  const { data: me } = useUser();
  const role = (me?.user.role as Role | undefined) ?? "user";
  const [pending, setPending] = useState<ActiveRole | null>(null);

  const active: ActiveRole = pathname.startsWith("/merchants/")
    ? "merchant"
    : "agent";

  useEffect(() => {
    setPending(null);
  }, [pathname]);

  if (!isDualRole(role)) {
    return (
      <span className="inline-flex items-center brut-border-thin bg-paper px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-ink">
        {active}
      </span>
    );
  }

  const flip = (next: ActiveRole) => {
    if (next === active) return;
    if (typeof window !== "undefined") {
      localStorage.setItem(LAST_ROLE_KEY, next);
    }
    setPending(next);
    router.push(next === "merchant" ? "/merchants/dashboard" : "/dashboard");
    setTimeout(() => setPending(null), 4000);
  };

  return (
    <div
      role="group"
      aria-label="Switch workspace"
      className="inline-flex items-center brut-border-thin bg-paper"
    >
      {(["agent", "merchant"] as const).map((side) => {
        const isActive = active === side;
        const isPending = pending === side;
        return (
          <button
            key={side}
            type="button"
            onClick={() => flip(side)}
            aria-pressed={isActive}
            className={cn(
              "px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider outline-none transition-colors focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-signal",
              isActive ? "bg-ink text-surface" : "text-muted hover:text-ink",
            )}
          >
            {isPending ? "…" : side}
          </button>
        );
      })}
    </div>
  );
}

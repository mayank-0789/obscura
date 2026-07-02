"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "@/lib/session";
import { toast } from "sonner";
import { useSignout } from "@/hooks/use-signout";
import { useSyncUser } from "@/hooks/use-sync-user";
import { useUser } from "@/hooks/use-user";
import { useSetRole } from "@/hooks/use-set-role";
import { RoleCard } from "@/components/onboarding/role-card";
import { SectionMarker } from "@/components/ui/section-marker";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ONBOARDED_KEY,
  LAST_ROLE_KEY,
  destinationForRole,
  type Role,
  type ActiveRole,
} from "@/lib/onboarding";

const AGENT_CARD = {
  kicker: "agent developer",
  title: "Ship an agent that pays for APIs.",
  body: "Install @obscura-app/sdk, drop in an API key, point fetch at a paid endpoint. Your agent pays in stablecoins automatically — no wallet code.",
  features: ["One SDK key per agent", "Monthly spend caps", "Fund with USDC on Solana"],
};
const MERCHANT_CARD = {
  kicker: "api provider",
  title: "Charge per API call.",
  body: "Install @obscura-app/merchant-sdk, wrap an Express route with the middleware. Get paid in USDC on Solana directly to your managed wallet.",
  features: ["Managed Solana payout wallet", "Live earnings dashboard", "Get paid in USDC"],
};

export function OnboardingShell() {
  const router = useRouter();
  const params = useSearchParams();
  const upgradeParam = params.get("upgrade");
  const upgradeSide: ActiveRole | null =
    upgradeParam === "agent" || upgradeParam === "merchant" ? upgradeParam : null;
  const isUpgrade = upgradeSide !== null;

  const { status } = useSession();
  const ready = status !== "loading";
  const authenticated = status === "authenticated";
  const signOut = useSignout();
  useSyncUser();
  const { data: me, isLoading: meLoading, isFetched } = useUser();
  const setRole = useSetRole();
  const [pending, setPending] = useState<ActiveRole | null>(null);

  useEffect(() => {
    if (ready && !authenticated) router.replace("/");
  }, [ready, authenticated, router]);

  useEffect(() => {
    if (!isFetched || !me) return;
    const role = me.user.role as Role;
    if (role === "both") {
      router.replace(destinationForRole(role));
      return;
    }
    if (isUpgrade) {
      const have: ActiveRole = role === "merchant" ? "merchant" : "agent";
      if (upgradeSide === have) router.replace(destinationForRole(role));
      return;
    }
    if (me.user.onboardedAt) {
      if (typeof window !== "undefined") localStorage.setItem(ONBOARDED_KEY, "1");
      router.replace(destinationForRole(role));
    }
  }, [isFetched, me, isUpgrade, upgradeSide, router]);

  const choose = async (side: ActiveRole) => {
    if (pending || !isFetched || !me) return;
    setPending(side);
    const role: Role = isUpgrade ? "both" : side === "merchant" ? "merchant" : "user";
    try {
      await setRole.mutateAsync(role);
      if (typeof window !== "undefined") {
        localStorage.setItem(ONBOARDED_KEY, "1");
        localStorage.setItem(LAST_ROLE_KEY, side);
      }
      router.replace(side === "merchant" ? "/merchants/dashboard" : "/dashboard");
      if (isUpgrade) toast.success("Switch sides anytime from the top bar.");
      setPending(null);
    } catch (err) {
      setPending(null);
      const message = err instanceof Error ? err.message : "unknown";
      const description =
        message === "rate_limited"
          ? "You're going too fast — wait a moment and retry."
          : message === "user_not_synced"
            ? "Your session is still warming up. Try again in a second."
            : "Please try again.";
      toast.error("Could not save your choice", { description });
    }
  };

  const role = me?.user.role as Role | undefined;
  const currentSide: ActiveRole = role === "merchant" ? "merchant" : "agent";
  const willRedirect =
    !!isFetched &&
    !!me &&
    (role === "both" ||
      (isUpgrade && upgradeSide === currentSide) ||
      (!isUpgrade && !!me.user.onboardedAt));

  const showSkeleton =
    !ready ||
    (ready && !authenticated) ||
    meLoading ||
    (!isFetched && authenticated) ||
    willRedirect;

  const showAgent = !isUpgrade || upgradeSide === "agent";
  const showMerchant = !isUpgrade || upgradeSide === "merchant";

  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="border-b-[3px] border-ink bg-paper">
        <div className="mx-auto flex max-w-[1100px] items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/" className="font-display text-lg uppercase tracking-tight text-ink">
              Obscura
            </Link>
            <span className="hidden font-mono text-[10px] uppercase tracking-wider text-muted sm:inline">
              {isUpgrade ? "add a side" : "welcome"}
            </span>
          </div>
          <button
            onClick={signOut}
            className="min-h-11 px-2 font-mono text-[11px] uppercase tracking-wider text-ink outline-none hover:text-accent focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent"
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[1100px] px-4 py-12 sm:px-6 md:py-20">
        {showSkeleton ? (
          <OnboardingSkeleton />
        ) : (
          <>
            <SectionMarker
              index="00"
              label={isUpgrade ? `Add the ${upgradeSide} side` : "Pick your side of the rail"}
            />
            <h1 className="mt-8 max-w-[18ch] font-display text-[clamp(30px,7vw,64px)] uppercase leading-[1.02] tracking-tight">
              {isUpgrade ? (
                <>
                  Add the <span className="text-muted">{upgradeSide} side.</span>
                </>
              ) : (
                <>
                  How will you use <span className="text-muted">the rail?</span>
                </>
              )}
            </h1>
            <p className="mt-6 max-w-[60ch] text-[15px] leading-relaxed text-muted">
              {isUpgrade
                ? "One account, both dashboards. Switch between them from the top bar anytime."
                : "Pick one to start — you can add the other side anytime from your dashboard."}
            </p>

            <div className="mt-12 grid grid-cols-1 gap-4 md:grid-cols-2">
              {showAgent ? (
                <RoleCard
                  {...AGENT_CARD}
                  kicker={`01 / ${AGENT_CARD.kicker}`}
                  onClick={() => choose("agent")}
                  isLoading={pending === "agent"}
                  disabled={!!pending && pending !== "agent"}
                />
              ) : null}
              {showMerchant ? (
                <RoleCard
                  {...MERCHANT_CARD}
                  kicker={`02 / ${MERCHANT_CARD.kicker}`}
                  onClick={() => choose("merchant")}
                  isLoading={pending === "merchant"}
                  disabled={!!pending && pending !== "merchant"}
                />
              ) : null}
            </div>

            <p className="mt-12 font-mono text-[11px] uppercase tracking-wider text-muted">
              New here?{" "}
              <Link
                href="/docs"
                target="_blank"
                rel="noopener noreferrer"
                className="text-ink hover:text-accent"
              >
                Read the docs first →
              </Link>
            </p>
          </>
        )}
      </main>
    </div>
  );
}

function OnboardingSkeleton() {
  return (
    <div aria-hidden>
      <Skeleton className="h-3 w-40 brut-border-thin" />
      <Skeleton className="mt-6 h-14 w-3/4 brut-border-thin" />
      <Skeleton className="mt-4 h-5 w-1/2 brut-border-thin" />
      <div className="mt-12 grid grid-cols-1 gap-4 md:grid-cols-2">
        <Skeleton className="h-[320px] brut-border" />
        <Skeleton className="h-[320px] brut-border" />
      </div>
    </div>
  );
}

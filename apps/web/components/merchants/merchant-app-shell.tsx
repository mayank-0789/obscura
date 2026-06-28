"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { AppShell } from "@/components/ui/app-shell";
import { BottomTabs, type BottomTab } from "@/components/ui/bottom-tabs";
import { DashboardTopBar } from "@/components/dashboard/dashboard-top-bar";
import { MerchantSidebar } from "./merchant-sidebar";
import { MissingMerchantState } from "./missing-merchant-state";
import { useMerchant } from "@/hooks/use-merchant";
import { useMerchantEvents } from "@/hooks/use-merchant-events";

const TABS: BottomTab[] = [
  { label: "Home", href: "/merchants/dashboard", deep: true },
  { label: "Payments", href: "/merchants/payments" },
  { label: "APIs", href: "/merchants/apis" },
  { label: "Cash-out", href: "/merchants/cashout" },
];

export function MerchantAppShell({ children }: { children: React.ReactNode }) {
  const { data, error, isLoading } = useMerchant();
  useMerchantEvents();
  const merchantEtaAddress = data?.merchant.etaAddress ?? null;
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    setSidebarOpen(false);
  }, [pathname]);

  const isMissingMerchant =
    error instanceof Error && error.message === "not_found";

  return (
    <AppShell
      sidebarOpen={sidebarOpen}
      onCloseSidebar={() => setSidebarOpen(false)}
      topBar={<DashboardTopBar onToggleSidebar={() => setSidebarOpen((v) => !v)} />}
      sidebar={<MerchantSidebar merchantEtaAddress={merchantEtaAddress} />}
      bottomTabs={<BottomTabs tabs={TABS} />}
    >
      {isMissingMerchant ? (
        <MissingMerchantState />
      ) : isLoading && !data ? (
        <>{children}</>
      ) : (
        children
      )}
    </AppShell>
  );
}

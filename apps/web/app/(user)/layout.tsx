"use client";

import { Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AppShell } from "@/components/dashboard/app-shell";

// Mounts the agent shell (top bar + sidebar + modals + shortcuts) ONCE for the
// whole (user) group. Child pages only swap the <main> content, so the sidebar
// never remounts on navigation (no blink, no refetch storms). selectedAgentId +
// onSelectAgent are derived from the URL so behaviour matches the old per-page
// shells: agent pages stay full-page, the dashboard uses the ?agent= master-detail.
function UserShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const agentMatch = pathname.match(/^\/agents\/([^/]+)/);
  const onAgentPage = agentMatch !== null;
  const selectedAgentId = onAgentPage
    ? agentMatch[1]
    : (searchParams.get("agent") ?? undefined);

  const onSelectAgent = (id: string) => {
    if (onAgentPage) {
      router.push(`/agents/${id}`);
    } else {
      router.replace(`/dashboard?agent=${id}`, { scroll: false });
    }
  };

  return (
    <AppShell selectedAgentId={selectedAgentId} onSelectAgent={onSelectAgent}>
      {children}
    </AppShell>
  );
}

export default function UserLayout({ children }: { children: React.ReactNode }) {
  // useSearchParams() requires a Suspense boundary in the App Router.
  return (
    <Suspense fallback={null}>
      <UserShell>{children}</UserShell>
    </Suspense>
  );
}

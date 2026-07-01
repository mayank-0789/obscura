"use client";

import { Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AppShell } from "@/components/dashboard/app-shell";

// Client shell for the (user) group: top bar + sidebar + modals + shortcuts,
// mounted ONCE so child pages only swap <main> (no sidebar remount / refetch
// storms). selectedAgentId + onSelectAgent are derived from the URL.
function UserShellInner({ children }: { children: React.ReactNode }) {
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

export function UserShell({ children }: { children: React.ReactNode }) {
  // useSearchParams() requires a Suspense boundary in the App Router.
  return (
    <Suspense fallback={null}>
      <UserShellInner>{children}</UserShellInner>
    </Suspense>
  );
}

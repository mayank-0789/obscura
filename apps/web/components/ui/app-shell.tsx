"use client";

import type { ReactNode } from "react";

export function AppShell({
  topBar,
  sidebar,
  bottomTabs,
  sidebarOpen,
  onCloseSidebar,
  children,
}: {
  topBar: ReactNode;
  sidebar: ReactNode;
  bottomTabs?: ReactNode;
  sidebarOpen: boolean;
  onCloseSidebar: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex h-screen flex-col bg-paper text-ink">
      {topBar}
      <div className="relative flex min-h-0 flex-1">
        {sidebarOpen ? (
          <button
            type="button"
            aria-label="Close navigation"
            className="fixed inset-x-0 bottom-0 top-14 z-30 bg-ink/40 md:hidden"
            onClick={onCloseSidebar}
          />
        ) : null}
        <div
          className={`fixed inset-y-14 left-0 z-40 transition-transform motion-reduce:transition-none md:static md:inset-auto md:translate-x-0 ${
            sidebarOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0"
          }`}
        >
          {sidebar}
        </div>
        <main
          className={`min-w-0 flex-1 overflow-y-auto ${bottomTabs ? "pb-16 md:pb-0" : ""}`}
        >
          {children}
        </main>
      </div>
      {bottomTabs}
    </div>
  );
}

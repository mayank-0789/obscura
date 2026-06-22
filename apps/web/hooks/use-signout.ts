"use client";

import { useCallback } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { LAST_ROLE_KEY, ONBOARDED_KEY } from "@/lib/onboarding";

// Collapses concurrent 401-triggered sign-outs into a single flow.
let signingOut = false;

// Order: clear the server session cookie → disconnect the wallet → clear caches
// + localStorage → send home.
export function useSignout() {
  const queryClient = useQueryClient();
  const { disconnect } = useWallet();

  return useCallback(async () => {
    if (signingOut) return;
    signingOut = true;
    try {
      await fetch("/api/auth/siws/logout", {
        method: "POST",
        credentials: "include",
      });
      await disconnect().catch(() => {});
      queryClient.clear();
      if (typeof window !== "undefined") {
        localStorage.removeItem(ONBOARDED_KEY);
        localStorage.removeItem(LAST_ROLE_KEY);
        window.location.href = "/";
      }
    } catch (err) {
      console.error("[signout]", err);
      toast.error("Sign-out failed", { description: "Please try again." });
    } finally {
      signingOut = false;
    }
  }, [queryClient, disconnect]);
}

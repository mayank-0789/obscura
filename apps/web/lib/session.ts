"use client";

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWallet } from "@solana/wallet-adapter-react";

// Drop-in replacement for next-auth's useSession(): same { data, status } shape
// so consumer hooks only swap the import. The session source of truth is the
// server cookie (read via /api/auth/session), NOT the connected wallet pubkey.
export type ClientSession = { user: { id: string; email?: string | null } } | null;
export type SessionStatus = "loading" | "authenticated" | "unauthenticated";

type SessionResp = { authenticated: boolean; user?: { id: string } };

export function useSession(): { data: ClientSession; status: SessionStatus } {
  const q = useQuery<SessionResp>({
    queryKey: ["session"],
    staleTime: 60_000,
    queryFn: async () => {
      const res = await fetch("/api/auth/session", { credentials: "include" });
      if (!res.ok) return { authenticated: false };
      return (await res.json()) as SessionResp;
    },
  });
  if (q.isPending) return { data: null, status: "loading" };
  if (q.data?.authenticated && q.data.user) {
    return { data: { user: { id: q.data.user.id } }, status: "authenticated" };
  }
  return { data: null, status: "unauthenticated" };
}

// Run the SIWS flow against the connected wallet: server nonce → wallet signs →
// server verifies + mints the cookie → refresh the session query.
export function useSiwsLogin(): () => Promise<void> {
  const { signIn } = useWallet();
  const queryClient = useQueryClient();

  return useCallback(async () => {
    if (!signIn) {
      throw new Error("This wallet does not support Sign In With Solana");
    }
    const input = await fetch("/api/auth/siws/nonce").then((r) => r.json());
    const output = await signIn(input);
    const res = await fetch("/api/auth/siws/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        input,
        output: {
          account: {
            address: output.account.address,
            publicKey: Array.from(output.account.publicKey),
          },
          signature: Array.from(output.signature),
          signedMessage: Array.from(output.signedMessage),
        },
      }),
    });
    if (!res.ok) throw new Error("Sign-in verification failed");
    await queryClient.invalidateQueries({ queryKey: ["session"] });
  }, [signIn, queryClient]);
}

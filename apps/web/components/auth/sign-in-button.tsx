"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { toast } from "sonner";
import { useSession, useSiwsLogin } from "@/lib/session";
import { useSyncUser } from "@/hooks/use-sync-user";
import { useSignout } from "@/hooks/use-signout";
import { WalletButton } from "@/components/auth/wallet-button";

export function SignInButton() {
  const { status, data: session } = useSession();
  const { connected } = useWallet();
  const login = useSiwsLogin();
  const signOut = useSignout();
  useSyncUser();

  if (status === "loading") {
    return (
      <div aria-hidden className="h-[18px] w-24 animate-pulse bg-[#1f1f1f]" />
    );
  }

  if (status === "authenticated") {
    const pubkey = session?.user?.id ?? "";
    const short = pubkey
      ? `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`
      : "Signed in";
    return (
      <div className="flex items-center gap-4 font-mono text-[11px] uppercase tracking-[0.16em]">
        <span className="hidden max-w-[180px] truncate normal-case tracking-normal text-[#888] md:inline">
          {short}
        </span>
        <button
          onClick={signOut}
          className="text-[#888] hover:text-[#f5f5f5] focus-visible:outline-none focus-visible:text-[#f5f5f5]"
        >
          sign out
        </button>
      </div>
    );
  }

  // Unauthenticated: connect a wallet first, then sign the SIWS message.
  if (!connected) {
    return <WalletButton />;
  }

  return (
    <button
      onClick={async () => {
        try {
          await login();
        } catch (err) {
          toast.error("Sign-in failed", {
            description: err instanceof Error ? err.message : undefined,
          });
        }
      }}
      className="inline-flex items-center gap-2 border-b border-[#f5f5f5] pb-1 font-mono text-[11px] uppercase tracking-[0.18em] text-[#f5f5f5] focus-visible:outline-none focus-visible:text-[#e63946] focus-visible:border-[#e63946]"
    >
      <span
        aria-hidden
        className="inline-block h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: "#e63946" }}
      />
      sign in
    </button>
  );
}

"use client";

import { useMemo, useState } from "react";
import { clusterApiUrl } from "@solana/web3.js";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { env } from "@/lib/env";
import "@solana/wallet-adapter-react-ui/styles.css";

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 60_000, retry: 1 } },
      }),
  );
  const endpoint = useMemo(
    () =>
      clusterApiUrl(
        env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta"
          ? "mainnet-beta"
          : "devnet",
      ),
    [],
  );

  return (
    // wallets={[]} — Wallet Standard wallets (Phantom, Solflare, Backpack)
    // register themselves; autoConnect reconnects a previously-approved wallet.
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={[]} autoConnect>
        <WalletModalProvider>
          <QueryClientProvider client={queryClient}>
            {children}
            <Toaster theme="dark" position="bottom-right" richColors />
          </QueryClientProvider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

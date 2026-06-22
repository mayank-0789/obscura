"use client";

import dynamic from "next/dynamic";
import type { ComponentType } from "react";

// WalletMultiButton reads browser-only wallet state — render client-only to
// avoid hydration mismatch. Cast resolves the un-nameable inferred dynamic type.
export const WalletButton = dynamic(
  () =>
    import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false },
) as ComponentType;

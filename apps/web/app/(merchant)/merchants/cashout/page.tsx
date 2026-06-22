import type { Metadata } from "next";
import { MerchantCashoutShell } from "./merchant-cashout-shell";

export const metadata: Metadata = {
  title: "Cash out · Obscura Merchant",
  description: "Withdraw your USDC earnings to your payout wallet on Solana.",
};

export default function MerchantCashoutPage() {
  return <MerchantCashoutShell />;
}

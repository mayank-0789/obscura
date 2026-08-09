import type { Metadata } from "next";
import { MerchantSettingsShell } from "./merchant-settings-shell";
import { env } from "@/lib/env";
import { getPinnedConsentMessage } from "@/lib/umbra-master-seed-scheme";

export const metadata: Metadata = {
  title: "Settings · Obscura Merchant",
  description: "Manage your Obscura merchant API keys.",
};

export default function MerchantSettingsPage() {
  // Read the consent message HERE, in a server component, so the browser never has to
  // import the 21MB privacy SDK to obtain a 1.7KB string. getPinnedConsentMessage asserts
  // the installed SDK still matches our pinned digest before handing it over.
  const custodyEnabled = env.NEXT_PUBLIC_FEATURE_MERCHANT_CUSTODY === "on";
  const consentMessage = custodyEnabled ? getPinnedConsentMessage().message : null;
  return <MerchantSettingsShell consentMessage={consentMessage} />;
}

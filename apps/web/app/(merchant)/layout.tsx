import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { verifySessionToken, SESSION_COOKIE } from "@/lib/siws-session";
import { MerchantAppShell } from "@/components/merchants/merchant-app-shell";

// Mounts the merchant shell (top bar + sidebar + the single SSE event stream
// via useMerchantEvents) ONCE for the whole (merchant) group. Child pages only
// swap the <main> content, so navigating between merchant pages no longer tears
// down and re-opens the SSE connection (which on HTTP/1.1 localhost exhausted
// the browser's 6-connections-per-host pool and froze requests). It also owns
// the missing-merchant gate for every merchant route.
export default async function MerchantLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!verifySessionToken(token)) redirect("/");

  return <MerchantAppShell>{children}</MerchantAppShell>;
}

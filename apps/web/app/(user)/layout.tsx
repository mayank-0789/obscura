import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { verifySessionToken, SESSION_COOKIE } from "@/lib/siws-session";
import { UserShell } from "@/components/dashboard/user-shell";

// Server-side auth gate for the whole (user) group. A logged-out visitor hitting
// /dashboard or /agents/* is redirected to the landing/sign-in before the shell
// ever renders — the API routes still enforce auth on their own; this just stops
// the UI being reachable without a valid session.
export default async function UserLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!verifySessionToken(token)) redirect("/");

  return <UserShell>{children}</UserShell>;
}

import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken, SESSION_COOKIE } from "@/lib/siws-session";

// Client session source of truth — the useSession() shim polls this. Always 200;
// the body says whether there's a valid session cookie.
export async function GET() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = verifySessionToken(token);
  if (!session) return NextResponse.json({ authenticated: false });
  return NextResponse.json({ authenticated: true, user: { id: session.sub } });
}

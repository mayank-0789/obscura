"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// Docs render at /docs/* in the app but are served clean on docs.obscurapp.com
// (/agents/quickstart). The same components render in both places — and on
// staging/localhost, which have no subdomain — so we can't hardcode either
// prefix. Infer the surface from the live pathname: the docs subdomain never
// carries a /docs prefix (middleware strips it), so a pathname WITHOUT /docs
// means we're on the clean subdomain. usePathname returns the original
// (pre-rewrite) URL and is identical on SSR + client, so links resolve
// correctly with no hydration mismatch and pages stay statically rendered.

export function docsBase(pathname: string): "" | "/docs" {
  return pathname === "/docs" || pathname.startsWith("/docs/") ? "/docs" : "";
}

/** Rewrite a canonical "/docs/..." href to match the current surface (clean on
 *  the subdomain, /docs-prefixed elsewhere). */
export function toDocsHref(canonicalHref: string, pathname: string): string {
  const clean = canonicalHref.replace(/^\/docs/, "");
  return docsBase(pathname) + clean || "/";
}

// The main app origin (e.g. https://obscurapp.com in prod). Used to send docs→app
// links to the app when the docs are on their own subdomain.
const APP_ORIGIN = process.env.NEXT_PUBLIC_APP_URL ?? "";

/** Link for use inside docs. Docs-internal "/docs/..." hrefs are normalized to the
 *  current surface (clean on the subdomain). On the subdomain, an internal APP
 *  link (/dashboard, /onboarding, …) is sent to the main app origin as a full
 *  navigation — the subdomain only serves docs. Everything else (external, anchor,
 *  and every link on the main domain/staging/local) passes straight through. */
export function DocLink({
  href,
  ...props
}: React.ComponentProps<typeof Link>) {
  const pathname = usePathname();

  if (typeof href === "string") {
    if (href === "/docs" || href.startsWith("/docs/")) {
      return <Link href={toDocsHref(href, pathname)} {...props} />;
    }
    // Clean surface (no /docs prefix) == the prod docs subdomain: an internal app
    // path there would 404 (the subdomain serves only docs), so cross to the app.
    // Use <Link> with the absolute URL — it renders an anchor and does a full
    // cross-origin navigation, and legitimately accepts Link props (a raw <a>
    // would leak prefetch/scroll/etc. to the DOM).
    const onSubdomain = docsBase(pathname) === "";
    const isInternalApp =
      href.startsWith("/") && !href.startsWith("//") && !href.startsWith("/#");
    if (onSubdomain && isInternalApp && APP_ORIGIN) {
      return <Link href={`${APP_ORIGIN}${href}`} {...props} />;
    }
  }

  return <Link href={href} {...props} />;
}

/** Renders a canonical "/docs/..." slug as it appears in the address bar on the
 *  current surface (clean on the subdomain), so the header breadcrumb matches. */
export function DocSlugLabel({ slug }: { slug: string }) {
  const pathname = usePathname();
  return <>{toDocsHref(slug, pathname)}</>;
}

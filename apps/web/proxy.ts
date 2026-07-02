import { NextResponse, type NextRequest } from "next/server";

// Docs live in the app at /docs/*, but we serve them on their own subdomain with
// clean, /docs-less URLs (docs.obscurapp.com/agents/quickstart) — WITHOUT moving
// the files. This host-based router (Next 16's "proxy", formerly middleware) maps:
//   - docs.obscurapp.com: rewrite a clean path → /docs/* (browser URL stays
//     clean), and 308 any /docs-prefixed request → its clean form (old links,
//     stray refs, or an in-page MDX link that still points at /docs).
//   - main prod domain: 308 /docs/* → the docs subdomain (keeps old links + SEO).
//   - staging / localhost / previews: untouched — docs stay at /docs so they work
//     without a subdomain (and Cloudflare's *.obscurapp.com cert wouldn't cover a
//     2-level docs.staging.obscurapp.com anyway).
const DOCS_HOST = "docs.obscurapp.com";
const PROD_HOSTS = new Set(["obscurapp.com", "www.obscurapp.com"]);

// Clean form of a /docs-prefixed path (the subdomain URL) — strips the /docs
// prefix. The legacy /docs/users/* → /docs/agents/* rename is handled by
// next.config redirects, which run BEFORE the proxy on every host, so a legacy
// link chains correctly (next.config → /docs/agents/* → proxy → clean subdomain).
function cleanDocsPath(pathname: string): string {
  return pathname.replace(/^\/docs/, "") || "/";
}

function isDocsPath(pathname: string): boolean {
  return pathname === "/docs" || pathname.startsWith("/docs/");
}

export function proxy(req: NextRequest): NextResponse {
  const host = (req.headers.get("host") ?? "").toLowerCase().split(":")[0] ?? "";
  const { pathname } = req.nextUrl;

  if (host === DOCS_HOST) {
    // Keep the canonical URL clean: bounce any /docs-prefixed request to its
    // /docs-less form (the rewrite below then serves the real page).
    if (isDocsPath(pathname)) {
      const url = req.nextUrl.clone();
      url.pathname = cleanDocsPath(pathname);
      return NextResponse.redirect(url, 308);
    }
    // Serve app/docs/* for the clean path — browser URL is left unchanged.
    const url = req.nextUrl.clone();
    url.pathname = pathname === "/" ? "/docs" : `/docs${pathname}`;
    return NextResponse.rewrite(url);
  }

  if (PROD_HOSTS.has(host) && isDocsPath(pathname)) {
    return NextResponse.redirect(
      `https://${DOCS_HOST}${cleanDocsPath(pathname)}${req.nextUrl.search}`,
      308,
    );
  }

  return NextResponse.next();
}

export const config = {
  // Run on page navigations only — skip Next internals, API routes, and any
  // request for a file with an extension (static assets, favicon, images).
  matcher: ["/((?!_next/|api/|.*\\.[\\w]+$).*)"],
};

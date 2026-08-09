// Rate-limit identity. Getting this wrong is silent: if every request resolves to
// the same infrastructure IP, every per-IP limit becomes a single global bucket
// and stops protecting anything.
//
// The old implementation took the RIGHTMOST X-Forwarded-For entry and assumed
// exactly one trusted proxy. The deployment is Cloudflare -> Railway, i.e. two
// hops, so the rightmost entry can be an edge address shared by all traffic.
//
// Rather than depend on the hop count being right, prefer headers that carry the
// true client directly and only fall back to XFF arithmetic:
//
//   1. CF-Connecting-IP  — set by Cloudflare to the originating client, and
//      OVERWRITTEN by Cloudflare on every request, so it cannot be spoofed from
//      outside. This is the correct source for this deployment.
//   2. X-Forwarded-For   — counted from the RIGHT by TRUSTED_PROXY_HOPS, because
//      the leftmost entries are attacker-supplied.
//   3. X-Real-IP         — last resort. Deliberately ranked BELOW XFF: Cloudflare
//      does not set it, so on this deployment it is not guaranteed to be
//      overwritten at the edge and is the weakest of the three.
//
// If none are present we return a constant, which correctly degrades to a global
// bucket rather than letting a caller pick its own key.

const FALLBACK = "0.0.0.0";

/**
 * Number of proxies that append to X-Forwarded-For before the app sees it.
 * 1 = only our edge; 2 = Cloudflare + Railway. Only consulted when the direct
 * client-IP headers are absent.
 */
function trustedHops(): number {
  const raw = process.env.TRUSTED_PROXY_HOPS;
  const n = raw ? Number.parseInt(raw, 10) : 1;
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

function firstNonEmpty(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolve the client IP for rate limiting.
 *
 * @param xForwardedFor raw `X-Forwarded-For`
 * @param xRealIp       raw `X-Real-IP`
 * @param cfConnectingIp raw `CF-Connecting-IP` (preferred when present)
 */
export function clientIp(
  xForwardedFor: string | null,
  xRealIp: string | null,
  cfConnectingIp?: string | null,
): string {
  const cf = firstNonEmpty(cfConnectingIp);
  if (cf) return cf;

  if (xForwardedFor) {
    const parts = xForwardedFor
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      // Count from the right: entry[len - hops] is the address our outermost
      // trusted proxy observed. Clamp so a short list can't underflow into a
      // client-supplied entry.
      const index = Math.max(0, parts.length - trustedHops());
      return parts[index]!;
    }
  }

  const real = firstNonEmpty(xRealIp);
  if (real) return real;

  return FALLBACK;
}

/** Convenience wrapper so call sites don't have to remember the header order. */
export function clientIpFromHeaders(headers: Headers): string {
  return clientIp(
    headers.get("x-forwarded-for"),
    headers.get("x-real-ip"),
    headers.get("cf-connecting-ip"),
  );
}

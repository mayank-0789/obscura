/**
 * Resolve the client IP for rate-limit keying. The LEFTMOST X-Forwarded-For
 * entry is client-supplied (spoofable); the RIGHTMOST is appended by our trusted
 * edge proxy (Railway), so we key on that. Assumes a single trusted proxy hop.
 * Pure (header values passed in) so it's unit-testable.
 */
export function clientIp(
  xForwardedFor: string | null,
  xRealIp: string | null,
): string {
  if (xForwardedFor) {
    const parts = xForwardedFor
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1]!;
  }
  return xRealIp ?? "0.0.0.0";
}

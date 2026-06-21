// Rate-limit IP: take the RIGHTMOST X-Forwarded-For entry (added by our trusted
// proxy); the leftmost is client-spoofable. Assumes one proxy hop.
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

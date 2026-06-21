import { describe, it, expect } from "vitest";
import { clientIp } from "../lib/client-ip";

// Per-IP rate limits must key off a trusted IP. The LEFTMOST X-Forwarded-For entry
// is client-supplied (spoofable); the RIGHTMOST is appended by our trusted edge
// (Railway), so that's the one we key on. Single trusted proxy assumed.
describe("clientIp", () => {
  it("takes the rightmost X-Forwarded-For entry (trusted edge)", () => {
    expect(clientIp("9.9.9.9, 2.2.2.2, 3.3.3.3", null)).toBe("3.3.3.3");
  });

  it("ignores a spoofed leftmost entry", () => {
    // attacker sets "evil"; the real edge-appended IP is rightmost
    expect(clientIp("evil, 203.0.113.7", null)).toBe("203.0.113.7");
  });

  it("handles a single entry", () => {
    expect(clientIp("203.0.113.7", null)).toBe("203.0.113.7");
  });

  it("trims whitespace", () => {
    expect(clientIp("1.1.1.1 ,  2.2.2.2 ", null)).toBe("2.2.2.2");
  });

  it("falls back to x-real-ip when no XFF", () => {
    expect(clientIp(null, "203.0.113.9")).toBe("203.0.113.9");
  });

  it("falls back to 0.0.0.0 when nothing is present", () => {
    expect(clientIp(null, null)).toBe("0.0.0.0");
    expect(clientIp("   ", null)).toBe("0.0.0.0");
  });
});

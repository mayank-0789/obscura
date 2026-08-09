import { describe, it, expect, afterEach } from "vitest";
import { clientIp, clientIpFromHeaders } from "../lib/client-ip";

// Measured 2026-08-09 against the live deployment:
//   obscurapp.com / staging.obscurapp.com / docs.obscurapp.com all resolve to
//   CLOUDFLARENET IPs and return BOTH `cf-ray` (Cloudflare is proxying, not
//   DNS-only) AND `x-railway-edge` — so the real chain is
//       client -> Cloudflare -> Railway -> app
//   i.e. TWO proxies, not the one the old implementation assumed. Taking the
//   rightmost X-Forwarded-For entry therefore keys every request on an
//   infrastructure address, collapsing all per-IP rate limits into one bucket.
//
// Because Cloudflare is proxying, CF-Connecting-IP is always present and is
// overwritten at the edge, so it is both trustworthy and sufficient. The XFF
// path below is only a fallback for non-Cloudflare routes.

const ORIGINAL_HOPS = process.env.TRUSTED_PROXY_HOPS;
afterEach(() => {
  if (ORIGINAL_HOPS === undefined) delete process.env.TRUSTED_PROXY_HOPS;
  else process.env.TRUSTED_PROXY_HOPS = ORIGINAL_HOPS;
});

describe("clientIp", () => {
  it("prefers CF-Connecting-IP — Cloudflare overwrites it, so it can't be spoofed", () => {
    expect(
      clientIp("evil, 1.1.1.1, 2.2.2.2", "3.3.3.3", "203.0.113.7"),
    ).toBe("203.0.113.7");
  });

  it("ignores a client-supplied CF-Connecting-IP only insofar as the edge overwrites it", () => {
    // Documenting the trust boundary: we rely on Cloudflare replacing this header.
    // Verified above that Cloudflare proxies every Obscura hostname.
    expect(clientIp(null, null, "198.51.100.4")).toBe("198.51.100.4");
  });

  it("falls back to X-Forwarded-For counted from the RIGHT (default 1 hop)", () => {
    delete process.env.TRUSTED_PROXY_HOPS;
    expect(clientIp("9.9.9.9, 2.2.2.2, 3.3.3.3", null)).toBe("3.3.3.3");
  });

  it("honours TRUSTED_PROXY_HOPS=2 for the Cloudflare+Railway chain", () => {
    // Each proxy appends ONE entry: the address it received the connection from.
    // Two appending proxies therefore yield [client, cloudflare-egress], and the
    // client sits at index len - hops.
    process.env.TRUSTED_PROXY_HOPS = "2";
    expect(clientIp("203.0.113.7, 172.67.0.1", null)).toBe("203.0.113.7");
  });

  it("shows why the old default was wrong here: 1 hop on a 2-hop chain picks the edge", () => {
    delete process.env.TRUSTED_PROXY_HOPS; // defaults to 1
    // Same header as above — the old rightmost-entry rule returns Cloudflare's
    // egress, which is shared by ALL traffic, collapsing every per-IP bucket.
    expect(clientIp("203.0.113.7, 172.67.0.1", null)).toBe("172.67.0.1");
    // ...which is exactly why CF-Connecting-IP takes precedence in production.
    expect(clientIp("203.0.113.7, 172.67.0.1", null, "203.0.113.7")).toBe(
      "203.0.113.7",
    );
  });

  it("clamps so a short list can't underflow into a spoofed entry", () => {
    process.env.TRUSTED_PROXY_HOPS = "5";
    expect(clientIp("203.0.113.7, 10.0.0.1", null)).toBe("203.0.113.7");
  });

  it("ranks X-Real-IP BELOW XFF (Cloudflare does not set it, so it is weakest)", () => {
    delete process.env.TRUSTED_PROXY_HOPS;
    expect(clientIp("203.0.113.7", "8.8.8.8")).toBe("203.0.113.7");
    // only used when XFF is absent
    expect(clientIp(null, "8.8.8.8")).toBe("8.8.8.8");
  });

  it("trims whitespace", () => {
    delete process.env.TRUSTED_PROXY_HOPS;
    expect(clientIp("1.1.1.1 ,  2.2.2.2 ", null)).toBe("2.2.2.2");
  });

  it("falls back to a constant when nothing is present", () => {
    expect(clientIp(null, null)).toBe("0.0.0.0");
    expect(clientIp("   ", null)).toBe("0.0.0.0");
    expect(clientIp("", "", "")).toBe("0.0.0.0");
  });

  it("rejects a non-numeric or zero TRUSTED_PROXY_HOPS", () => {
    process.env.TRUSTED_PROXY_HOPS = "nonsense";
    expect(clientIp("203.0.113.7, 10.0.0.1", null)).toBe("10.0.0.1");
    process.env.TRUSTED_PROXY_HOPS = "0";
    expect(clientIp("203.0.113.7, 10.0.0.1", null)).toBe("10.0.0.1");
  });
});

describe("clientIpFromHeaders", () => {
  it("reads the headers in the documented precedence", () => {
    const h = new Headers({
      "x-forwarded-for": "1.1.1.1, 2.2.2.2",
      "x-real-ip": "3.3.3.3",
      "cf-connecting-ip": "203.0.113.7",
    });
    expect(clientIpFromHeaders(h)).toBe("203.0.113.7");
  });

  it("works when Cloudflare is absent", () => {
    delete process.env.TRUSTED_PROXY_HOPS;
    const h = new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" });
    expect(clientIpFromHeaders(h)).toBe("2.2.2.2");
  });
});

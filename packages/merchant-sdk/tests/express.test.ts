import { describe, it, expect } from "vitest";
import { buildResourceUrl } from "../src/express.js";

// S3 ship-stopper: behind a TLS-terminating proxy (Railway/Cloudflare), the
// proxy→app hop is plain http, so req.protocol is "http" while the agent paid
// against the public https:// URL — making the resource URL mismatch and every
// payment get rejected. Fix: honor X-Forwarded-Proto, but ONLY when the merchant
// opts in via trustProxy (the header is client-settable and spoofable otherwise).
describe("buildResourceUrl (S3 trust-proxy)", () => {
  const base = {
    headers: { host: "merchant.example.com" } as Record<string, string>,
    originalUrl: "/article/1",
    protocol: "http",
  };

  it("honors X-Forwarded-Proto when trustProxy is enabled", () => {
    const req = {
      ...base,
      headers: { ...base.headers, "x-forwarded-proto": "https" },
    };
    expect(buildResourceUrl(req, { trustProxy: true })).toBe(
      "https://merchant.example.com/article/1",
    );
  });

  it("ignores X-Forwarded-Proto when trustProxy is disabled (default)", () => {
    const req = {
      ...base,
      headers: { ...base.headers, "x-forwarded-proto": "https" },
    };
    expect(buildResourceUrl(req)).toBe(
      "http://merchant.example.com/article/1",
    );
  });

  it("falls back to req.protocol when trustProxy is on but no header present", () => {
    const req = { ...base, protocol: "https" };
    expect(buildResourceUrl(req, { trustProxy: true })).toBe(
      "https://merchant.example.com/article/1",
    );
  });

  it("defaults to http when neither header nor protocol is set", () => {
    const req = { headers: { host: "merchant.example.com" }, originalUrl: "/article/1" };
    expect(buildResourceUrl(req)).toBe(
      "http://merchant.example.com/article/1",
    );
  });

  it("takes the first value of a comma-listed X-Forwarded-Proto", () => {
    const req = {
      ...base,
      headers: { ...base.headers, "x-forwarded-proto": "https, http" },
    };
    expect(buildResourceUrl(req, { trustProxy: true })).toBe(
      "https://merchant.example.com/article/1",
    );
  });

  it("takes the first value of an array-valued X-Forwarded-Proto", () => {
    const req = {
      ...base,
      headers: {
        host: "merchant.example.com",
        "x-forwarded-proto": ["https", "http"],
      } as Record<string, string | string[]>,
    };
    expect(buildResourceUrl(req, { trustProxy: true })).toBe(
      "https://merchant.example.com/article/1",
    );
  });

  it("prefers req.get('host') over the raw header", () => {
    const req = {
      headers: { host: "raw.example.com" } as Record<string, string>,
      get: (h: string) => (h === "host" ? "express.example.com" : undefined),
      originalUrl: "/article/1",
    };
    expect(buildResourceUrl(req)).toBe("http://express.example.com/article/1");
  });

  it("falls back to localhost when no host is available", () => {
    const req = { headers: {} as Record<string, string>, originalUrl: "/article/1" };
    expect(buildResourceUrl(req)).toBe("http://localhost/article/1");
  });
});

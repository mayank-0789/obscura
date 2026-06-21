import { describe, it, expect } from "vitest";
import { isRetryableSignError } from "../src/index.js";
import { ObscuraError } from "../src/errors.js";

// Money-safety: a sign request that fails with network_error may have ALREADY
// reached the server (note minted, cap debited) with only the response lost.
// Retrying would risk a SECOND debit, so network_error must be terminal (like
// timeout). Transient server-side codes stay retryable.
describe("isRetryableSignError", () => {
  it("does NOT retry network_error (post-send debit may have landed)", () => {
    expect(isRetryableSignError(new ObscuraError("network_error", "boom"))).toBe(false);
  });

  it("does NOT retry terminal codes", () => {
    for (const code of ["over_cap", "insufficient_funds", "timeout", "signing_failed"] as const) {
      expect(isRetryableSignError(new ObscuraError(code, "x"))).toBe(false);
    }
  });

  it("retries transient server-side codes", () => {
    for (const code of ["server_error", "rate_limited", "unknown"] as const) {
      expect(isRetryableSignError(new ObscuraError(code, "x"))).toBe(true);
    }
  });

  it("does NOT retry a non-ObscuraError", () => {
    expect(isRetryableSignError(new Error("plain"))).toBe(false);
  });
});

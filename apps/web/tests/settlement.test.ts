import { describe, it, expect } from "vitest";
import { classifyCallback } from "../lib/settlement";

// At sign time the Umbra MPC callback can come back finalized / pruned / timed-out.
//  - finalized → the credit landed → confirm + issue the receipt.
//  - pruned    → the computation was dropped BEFORE the callback → nothing moved →
//                safe to fail + refund the cap (agent wasn't charged).
//  - timed-out → monitor gave up but it may still finalize async → leave pending
//                (reconcile/Helius resolves; never wrongly refund).
describe("classifyCallback", () => {
  it("confirms a finalized callback", () => {
    expect(classifyCallback("finalized")).toBe("confirmed");
  });

  it("fails (refundable) a pruned callback — money definitely did not move", () => {
    expect(classifyCallback("pruned")).toBe("failed");
  });

  it("leaves a timed-out callback pending (may still land)", () => {
    expect(classifyCallback("timed-out")).toBe("pending");
  });

  it("treats null/unknown as pending (ambiguous → never refund)", () => {
    expect(classifyCallback(null)).toBe("pending");
    expect(classifyCallback(undefined)).toBe("pending");
  });
});

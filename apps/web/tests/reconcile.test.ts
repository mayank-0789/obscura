import { describe, it, expect } from "vitest";
import { decideReconcileAction, decideDepositRecovery } from "../lib/reconcile";

// T0-1 (supersedes S1): a mixer spend emits NO public agent→merchant transfer,
// so the Helius webhook can NEVER observe it — only the queue tx is observable.
// The merchant SDK already grants the paid call on "queue tx on-chain without
// error" (express.ts verifyEnvelope), so reconcile confirming on that same signal
// makes the agent-side ledger consistent with what the merchant already trusts.
// Reconcile is therefore the confirmer; the per-kind action differs on error:
//   spend   → fail_and_revert (refund the held cap)
//   deposit → resweep         (funds still in the agent ATA, re-run the sweep)
//   payout  → fail            (retryable, no cap to revert)
describe("decideReconcileAction", () => {
  describe("queue tx on-chain without error → confirm (all kinds)", () => {
    it("confirms a spend", () => {
      expect(decideReconcileAction("spend", { meta: { err: null } })).toBe("confirm");
    });
    it("confirms a deposit", () => {
      expect(decideReconcileAction("deposit", { meta: { err: null } })).toBe("confirm");
    });
    it("confirms a payout", () => {
      expect(decideReconcileAction("payout", { meta: { err: null } })).toBe("confirm");
    });
    it("treats present-but-null meta as success", () => {
      expect(decideReconcileAction("spend", { meta: null })).toBe("confirm");
    });
    it("confirms even when aged out (settled is settled)", () => {
      expect(
        decideReconcileAction("spend", { meta: { err: null } }, { agedOut: true }),
      ).toBe("confirm");
    });
  });

  describe("queue tx errored on-chain → kind-specific failure", () => {
    const err = { meta: { err: { InstructionError: [0, "Custom"] } } };
    it("fails and reverts the cap for a spend", () => {
      expect(decideReconcileAction("spend", err)).toBe("fail_and_revert");
    });
    it("re-sweeps a deposit (funds remain in the agent ATA)", () => {
      expect(decideReconcileAction("deposit", err)).toBe("resweep");
    });
    it("fails a payout (retryable, no cap)", () => {
      expect(decideReconcileAction("payout", err)).toBe("fail");
    });
    it("error wins even when aged out", () => {
      expect(decideReconcileAction("spend", err, { agedOut: true })).toBe(
        "fail_and_revert",
      );
    });
  });

  describe("queue tx not on-chain yet", () => {
    it("leaves pending when fresh", () => {
      expect(decideReconcileAction("spend", null)).toBe("leave_pending");
    });
    it("dead-letters when aged out (settlement unknown → manual review)", () => {
      expect(decideReconcileAction("spend", null, { agedOut: true })).toBe(
        "dead_letter",
      );
    });
  });
});

// T0-5: recovering a stranded deposit (sweep ATA→ETA never completed). Re-running
// the sweep is only safe if the funds are still physically in the agent ATA — else
// re-sweeping could move a LATER deposit's money under this row, or fail. So the
// on-chain ATA balance gates the decision: enough to cover this deposit → resweep;
// anything less (funds gone, but we recorded the sweep as not-done) → an anomaly
// for manual review, never an auto re-sweep.
describe("decideDepositRecovery", () => {
  it("re-sweeps when the ATA still holds the full expected amount", () => {
    expect(decideDepositRecovery(1_000_000n, 1_000_000n)).toBe("resweep");
  });

  it("re-sweeps when the ATA holds more than expected (gross ≥ net, or a top-up)", () => {
    expect(decideDepositRecovery(1_000_000n, 1_500_000n)).toBe("resweep");
  });

  it("flags for review when the ATA is empty (funds gone but sweep recorded as failed)", () => {
    expect(decideDepositRecovery(1_000_000n, 0n)).toBe("needs_review");
  });

  it("flags for review on a partial balance (ambiguous — never guess)", () => {
    expect(decideDepositRecovery(1_000_000n, 400_000n)).toBe("needs_review");
  });
});

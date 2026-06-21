import { describe, it, expect } from "vitest";
import { decideReconcileAction } from "../lib/reconcile";

// S1 ship-stopper: the reconcile cron must NOT mark a spend `confirmed` just
// because its queue tx succeeded — queue success only means "request accepted",
// not "MPC callback delivered funds". Real confirmation comes from the Helius
// webhook observing the actual on-chain transfer. Reconcile only fails+reverts
// on a failed queue tx, and otherwise leaves the row pending.
describe("decideReconcileAction (S1)", () => {
  it("leaves the spend pending when the queue tx succeeded (settlement unproven)", () => {
    expect(decideReconcileAction({ meta: { err: null } })).toBe("leave_pending");
  });

  it("fails and reverts the cap when the queue tx errored on-chain", () => {
    expect(
      decideReconcileAction({ meta: { err: { InstructionError: [0, "Custom"] } } }),
    ).toBe("fail_and_revert");
  });

  it("leaves the spend pending when the queue tx is not found yet", () => {
    expect(decideReconcileAction(null)).toBe("leave_pending");
  });

  it("treats a present-but-null meta.err as success (leave pending)", () => {
    expect(decideReconcileAction({ meta: null })).toBe("leave_pending");
  });

  // Dead-letter: a spend that's aged out (Helius confirm missed) and whose queue
  // tx didn't error is settlement-unknown → mark uncertain (manual review), never
  // a cap-revert (it may have actually settled).
  it("dead-letters an aged-out spend whose queue tx succeeded", () => {
    expect(decideReconcileAction({ meta: { err: null } }, { agedOut: true })).toBe(
      "dead_letter",
    );
  });

  it("dead-letters an aged-out spend whose queue tx is not found", () => {
    expect(decideReconcileAction(null, { agedOut: true })).toBe("dead_letter");
  });

  it("still fails+reverts an aged-out spend whose queue tx errored (err wins)", () => {
    expect(
      decideReconcileAction({ meta: { err: { x: 1 } } }, { agedOut: true }),
    ).toBe("fail_and_revert");
  });
});

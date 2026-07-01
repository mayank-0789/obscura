import { describe, it, expect } from "vitest";
import {
  decideReconcileAction,
  decideDepositRecovery,
  decidePayoutRecovery,
  depositAwaitsInitialSweep,
} from "../lib/reconcile";

// T0-1 (supersedes S1): a mixer spend has no public transfer, so reconcile confirms
// off the queue tx (the signal the merchant SDK trusts). Error → per-kind action.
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

// T0-5: re-sweep a stranded deposit only if its funds are still in the ATA (the
// balance gates it); anything less is an anomaly for review, never an auto re-sweep.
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

// A deposit is recorded (by the Helius webhook for user deposits, or by the
// airdrop for test funds) with NO queue signature and NO sweep started — the
// slow ATA→ETA MPC sweep is deferred off the request path so the webhook can ack
// within Helius's 1s deadline. Reconcile initiates the sweep for exactly these.
describe("depositAwaitsInitialSweep", () => {
  it("true for a freshly-recorded deposit (pending, no sweep started)", () => {
    expect(depositAwaitsInitialSweep("pending", null)).toBe(true);
  });

  it("false once the sweep is in flight (pending WITH a queue sig → confirm path)", () => {
    expect(depositAwaitsInitialSweep("pending", "qSig123")).toBe(false);
  });

  it("false for an errored sweep (uncertain → recoverStrandedDeposits handles it)", () => {
    expect(depositAwaitsInitialSweep("uncertain", null)).toBe(false);
  });

  it("false for terminal states", () => {
    expect(depositAwaitsInitialSweep("confirmed", null)).toBe(false);
    expect(depositAwaitsInitialSweep("failed", null)).toBe(false);
  });
});

// Cash-out is two steps: A) Umbra withdraw ETA → the merchant's OWN ATA (the SDK
// can't pay an arbitrary wallet), B) SPL-transfer that ATA → the payout wallet. The
// merchant ATA is a transient holding spot (one-open-payout invariant keeps it
// single-tenant). Recovery is driven by on-chain truth: funds in the own-ATA ⇒
// step A landed, do step B; empty + transfer recorded ⇒ done; empty + none ⇒ step A
// hasn't landed.
describe("decidePayoutRecovery", () => {
  const base = {
    selfAtaMicros: 0n,
    transferDone: false,
    withdrawErrored: false,
    agedOut: false,
  };

  it("sweeps to payout when the merchant's own ATA holds funds (step A landed)", () => {
    expect(decidePayoutRecovery({ ...base, selfAtaMicros: 39_860_000n })).toBe(
      "sweep_to_payout",
    );
  });

  it("sweeps even if a transfer was recorded but funds remain (resume/residual)", () => {
    expect(
      decidePayoutRecovery({ ...base, selfAtaMicros: 5n, transferDone: true }),
    ).toBe("sweep_to_payout");
  });

  it("confirms when the ATA is empty and the transfer was recorded (step B done)", () => {
    expect(decidePayoutRecovery({ ...base, transferDone: true })).toBe("confirm");
  });

  it("fails when step A's queue tx errored and nothing landed (retryable)", () => {
    expect(decidePayoutRecovery({ ...base, withdrawErrored: true })).toBe("fail");
  });

  it("leaves pending when step A is still in flight (empty ATA, not errored)", () => {
    expect(decidePayoutRecovery(base)).toBe("leave_pending");
  });

  it("dead-letters an aged-out, unlanded withdraw for manual review", () => {
    expect(decidePayoutRecovery({ ...base, agedOut: true })).toBe("dead_letter");
  });
});

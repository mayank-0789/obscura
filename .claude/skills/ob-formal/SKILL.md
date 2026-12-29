---
name: ob-formal
description: Check money retries, locks and leases in TLA+ before changing the implementation.
---

Model each affected intent, checkout, refund, claim/reclaim, x402 consumption or gas top-up after plan approval. Name owners of durable fields, volatile copies and external effects. Split actions at crashes, races and lost replies. Include competing clients, stale observations, lease expiry and finality.

- No double payment. Pending reserves budget. Only successful finality permits Moved or Paid.
- Refunds cannot exceed receipts. Claim excludes reclaim. Consume a challenge once.
- Run TLC on the bounded model and break each rule deliberately. Record revision, bounds, reachable states and counterexamples. Tool errors and timeouts prove nothing.
- Use the same actions and preconditions in scheduled fast-check tests against the adapter. Compare durable state and simulated effects after every step. Save failing seeds and replay shrunk traces.

[PaymentIntent](PaymentIntent.tla) starts with a saved intent and allows two attempts. SavePending must commit before Broadcast. A crash on either side recovers Pending. The network may finalise offline. Expiry prevents future landing. Retry also needs a fresh history read covering expiry that proves absence. A lagging read, even after expiry, proves nothing.

[RoomLock](RoomLock.tla) covers the lock that keeps the room open in one tab at a time: two tabs, three tries, a cancel, a sleep or another tab at every step. Times stand for reaching the limit, not for seconds.

The operator runs `.claude/skills/ob-formal/run.sh "$TLA2TOOLS_JAR"` with a trusted jar. Require the safe model to pass and each mutation to fail its named invariant.

| Fault | Replay after Prove | Expected violation |
|---|---|---|
| Unrecorded | Broadcast | BroadcastRecorded |
| Early | SavePending, Broadcast, Crash, Recover, ReadHistory lagging, Retry | RetryAfterExpiry |
| Stale | SavePending, Broadcast, ReadHistory lagging, Finalize, Expire, Retry | RetryWithFreshHistory |

| RoomLock fault | Meaning | Expected violation |
|---|---|---|
| NoLock | opens although the browser refused the lock | OpenHoldsTheLock |
| Leak | keeps a lock granted in the moment of a cancel | NothingLeaks |
| LateClock | starts the clock after checking the signature | NeverOpensLate |
| Blind | starts a save after a cancel | NothingSavedAfterTheEnd |
| SaveGoesOn | lets a running save finish after a cancel | NothingSavedAfterTheEnd |
| Chatty | asks other tabs although the try is over | OnlyLiveTriesAskOthers |

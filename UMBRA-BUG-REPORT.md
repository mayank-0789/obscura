# Devnet: claim/burn MPC computations queue but never receive a callback

**Reported by:** Obscura (x402 confidential payment rail built on Umbra)
**Network:** devnet · **SDK:** `@umbra-privacy/sdk@5.0.0-rc.6`
**Program:** `DSuKkyqGVGgo4QtPABfxKJKygUDACbUhirnuv63mEpAJ`
**Indexer:** `https://utxo-indexer.api-devnet.umbraprivacy.com`
**Relayer:** `https://relayer.api-devnet.umbraprivacy.com`
**Mint:** `4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7` (dUSDC, 6dp)

---

## Summary

Since **2026-07-29**, claims **into an encrypted (shared) balance** queue successfully
on-chain and **never receive their Arcium callback**. Everything else on the same cluster
is healthy, including claims into a *public* balance:

| computation | status |
|---|---|
| `ClaimIntoNewSharedBalanceV18` | ❌ no callback |
| `ClaimIntoExistingSharedBalanceV18` | ❌ no callback |
| `ClaimIntoPublicBalanceToReceiverV18` | ✅ callback, ~20s (verified today) |
| `RegisterUserForAnonymousUsageV18` | ✅ |
| `DepositFromPublicBalanceIntoNewSharedBalanceV18` | ✅ |
| `DepositIntoStealthPoolFromSharedBalanceV18` | ✅ |

Note the third row rules out "the cluster is down" and the fifth rules out "creating a new
shared balance is broken". It is specifically **claiming into an encrypted balance**.

The on-chain `QueueComputation` succeeds (486k CU, no error). The SDK then polls until it
gives up: `Polling timed out after 120000ms (last status: awaiting_callback)`.

## Evidence — every `ClaimInto*` on the devnet program, with timestamps

| when (UTC) | instruction | callback |
|---|---|---|
| 2026-07-29 14:05:47 | `ClaimIntoExistingSharedBalanceV18` | ✅ 14:05:51 (+4s) |
| 2026-07-29 14:34:04 | `ClaimIntoExistingSharedBalanceV18` | ✅ 14:34:08 (+4s) |
| 2026-07-29 15:03:47 | `ClaimIntoPublicBalanceToReceiverV18` | ✅ 15:03:49 (+2s) |
| 2026-07-29 15:04:03 | `ClaimIntoPublicBalanceToReceiverV18` | ✅ 15:04:06 (+3s) |
| 2026-07-29 15:14:30 | `ClaimIntoExistingSharedBalanceV18` | ✅ 15:14:34 (+4s) |
| 2026-07-29 15:15:16 | `ClaimIntoExistingSharedBalanceV18` | ✅ 15:15:20 (+4s) |
| **2026-08-09 14:49:56** | `ClaimIntoNewSharedBalanceV18` | ❌ none |
| **2026-08-09 15:57:24** | `ClaimIntoNewSharedBalanceV18` | ❌ none |
| **2026-08-09 16:25:01** | `ClaimIntoExistingSharedBalanceV18` | ❌ none |

**Last successful claim callback: 2026-07-29 15:15 UTC.**

When claims worked they completed in **2–4 seconds**, so the SDK's 120s poll window is not
marginal — it is waiting on something that never arrives.

## Control — other computations are healthy on the same cluster

One agent and one merchant, provisioned 2026-08-09 within minutes of each other:

```
AGENT     queued 3, callbacks 3   (0 unanswered)
  RegisterUserForAnonymousUsageV18              -> callback ✅
  DepositFromPublicBalanceIntoNewSharedBalanceV18 -> callback ✅
  DepositIntoStealthPoolFromSharedBalanceV18    -> callback ✅

MERCHANT  queued 2, callbacks 1   (1 unanswered)
  RegisterUserForAnonymousUsageV18              -> callback ✅
  ClaimIntoNewSharedBalanceV18                  -> callback ❌
```

Both claim variants fail. We initially suspected `ClaimIntoNewSharedBalance` specifically
(a first-time receiver has no balance yet), and ran an A/B: variant B pre-initialised the
receiver's ETA with a deposit so the SDK would pick the existing-balance path. Confirmed
on-chain to have used `ClaimIntoExistingSharedBalanceV18` — it timed out identically. So
this is not specific to creating a new balance.

## Knock-on: a stalled claim permanently strands the note

After a claim times out, the relayer keeps a reservation on that note's nullifier and never
releases it. Every retry is rejected:

```
nullifier 4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7:oRAF5yqavFR5MUSut6SMiN/4C1f3Hbab0ae43ZjGdyk=
already reserved: service error
```

Three retries over ~45s, all rejected; the receiver's ETA stayed `uninitialized` and the
note remained scannable. **This means notes stranded during the outage will still be
unclaimable after the cluster recovers**, unless reservations expire or can be released.
That is arguably a separate bug: a reservation should not outlive a computation that never
executed.

## Cash-out is NOT affected — and that isolates the fault further

Withdrawal (ETA → own ATA) also ends in a burn, and it works end to end, measured today:

```
A1  ETA -> self-burnable note        finalized  ✅ 22.5s  (5.000000 debited)
A2  scan for the note                found 1    ✅
A3  burn note -> own public ATA      completed  ✅ 19.8s  -> 4.982605 in the ATA
```

A3 used `ClaimIntoPublicBalanceToReceiverV18` and got its callback in ~20s. So burns are
fine; the dead path is narrowly "claim into an encrypted balance".

**This is why the impact is asymmetric and severe for us:** a merchant can cash out a
balance they already hold, but cannot receive anything new. Incoming payments arrive as
receiver notes, and the SDK offers exactly one destination for a receiver note —
`getReceiverBurnableStealthPoolNoteIntoETABurnerFunction`. There is no receiver→public-ATA
equivalent (self notes have one, receiver notes do not), so there is no workaround on our
side: a received payment must pass through the broken path.

## Environment note (unrelated, but worth fixing)

The SDK's built-in default endpoints do not resolve:
`indexer.umbra.finance`, `relayer.umbra.finance`, `nullifier-indexer.umbra.cash` are all
NXDOMAIN. The working hosts are `*.api-devnet.umbraprivacy.com` /
`*.api.umbraprivacy.com`. Leaving `indexerApiEndpoint` unset therefore fails rather than
falling back to anything usable.

Separately: `sdk.umbraprivacy.com` states "Devnet: wSOL only", but the devnet relayer's
`/v1/relayer/info` advertises `4oG4sj…` (dUSDC) and it works. The docs appear stale.

## What would help

1. Restore claim computation execution on the devnet Arcium cluster.
2. Confirm whether nullifier reservations from never-executed computations can be released,
   and whether the notes stranded since 2026-07-29 are recoverable.
3. A stable `v5` master-seed scheme id. `masterSeedSchemeCurrent.id` is the literal string
   `"current"`, so `withMasterSeedScheme()` cannot pin to it. We are moving merchants to
   wallet-derived (non-custodial) identities, where a consent-message change would make a
   user's balance unreadable with no recovery path — a versioned id would let us pin safely.

## Reproduction

```bash
UMBRA_NETWORK=devnet \
UMBRA_INDEXER_URL=https://utxo-indexer.api-devnet.umbraprivacy.com \
UMBRA_RELAYER_URL=https://relayer.api-devnet.umbraprivacy.com \
npx tsx scripts/devnet-probe.ts          # full flow: deposit ✅ pay ✅ claim ✗
npx tsx scripts/devnet-claim-ab.ts       # VARIANT=A/B, both claim variants
npx tsx scripts/devnet-claim-retry.ts    # shows the nullifier reservation on retry
npx tsx scripts/devnet-state-probe.ts    # raw ETA state (shared/uninitialized/mxe)
```

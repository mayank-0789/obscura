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

## Hypotheses tested and ruled out

**Not specific to creating a new balance.** We pre-initialised a receiver's ETA with a
deposit so the SDK would pick the existing-balance path; confirmed on-chain to have used
`ClaimIntoExistingSharedBalanceV18`. It timed out identically.

**Not specific to the mint.** All of our 07-29 traffic was wSOL and all of our 08-09 traffic
was dUSDC, so mint and date were perfectly confounded. We re-ran the full flow today with
**wSOL** — deposit and pay finalized normally, and the shared-balance claim timed out
exactly as dUSDC does. Both mints fail.

**Not the SDK.** rc.8 and rc.9 both published 2026-06-18, six weeks before the change; we
are on rc.6 throughout, and the same client succeeded on 07-29.

**Full matrix, measured:**

| mint | claim target | result |
|---|---|---|
| wSOL | shared (new) | ❌ times out (2026-08-09) |
| dUSDC | shared (new) | ❌ times out (2026-08-09) |
| dUSDC | shared (existing) | ❌ times out (2026-08-09) |
| wSOL | shared (existing) | ✅ callback +4s (2026-07-29) |
| dUSDC | **public** | ✅ callback +8s (2026-08-09) |
| wSOL | public | ✅ callback +2s (2026-07-29) |

## Possibly relevant: the Arcium program was upgraded that day

`Arcj82pX7HxYKLR92qvgZUAd7vGS1k4hQvAFcPATFdEQ` was last upgraded at slot 479747027 —
**2026-07-29 13:31 UTC**, the same day. (The Umbra program itself was last upgraded
2026-06-21, so it is unchanged across the break.)

Claims did still succeed for ~1h45m afterwards (14:05 → 15:15 UTC), so the upgrade did not
break them instantly. **HYPOTHESIS, unverified from outside:** an Arcium upgrade requires
computation definitions to be re-initialised, and the comp def backing claims into an
encrypted balance was not restored, while the public-balance one was. That would explain
why only that one circuit is unanswered while everything else on the same MXE is healthy.
You are much better placed to confirm this than we are.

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

## Related finding: the devnet MXE has no published utility pubkeys

Attempting a **direct ETA→ETA transfer** (`getTransferorFunction`, a completely different
instruction family from `ClaimInto*`) fails immediately — 319 ms, a client-side
precondition, not a timeout:

```
ArciumAccountError: MXE account has no published utility pubkeys (utilityPubkeys is Unset).
```

That is `extractMxeX25519PublicKeyFromMxeAccount` reading MXE
`9AutF4oqBAoV1AGXvtco4BJ9JUrA3q3gLMu5iSvWw1Pk` and finding `utilityPubkeys.__kind !== "Set"`,
i.e. the MXE's x25519 public key was never published (or was cleared).

We are **not** claiming this is the same defect as the claim timeout — transfers fail fast
with an explicit reason, claims queue and hang silently. But an MXE missing published
utility pubkeys is a concrete misconfiguration on the same Arcium deployment that was
upgraded on 2026-07-29, and it is worth checking whether the upgrade left MXE state
partially unpublished. If so it could plausibly explain both.

It also matters to us directly: it removes the only fallback we had. With receiver notes
claimable solely into an encrypted balance, and direct transfers blocked by this, there is
no route by which a merchant can receive funds on devnet today.

## Environment note (unrelated, but worth fixing)

The SDK's built-in default endpoints do not resolve:
`indexer.umbra.finance`, `relayer.umbra.finance`, `nullifier-indexer.umbra.cash` are all
NXDOMAIN. The working hosts are `*.api-devnet.umbraprivacy.com` /
`*.api.umbraprivacy.com`. Leaving `indexerApiEndpoint` unset therefore fails rather than
falling back to anything usable.

Separately: `sdk.umbraprivacy.com` states "Devnet: wSOL only", but the devnet relayer's
`/v1/relayer/info` advertises `4oG4sj…` (dUSDC) and it works. The docs appear stale.

## What would help

1. Restore execution of the claim-into-encrypted-balance computation on devnet. If the
   2026-07-29 Arcium upgrade required comp defs to be re-initialised, that circuit looks
   like the one that was missed.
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

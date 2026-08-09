# Stage 3 — Merchant non-custody, and the migration of existing balances

> **Status:** step 1 built and on `staging` (commit `9ec24e9`). Steps 2-6 open.
> **Written:** 2026-08-09.
> **Why this is next:** Stage 2 (merchant self-verification) cannot ship before it — a
> merchant has no key of its own to verify with until this lands. See the stage-order
> note in `V2-MIGRATION.md`.

Tags: **[VERIFIED]** read from SDK types / our source · **[TO VERIFY]** needs a devnet run
· **[DECISION]** a choice, not a fact.

---

## 1. What actually changes

Today a merchant's Umbra identity is `HMAC(UMBRA_AGENT_SEED_SECRET, "umbra/v1/merchant-signing-key|" + merchantId)`.
**We generate it, we hold it, we can spend it.**

After Stage 3 it is derived from the merchant's own wallet signature:

```
signature  = wallet.signMessage(UMBRA_MESSAGE_TO_SIGN)     [VERIFIED, deterministic ed25519]
masterSeed = kmac256(MASTER_SEED_DOMAIN, signature)
```

We never see it. That is the whole change; everything below is consequence.

### Capability table — the honest before/after

| Obscura can… | Today | After Stage 3 |
|---|---|---|
| Read a merchant's balance | **yes** | no |
| Spend a merchant's balance | **yes** | **no** |
| See which agent paid which merchant | yes | yes (our DB records it) |
| Claim notes into a merchant's balance | yes | only if delegated (§4) |
| Recover a merchant who lost access | **yes** | **no — funds are gone** |

That last row is the price. It is not recoverable by us, by design, and it must be said
plainly in the UI before a merchant migrates.

---

## 2a. The ETA address IS the wallet public key  [VERIFIED]

`deriveSubjectEtaAddress` returns `deriveKeypair(...).publicKey.toBase58()`, and ETA
operations pass that pubkey as the account owner (`umbra.ts:331`). So `eta_address` is
simply the signer's ed25519 public key — there is no separate derivation.

Two consequences, one good and one that needs a product decision:

**Good:** deriving a migrated merchant's new address in the browser needs *no Umbra SDK at
all* — it is `wallet.publicKey`. Step 2 adds zero bundle weight to the dashboard. The SDK
is only needed in the browser for steps 4-5, where funds actually move.

**Needs a decision:** the x402 challenge's `payTo` is the merchant's `eta_address`, and the
paying agent sees it. Today that is an opaque HMAC-derived key with no link to the
merchant's identity. After migration it becomes their **real, public Solana wallet** — the
same one they sign in with, with whatever public history it carries.

This is inherent to non-custodial Umbra (the wallet *is* the account), not something we
can design around while keeping the merchant in sole control. **[DECISION NEEDED]** either
recommend a dedicated receiving wallet in the migration UI, or accept the link and say so
plainly. Do not let a merchant migrate without knowing which.

---

## 2. The determinism landmine

The master seed is derived from a **signature**, so the same wallet must produce the same
signature over the same message forever. Ed25519 is deterministic per RFC 8032, and the
Umbra SDK's own INVARIANT depends on it (mirrored in our `umbra.ts:99`).

**Risk:** a wallet that ever signs non-deterministically silently derives a *different*
identity — and the merchant's balance becomes unreachable with no error message.

**[DECISION] Mitigation:** on first derivation, sign twice and compare. If the two
signatures differ, refuse to proceed and tell the merchant their wallet is unsupported.
Cheap, one-time, and turns a silent fund-loss into a clear error.

### The likelier landmine: SDK version drift, not wallet non-determinism  [VERIFIED]

Ed25519 is deterministic per RFC 8032, so a misbehaving wallet is the *unlikely* case. The
likely one is the **consent message changing under us**. `@umbra-privacy/sdk/master-seed-schemes`
ships four distinct historical messages (v1 @1.0.0-2.0.0, v2 @2.0.1-3.0.0, v4 @4.0.0, and
current) — the message has changed in every major version, which is why
`withMasterSeedScheme()` exists.

We take `masterSeedSchemeCurrent`, whose `id` is the literal string `"current"` — a moving
target, and there is no stable `v5` id to pin to. Because the address is just the signer's
pubkey (§2a), drift leaves every ETA address identical and only moves the viewing keys, so
**every balance would read as EMPTY rather than error.**

This already applied to today's custodial accounts, so it was fixed ahead of Stage 3 in
`589d77e`: `assertMasterSeedSchemeUnchanged()` pins the sha256 of the message and throws
before any client is built. Stage 3 raises the stakes — after migration we cannot recover a
merchant whose seed derivation moved — so a per-merchant record of the scheme they migrated
under should land with step 3, and the pin should be raised with Umbra upstream (a stable
`v5` id would let us pin properly by id).

---

## 3. Cash-out becomes browser-side

Step B disappears — with a wallet-derived identity, "the signer's own ATA" **is** the
merchant's own ATA, so there is nothing left to forward.

```
TODAY (server)          A: ETA → self-note → scan → burn into OUR derived ATA
                        B: that ATA → merchant's payout wallet

STAGE 3 (browser)       A: ETA → self-note → scan → burn into MERCHANT'S OWN ATA
                        B: — deleted —
```

Needs in the browser, both of which exist [VERIFIED]:
- `@umbra-privacy/web-zk-prover` (published v2.0.1, 112 KB; proving artifacts fetched at
  runtime, not bundled)
- `createBrowserStorageBackend()` — IndexedDB, so the scan keeps a cursor instead of
  re-walking the tree on every visit

**Failure mode is strictly safer than today.** If the merchant closes the tab mid-flow the
funds are either still in their ETA or already in their own ATA — both accounts *they*
control. Today the same stall leaves money under a key **we** derive. Cash-out must
therefore be resumable: on load, detect a non-empty own-ATA and offer to finish.

---

## 4. The claim problem — the real design question

**This is where the original plan was wrong.** It said "claim daemon keeps running via
MVK + Poseidon delegation." Verified against the SDK:

- The burner takes `client: IUmbraClient` *"with access to the **master seed**"* [VERIFIED]
- It *"generates an ephemeral Ed25519 signer keypair per batch **from the master seed**"* [VERIFIED]
- **But** `deps.keys` accepts injected `masterViewingKeyGenerator`,
  `masterViewingKeyBlindingFactorGenerator` and `poseidonPrivateKeyGenerator` [VERIFIED]

So the viewing-side derivations *are* injectable, and it is **plausible** the server could
burn using injected keys plus a throwaway signer (the relayer pays gas and submits, so the
ephemeral signer's identity may not matter). **[TO VERIFY]** — this cannot be settled
without devnet and a live relayer.

### Three options, and why the third is the answer

**(a) Server keeps claiming, merchant delegates MVK + Poseidon.** Convenient, keeps
today's behaviour. But it hands us keys again — weaker than full non-custody, and it
depends on the unverified point above.

**(b) Merchant's browser claims continuously.** Only works while they have a tab open.
Notes pile up when they don't. Not viable alone.

**(c) [DECISION] Claim at cash-out, not continuously.**

The insight: **the daemon is not load-bearing for the dashboard.** `getMerchantWithdrawable`
computes "earned" from the `transactions` table, not from the chain [VERIFIED] — so
earnings display correctly whether or not notes are claimed. Unclaimed notes are not lost;
they sit in the mixer tree, spendable only by the merchant.

Cash-out already gates on the real on-chain balance, which only counts *claimed* notes —
so claiming simply becomes the first step of cash-out instead of a background job.

**Cost:** a merchant who has never cashed out claims everything at once. At ~30s per burn
batch (≤4 notes each), 100 unclaimed notes ≈ 12 minutes in the browser. Bounded, visible,
resumable — but it must be shown as progress, not a spinner.

**[DECISION] Offer (a) as an opt-in convenience later**, phrased honestly: *"let Obscura
sweep your payments for you — we can add to your balance, never take from it."* Merchant
chooses sovereignty or convenience. Do not build it until (c) works.

---

## 5. Migration — no funds move at cutover

Existing balances sit under `HMAC(seed, merchantId)`. A wallet-derived identity is a
**different Umbra account**. The instinct is to transfer balances across at cutover. That
is the dangerous option and we are not taking it.

**[DECISION] Strangler fig: run both identities, drain the old one naturally.**

```
                    ┌─ legacy identity (HMAC-derived, we hold the key)
merchant row ───────┤     · receives nothing new after cutover
                    │     · merchant cashes out the remaining balance at leisure
                    │     · we keep the old seed until the balance is zero
                    └─ wallet identity (merchant holds the key)
                          · ALL new payments route here
                          · cash-out is browser-signed
```

Why this and not a transfer:
- **No funds move at cutover**, so there is no window where a migration transfer is in
  flight and could fail. The riskiest step simply does not exist.
- A cross-account transfer would be a *mixer hop per merchant*, needing a claim on the far
  side — every failure mode of a payment, applied to someone's entire balance.
- The alternative (cash out then re-deposit) makes the amount **publicly visible** on
  chain. That would leak precisely what the product hides.

**Schema:** `merchants.eta_address` is unique-indexed and singular. Add
`merchants.legacy_eta_address` (nullable, unique) and move the old value there at cutover;
`eta_address` becomes the wallet-derived one. Earnings queries key on `counterparty`, so
historical rows continue to match the legacy address — the merchant's earnings history
stays intact and must union both.

**The old seed cannot be destroyed** until every legacy balance is zero. Track it:
a merchant is fully migrated when `legacy_eta_address` balance is 0.

---

## 6. What a merchant actually experiences

```
1. Dashboard shows: "Take custody of your earnings"
     · explains plainly: Obscura will no longer be able to spend your balance
     · AND that we can no longer recover it if you lose your wallet
2. Connect wallet → sign once (signed twice internally, compared — §2)
3. New ETA address derived and shown; new payments route to it immediately
4. Old balance still visible, labelled "legacy — cash out when convenient"
5. Cash-out (either identity) runs in the browser with visible progress
```

**[DECISION] Migration is opt-in per merchant, never forced.** A merchant who never
migrates keeps working exactly as today. That is what makes this safe to ship.

---

## 7. Open questions before implementation

| # | Question | Blocks |
|---|---|---|
| 1 | Can the server burn with injected MVK/Poseidon and a throwaway signer? | only option (a), not the plan |
| 2 | Does rc.9's direct `getETAIntoATAWithdrawerFunction` debit correctly? If yes, cash-out loses the whole note/scan/burn dance | simplifies §3 a lot |
| 3 | ~~How slow is a browser scan on a large tree, first run?~~ **PARTLY ANSWERED**: 18.7 s from Node, cold, no store, against the live indexer. Browser will be slower but same order — so §4's progress UI is required, not optional. Re-measure in-browser once step 4 exists. | the progress UX in §4 |
| 4 | Do Phantom / Solflare / Backpack all sign deterministically in practice? | §2 mitigation is the safety net either way |

Question 3 is measured (above). Questions 1, 2 and 4 need devnet **writes**, which need
devnet SOL and a devnet relayer — not Railway. Umbra's indexer, nullifier indexer and ZK
artifact CDN are all public and reachable from a laptop today; see `LOCAL-DEV.md` for the
verified table and the exact remaining blockers.

---

## 8. Build order

1. ~~`merchants.legacy_eta_address` + migration status — schema only, no behaviour change~~
   **DONE** (`9ec24e9`): columns + migration 0020, `lib/merchant-identity.ts` with the union
   rules, and earnings/history/payment-matching unioned over both addresses. No behaviour
   change today — `legacy_eta_address` is NULL for every existing merchant. 18 tests.
   Verified on a real Postgres: keyed on the new address alone a migrated merchant with 5
   confirmed spends showed 2 calls and 40% of earnings; unioned, correct.
2. Wallet-derived client construction in the browser, behind a flag, read-only at first
   (derive, display the address, do not move funds)
3. Route new payments to the wallet identity for migrated merchants
4. Browser cash-out with resumability and progress
5. Claim-at-cash-out (§4c)
6. Only then: opt-in delegated sweeping (§4a), if question 1 resolves

Steps 1-2 are safe to build now and are testable locally. Steps 3-5 need devnet to verify.

---

## 9. What this does NOT cover

- **Agent self-custody** — Stage 4, separate, optional, and per the measurements it buys
  trust and availability but not performance.
- **Merchant self-verification** — Stage 2, unblocked by this work, still carries the
  unresolved double-charge issue recorded in `V2-MIGRATION.md`.
- **Whether to build Stage 2 at all** — the optimistic-serve alternative in
  `V2-MIGRATION.md` §5b remains undecided and should be argued before Stage 2 starts.

---

## 10. Found while building step 1: `db:migrate` could not bootstrap a fresh database

Not a Stage 3 issue, but it blocked verifying Stage 3 and would have blocked restoring
staging on Railway. drizzle-orm applies **every pending migration in one transaction**, and
Postgres rejects use of an enum value added by `ALTER TYPE ... ADD VALUE` in that same
transaction. Three enums tripped it. Splitting a migration into its own file — which 0011
explicitly relied on — does not help; it only ever worked because production applies
migrations one deploy at a time, so the value was already committed.

Fixed in `9ec24e9` by declaring the values at `CREATE TYPE` and making the `ADD VALUE`
statements idempotent. Both paths verified to produce byte-identical schema (249 lines,
9 enums, same sort order). `packages/db/tests/migrations-bootstrap.test.ts` prevents
regression without needing a database.

---

## 11. What 2026-08-09's devnet debugging changed about this design

Two findings hit Stage 3 directly. Neither invalidates it, but §4c and §6 need rework
before anything irreversible ships.

### 11a. Claim-at-cash-out — real risk, but SMALLER than first written

**Correction (2026-08-09, after Umbra confirmed the cause).** The 136 s figure below is an
artifact of the devnet outage, not normal behaviour. Umbra's founder confirmed the break
came from an **Arcium upgrade**, that they hit the identical thing on **mainnet**, and that
Arcium **already shipped a fix — but only to mainnet**, not devnet. So this is a devnet
deployment gap, not a protocol flaw, and mainnet is unaffected.

Healthy claims complete in **2-4 seconds** (measured, 2026-07-29). That changes the calculus
a lot: the window in which closing a browser tab can strand a note is seconds, not minutes,
and a merchant claiming 100 notes is looking at ~5-7 minutes rather than something
pathological. The failure MODE below is still real and still needs handling — a stalled
claim does hold a nullifier reservation — but it is a tail case, not the common path.

Keep the mitigations (progress UI, resumability, per-note isolation). Do NOT abandon §4c on
the strength of the outage numbers.

### 11a-original. Why a stalled claim strands the note

§3 argues the browser failure mode is "strictly safer than today" because a closed tab
leaves funds either in the merchant's ETA or their own ATA — both accounts they control.
**That reasoning does not extend to the claim step.**

Measured: when a claim's Arcium computation does not complete, the relayer keeps a
reservation on the note's nullifier and never releases it —
`nullifier <mint>:<b64> already reserved: service error`. Three retries over ~45 s were all
rejected and the balance never moved. The note is not lost, but it is **unclaimable until
the relayer releases the reservation**, which nothing we control can trigger.

In a browser, closing the tab mid-claim is routine, not an edge case. So §4c — "claim at
cash-out, in the merchant's browser" — turns a normal user action into a stuck note. A
merchant claiming 100 notes who closes the tab could strand whichever note was in flight.

**Implication:** §4c cannot ship as written. Options, none yet chosen:
- Keep claiming server-side (today's daemon, which now isolates a stuck note per
  `7ff4244`) and make only the ETA→ATA half browser-side. Weakens non-custody less than
  it looks: claiming ADDS to a balance, it never removes from one.
- Claim in the browser but one note at a time with an explicit "do not close this tab"
  gate and resumability, accepting that one note can stick per interruption.
- Wait for Umbra to make reservations expire, then revisit.

### 11b. The master-seed scheme has no stable id to pin to — and after migration we cannot recover

`masterSeedSchemeCurrent.id` is the literal string `"current"`, and the consent message has
changed four times across SDK releases (v1 / v2 / v4 / current). For today's CUSTODIAL
accounts that is survivable: we hold the seed secret, we control the SDK version, and
`assertMasterSeedSchemeUnchanged()` (`589d77e`) fails loudly on drift.

**After a merchant takes custody it is not survivable.** Their seed derives from their own
wallet's signature over that message. If it changes, their viewing keys move, their balance
reads as empty, and **we cannot recover it — that is the entire point of Stage 3.**

**Implication:** before any merchant migrates irreversibly, either
(a) Umbra publishes a stable `v5` scheme id we can pin via `withMasterSeedScheme()`, or
(b) we record the message digest per merchant at migration time and pin their client to it,
    accepting that we must carry historical schemes ourselves.
Raise (a) with Umbra — it is a small ask and the right fix.

### 11c. Steps 3-5 cannot be verified at all right now

Claim callbacks have been dead on devnet since 2026-07-29 (see
`decisions/umbra-devnet-claim-callbacks-dead` in the brain, commit `6ea2cd6`). Every step
from 3 onward exercises the burn path. Until Umbra restores it, those steps can be written
but not proven — and writing irreversible custody code that cannot be tested is how
merchants lose money.

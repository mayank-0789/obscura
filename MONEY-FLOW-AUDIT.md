# Money-Flow Audit — Findings Checklist

> **STATUS 2026-06-25 — Tier-0 first pass landed (branch `redesign/beta`).**
> Code-complete + typecheck-clean + unit-tested (web 55 tests). **NOT yet
> devnet-validated** — the live MPC settlement behavior these changes assume
> (confirm-on-queue-tx, payout/​deposit recovery) is exactly the never-run devnet
> integration gate. Verify on devnet before trusting in prod.
> - **T0-1 DONE** — reconcile now confirms a spend off its queue tx (the signal the
>   merchant SDK already trusts); dead `confirmPendingTx` removed from Helius; the
>   merchant SSE payment event moved into reconcile. Reverses the old S1 "never
>   confirm" rule (S1 assumed Helius can see the transfer — it can't for a mixer spend).
> - **T0-2 DONE** — sign route issues the attestation header on the `pending` path
>   (cap held, queue tx on-chain) instead of bailing; reconcile confirms async.
> - **T0-4 DONE (decision: KEEP the daemon, don't delete it)** — claim-at-cashout was
>   reconsidered: x402 micropayments accumulate too many notes, making cashout-time
>   claiming minutes-long. So the daemon stays and drains continuously; fixed the
>   starvation with `merchants.lastClaimSweptAt` + `ORDER BY ... ASC NULLS FIRST` +
>   stamp-after-sweep (migration `0010`).
> - **T0-6 PARTIAL** — reconcile auto-confirms a payout off its queue tx; admin
>   `payouts/resolve` now accepts `pending` (break-glass), not just `uncertain`.
> - **T1-10 DONE** — reconcile sends an errored deposit sweep to `uncertain`
>   (re-sweepable), never terminal `failed`.
> - **T0-5 DONE** — reconcile's `recoverStrandedDeposits` re-runs the sweep for
>   `uncertain` deposits, guarded by the on-chain ATA balance (`decideDepositRecovery`):
>   re-sweep only when funds are still in the ATA, else flag for manual review. Agent
>   SOL refill (T1-2) + per-tx lock + bounded per tick. (This is the one most needing
>   the devnet probe — re-moving money is where a wrong assumption double-spends.)
> - **STILL OPEN (Tier-0):** T0-3 (cron scheduler infra — Railway/QStash, mostly not code).
>
> **BETA-FACING CODE landed 2026-06-26 (code; web 65 tests):** min-withdrawal $100
> (`MIN_WITHDRAWAL_MICROS`, cash-out rejects below it); `/balance` rewritten to return
> ledger-derived `earnedUsdg` + `availableUsdg` (confirmed earnings − non-failed
> payouts, via `getMerchantWithdrawable`/`computeAvailableMicros`) instead of the ETA
> (no per-poll RPC; cash-out still gates on the real ETA); merchant T1-3 parity —
> `provisionMerchant` inserts 'registering' first → setup → flip 'active', with a
> resume path for a row left 'registering'. Agent gas: two-watermark refill band
> (0.02/0.05) + best-effort top-up on the spend path. STILL OPEN: admin waive for the
> min-withdrawal; reflecting the spend fee in cap accounting; frontend (earned vs
> available display).
>
> **TIER-1 first pass landed 2026-06-26 (code; typecheck-clean; web 61 tests).** DONE:
> T1-1 (treasury-SOL monitor + alert), T1-2 (agent SOL refill before deposit sweep),
> T1-3 (agent provisioning inserts 'registering' row first, then flips 'active'),
> T1-4 (cap-debit + pending INSERT in one db.transaction), T1-5 (cash-out reserves
> Umbra protocol-fee headroom — `maxWithdrawableMicros`, fee /16384), T1-7 (prod boot
> requires ALERT_WEBHOOK_URL), T1-8 (low-entropy seed WARNING — never hard-fails the
> un-rotatable seed), T1-9 (claim-daemon heartbeat + 503 on failed batches), T1-11
> (monitor alerts on stale claim-daemon heartbeat), T1-12 (Helius 503 retries whole
> batch if ANY event needs it), T1-13 (umbraStatus NOT NULL default 'registering';
> migrations 0011+0012, split for the PG enum-in-txn rule).
> - **T1-6 DONE** — claim-daemon now claims ONE note per burn call instead of the
>   SDK's ≤4-note batches, so a spent-nullifier note (re-seen during indexer lag) only
>   rejects itself and never poisons fresh notes. Chose this over a leafIndex filter:
>   the scanned note exposes `leafIndex` but NOT `treeIndex`, so matching the batch's
>   `treeIndex:leafIndex` id is impossible and leafIndex-alone risks cross-tree
>   collisions → skipping a legit note → stranded funds. Bounded `NOTES_PER_MERCHANT_PER_TICK`.
> - **"Spend-fee cap accounting" was a PHANTOM item** — devnet measured the agent
>   debited EXACTLY the payment amount (cap debit == ETA debit, in sync); the 0.35%
>   spend fee is borne by the MERCHANT (handled in the `/balance` net-of-fee fix). Removed.
> - **CROSS-CONSISTENCY found:** merchant provisioning (`lib/merchants.ts`) has the
>   SAME T1-3 orphan ordering (fund/register before insert) — apply the T1-3 fix there
>   too for parity. Minor: a synchronously-confirmed spend in the sign route emits no
>   live SSE (pre-existing, dashboard polls; not a regression).


Two independent multi-agent audits (2026-06-24): a step-by-step operational money-flow
bug-hunt (38 raw → **23 confirmed**, adversarially verified; 15 dropped as
over-engineering / out-of-scope / false-alarm) **and** an end-to-end architecture review.
Both passes **converged independently on the same #1 critical** (the settlement triangle).

Work top-down. Each item: **what breaks**, `file:line`, **the simple fix**. No over-engineering —
see the "Do NOT build" list at the bottom before reaching for any heavy solution.

> Verdict: the architecture skeleton is **sound** (two-ledger truth, no balances/keys in DB,
> recipient pinning, layered idempotency). Ship-blocked on the settlement/confirm path + unwired
> crons, **not** on the architecture.

---

## 🔴 Tier 0 — Ship blockers (break money in *normal* operation)

- [x] **T0-1 · Settlement triangle: the confirmer can't see a mixer spend** *(both audits)* — DONE (code; devnet-pending)
  A spend is a hidden stealth-pool note (`createReceiverClaimableUtxo`), but `confirmPendingTx`
  (`apps/web/app/api/webhooks/helius/route.ts:302-317`) matches a plaintext `agent→merchant`
  transfer the mixer never emits. So unless the MPC callback is synchronously `finalized` (rare,
  ~30s async op), the spend **never reaches `confirmed`** and dead-letters to `uncertain` at 24h
  **with the cap held** — though the money moved.
  **Fix:** give `decideReconcileAction` a `confirm` action — flip `pending→confirmed` when the
  queue tx is on-chain without error (same signal the merchant SDK already trusts). Repurpose/delete
  the impossible direct-transfer match in `confirmPendingTx` for spends.

- [x] **T0-2 · Slow callback → agent is charged but gets no payment header, can't retry** *(both)* — DONE (code; devnet-pending)
  `apps/web/app/api/x402/sign/route.ts:250-263` — on `pending` settlement the route returns an
  error with **no `paymentSignatureHeader`** and holds the cap. The agent paid but can't complete
  the call, and the held idem lock blocks retry for 24h.
  **Fix:** issue the attestation header on the `pending` (in-flight) path too — the cap is already
  held so no double-spend; let T0-1's reconcile confirm it asynchronously. (Shares a fix with T0-1.)

- [ ] **T0-3 · Cron scheduler not wired/committed in prod** *(both)*
  `reconcile` / `claim-daemon` / `monitor` depend on a scheduler that isn't committed (Railway has
  no HTTP cron). If not live: spends never reconcile, **merchant earnings never become spendable**
  (claim-daemon is the *only* thing that makes merchant money liquid), and the alerting monitor is
  itself a dead cron.
  **Fix:** commit the cron schedule as a versioned artifact, deploy the `CRON_SECRET` trigger
  service, and add a dead-man's-switch (monitor records last-run / pings a healthcheck). Verify all
  three fire before opening beta.

- [x] **T0-4 · Claim-daemon starves merchants past the first 2** *(both)* — DONE (lastClaimSweptAt + ORDER BY NULLS FIRST + stamp; migration 0010). Decision: KEEP the daemon (micropayments make claim-at-cashout too slow).
  `apps/web/app/api/cron/claim-daemon/route.ts:16,61-65` — `limit(2)`, no `ORDER BY`, no cursor.
  With 3+ active merchants the same 2 win every tick forever; the rest show confirmed earnings but
  **~0 spendable balance → cash-out permanently rejected**.
  **Fix:** add `merchants.lastClaimSweptAt`, `ORDER BY ... ASC NULLS FIRST`, stamp after each scan.
  (Or hard-cap beta at 2 active merchants.) Do NOT build a worker queue.

- [x] **T0-5 · Stranded deposits are unrecoverable** *(both)* — DONE (code; devnet-pending): reconcile's `recoverStrandedDeposits` re-runs the ATA→ETA sweep for `uncertain` deposits, guarded by `decideDepositRecovery` (on-chain ATA balance must cover the deposit, else → manual review), with agent SOL refill + per-tx lock + bounded per tick.
  Failed ATA→ETA sweep marks the row `uncertain`/`failed`; comments promise "recoverable by
  re-sweep" but **no re-sweep code exists** (`selfDepositAtaIntoEta` is called only from
  `apps/web/app/api/webhooks/helius/route.ts:428`). Admin `confirm`
  (`admin/transactions/resolve/route.ts:71`) marks it confirmed **without moving funds** — it lies
  about custody. USDC sits in the agent ATA, invisible/unspendable.
  **Fix:** add a `resweep` admin/reconcile action that re-calls `selfDepositAtaIntoEta` and only
  confirms on a finalized sweep. Until then, block `confirm` on a deposit whose funds aren't in the ETA.

- [~] **T0-6 · A stuck cash-out locks the merchant out permanently, no manual lever** — PARTIAL: reconcile auto-confirms a payout off its queue tx + admin `payouts/resolve` now accepts `pending`. (Optional extra: watch the destination ATA for a positive confirm.)
  `apps/web/app/api/merchants/me/cashout/route.ts:193` leaves a non-finalized payout `pending`; the
  one-open-payout invariant (`schema.ts:332`) blocks all future cash-outs, and
  `admin/payouts/resolve/route.ts:48` only accepts `uncertain` rows — so the operator **cannot clear
  a stuck `pending`**.
  **Fix:** extend `admin/payouts/resolve` to accept `pending` rows; (and add an on-chain payout
  confirm path — watch the destination ATA — so genuine cash-outs auto-confirm).

---

## 🟠 Tier 1 — High (money stuck/lost)

- [ ] **T1-1 · Treasury SOL exhaustion silently breaks ALL onboarding + cash-out** *(both)*
  `apps/web/lib/umbra.ts:155` sends without checking treasury balance; nothing monitors it
  (`cron/monitor/route.ts:52-91` only counts DB rows). Fails closed with no alert.
  **Fix:** add `getBalance(TREASURY_PUBLIC_KEY)` to monitor + `sendAlert` below a threshold (~0.5 SOL).

- [ ] **T1-2 · Agent SOL not refilled on the deposit-sweep path** *(sibling of the by-hand finding)*
  `apps/web/app/api/webhooks/helius/route.ts:428` calls the agent-gas-paid sweep with no preceding
  `fundSubjectAddressIfNeeded`. A deposit to a drained agent strands in `uncertain` with the USDC
  already in the ATA.
  **Fix:** call `fundSubjectAddressIfNeeded(agent.etaAddress)` just before the sweep (mirrors cashout).

- [ ] **T1-3 · Provisioning funds SOL + registers BEFORE the DB row exists**
  `apps/web/app/api/agents/route.ts:71` — a DB insert failure orphans 0.05 SOL to a derived address
  whose `agentId` is never persisted; each retry mints a fresh UUID and **funds again**.
  **Fix:** insert the row first (`umbraStatus:'provisioning'`), then fund+register, then flip
  `active`. Idempotent funding then recovers on retry instead of orphaning.

- [ ] **T1-4 · Crash between `debitCap` and the pending-row INSERT orphans a cap debit**
  `apps/web/app/api/x402/sign/route.ts:164` commits the cap debit before the row exists; a crash
  leaves the cap moved with **no row** → invisible to reconcile and `confirmPendingTx`.
  **Fix:** wrap debit + INSERT in one `db.transaction()`, or INSERT the (no-queue-sig) row first so
  the existing orphan-pending dead-letter path catches it.

- [ ] **T1-5 · Cash-out ignores Umbra's own protocol withdrawal fee (~35 bps default)**
  `apps/web/app/api/merchants/me/cashout/route.ts:97` gates only on `gross > balance` and withdraws
  the full balance; the MPC callback verifies `balance >= amount + protocolFees` and fails a
  full-balance cash-out → the fee-sized tail becomes permanently unwithdrawable.
  **Fix:** query the Umbra `FeeSchedule` (or reserve a headroom buffer) when computing max withdrawable.

- [ ] **T1-6 · A spent-nullifier reverts the WHOLE claim batch**
  `apps/web/app/api/cron/claim-daemon/route.ts:160` — batches of ≤4 notes; one already-claimed leaf
  fails the batch and blocks up to 3 fresh payments (re-poisons next tick, no cursor).
  **Fix:** filter already-claimed leaves before batching (wire the SDK `nullifierStore`, Redis-backed).

- [ ] **T1-7 · `ALERT_WEBHOOK_URL` optional with no prod boot guard**
  `apps/web/lib/env.ts:44-48` + `env-consistency.ts` only enforce Redis. If the webhook is unset,
  alerting silently degrades to `console.error` — nobody is paged for wedged money.
  **Fix:** require `ALERT_WEBHOOK_URL` when `NODE_ENV === 'production'` in `env-consistency.ts`.

- [ ] **T1-8 · Seed/AUTH entropy floor is only `min(32)` chars**
  `UMBRA_AGENT_SEED_SECRET` (HMAC-keyed, not stretched) and `AUTH_SECRET` accept a weak 32-char
  string; the seed is the apex key for every derivation + balance decryption.
  **Fix:** require base64/hex decode to ≥32 random bytes (mirror the attestation secret's refine);
  doc `openssl rand -base64 48`.

- [ ] **T1-9 · Claim-daemon always returns 200 + has no liveness signal**
  `apps/web/app/api/cron/claim-daemon/route.ts:47,94` masks per-merchant failures (HTTP poller sees
  ok), only `console.warn`s, no heartbeat.
  **Fix:** persist last-successful-run; monitor alerts if stale or `failedBatches>0`; return non-200 on failure.

- [x] **T1-10 · Reconcile marks a timed-out deposit sweep `failed` (terminal)** — DONE (errored deposit → `uncertain`/re-sweepable via the `resweep` action).
  `apps/web/app/api/cron/reconcile/route.ts:155-192` flips queue-errored deposits to `failed`,
  contradicting the webhook's deliberate `uncertain`-is-recoverable bias; `failed` is terminal and
  admin-resolve only accepts `uncertain`.
  **Fix:** branch on `kind` — deposits go to `uncertain` (re-sweepable), only spends go to `failed`.

- [ ] **T1-11 · No monitor/alert for unswept merchant earnings**
  `apps/web/app/api/cron/monitor/route.ts:52-101` never checks earnings that landed but were never
  claimed (T0-4 produces zero pending/uncertain rows — the spend is `confirmed` from the agent side).
  **Fix:** alert when a merchant has confirmed earnings but ~0 encrypted balance for >N min, or on `failedBatches>0`.

- [ ] **T1-12 · Helius batch retry gated on `processed===0`** *(arch)*
  An unmatched in-window event in a partially-processed batch returns 200 → Helius never redelivers
  → silent dropped confirmation.
  **Fix:** return 503 for the whole batch if ANY event still needs retry (re-processing is idempotent).

- [ ] **T1-13 · `umbraStatus` is nullable** *(arch)*
  `schema.ts:97,234` — no `.notNull()`/default; the whole money model gates on `='active'`. A NULL
  row silently can never transact, with no error signal.
  **Fix:** `NOT NULL` + explicit default (`'registering'`); ensure provisioning always stamps it.

---

## 🟡 Tier 2 — Medium / Low (mostly self-heal or UX)

- [ ] **T2-1 · Just-credited balance reads 0 → spurious `insufficient_funds`** *(both)*
  `apps/web/lib/umbra.ts:225-240` returns `null` (not-yet-`shared`) and callers coerce to `0n`; the
  cash-out/spend gate rejects right after a deposit/claim. **Fix:** on `null`, return "balance still
  settling, retry shortly" instead of `insufficient_funds`. (Also worth a devnet check that swept
  deposits land in `shared`, not persistent `mxe`, mode.)
- [ ] **T2-2 · Idem lock not released on the pending path** → un-retryable for 24h even after
  reconcile reverts the cap. `sign/route.ts:250-263`. **Fix:** clear the Redis lock when reconcile reverts.
- [ ] **T2-3 · `safeRevertCap` not period-scoped** → a month-boundary reset during a slow mixer call
  lets the revert subtract from the wrong period. `sign/route.ts:384-402`. **Fix:** route all reverts
  through the period-scoped `revertCapForPeriod`; delete the unconditional variant.
- [ ] **T2-4 · Reconcile status-flip + cap-revert are non-atomic** → a crash strands the cap (self-heals
  at the monthly reset). `reconcile/route.ts:157-185`. **Fix:** one `db.transaction()`.
- [ ] **T2-5 · No dead-man's-switch on the monitor cron** → if the only alerting path stops, the
  silence is unalerted. `monitor/route.ts:46-112`. **Fix:** external missed-run alert / heartbeat ping.

---

## Architecture-level contradictions (root causes, from the arch review)

1. Truth-ownership of "did this spend settle" is assigned to Helius (can't see the mixer spend) and
   denied to reconcile (holds the only observable signal). → root of T0-1.
2. The cap ledger (sync) and the real ETA debit (async MPC) must agree but have **no positive
   cross-check** — reconcile can only fail/leave/dead-letter, never confirm. The "accept cap drift"
   call was costed against a rare event that is actually the common case (until T0-1 is fixed).
3. Two cap-revert implementations with different scoping (T2-3).
4. "hold the cap + tell agent don't-retry" vs "agent needs a usable header" collide on one path (T0-2).
5. `umbraStatus='active'` overloads two facts — "can receive new payments" vs "has claimable notes";
   a merchant deactivated between note-creation and claim strands the note. **Rule for beta:** sweep before deactivate.

---

## ✅ What's RIGHT (do not touch)

Two-ledger split (chain=money, DB=cap+audit; no balance column) · no secrets/keys in DB · recipient
pinning (agent→registered merchant; cash-out→on-file `payoutWallet`) · webhook token neutralized by
on-chain re-verification · layered idempotency with a Postgres backstop behind every Redis lock ·
treasury key bounded to transfer+ATA (can't touch USDC/ETA) · the 120s Helius-vs-INSERT race protocol.

## 🚫 Do NOT build (over-engineering the audits explicitly rejected)

- A worker queue / message bus / event sourcing for claim-daemon throughput — `ORDER BY lastClaimSweptAt`
  + higher cron frequency covers beta.
- Automated cap-vs-chain reconciliation machinery — once T0-1 makes `uncertain` rare, manual
  admin-resolve + a monitor alert on `uncertain>0` suffices.
- HSM / per-subject key isolation / session-revocation service — the single-operator custodial seed
  is the accepted premise. (Before *growth*: KMS + a key-epoch column.)
- A balance cache in front of `getEncryptedBalance` — on-chain is source of truth; a stale cache is
  strictly worse given the null-as-0 caveat.
- Splitting `txStatus` per-kind — add a machine-readable reason code on transitions into `uncertain` instead.
- Dropped as **false alarms**: "serverless deadline" findings (you run always-on `next start`, not
  serverless) and concurrent-funding double-spend (callers use fresh UUIDs; cash-out is locked).

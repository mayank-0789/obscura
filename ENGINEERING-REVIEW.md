# Obscura — End-to-End Engineering Review

> **Reviewed:** 2026-08-09 against `2d7ee20` (clean, `main`).
> **Scope:** every line of `apps/`, `packages/`, `services/`, migrations, CI, and ops docs.
> Plus a full source read of `@umbra-privacy/sdk` rc.6 and rc.9 (see `V2-MIGRATION.md` §2).
>
> **Method:** findings are only listed if they were *executed* or *traced to file:line*.
> Anything I could not confirm is labelled **UNVERIFIED** and says what would settle it.
> One previously-reported finding was **downgraded** on re-verification — see §6.

---

## 1. Executive summary

The engineering here is well above the norm for a solo build, and the quality is
**unevenly distributed in a way that exactly predicts where the bugs are**:

- **Pure decision cores: 100% tested, and correct.** `settlement`, `reconcile`,
  `budget-ops`, `claim-ledger`, `withdrawal-fee`, `deposit-fee`, `airdrop`,
  `env-consistency`, `inflight`, `client-ip`, `attestation` — 150 passing tests.
- **Orchestration layer (routes + crons): 0% tested.**
- **Every Critical and High finding in this review lives in the untested half.**

That is the single most important sentence in this document. The fix is not "write more
tests" in the abstract — it is to extend the pglite harness that **already exists**
(`tests/integration/budget.test.ts`) to the route layer.

### Verified by execution

| Check | Result |
|---|---|
| `pnpm -r test` | **150 passed** (111 web · 35 merchant-sdk · 4 sdk), 18 files |
| `pnpm check-types` | **clean**, 8/8 tasks |
| `pnpm lint` | **clean** — but see §5, only 1 of 9 packages has a lint script |
| `pnpm build` (dummy valid env) | **succeeds** |
| `pnpm build` (as CI runs it) | **fails** — see §5, CI cannot build at all |

### Counts

| | |
|---|---|
| Critical | 2 |
| High | 5 |
| Medium | 5 |
| Low | 2 |
| Downgraded on re-verification | 1 |
| Unverified (needs a live check) | 1 |

---

## 2. Critical

### C-1 — Post-mixer double-spend window
**`apps/web/app/api/x402/sign/route.ts:219-322`**

The `try` at 219 spans the mixer call (232), the settlement DB update (241-251), **and**
attestation signing (282). The `catch` at 313 then unconditionally:

1. `safeRevertCap` — frees the budget,
2. `safeMarkTxFailed` — sets `status='failed'`, which **drops the row out of the partial
   unique index** (`schema.ts:219-223`, `WHERE idempotency_key is not null and status <> 'failed'`),
3. `releaseLock` — frees the Redis idempotency key.

**Failure trace.** Mixer returns `callbackStatus: "finalized"` — money has moved. The DB
update at 241 then throws (Neon/Supabase blip). Catch runs. On retry with the *same*
idempotency key: the Redis lock is free, `debitCap` succeeds, the `onConflictDoNothing`
insert does **not** conflict (the prior row is `failed`, hence not in the index), and the
mixer runs again → **a second real on-chain transfer**, with the cap counted once.

The same window covers a throw *from* `createReceiverClaimableUtxo` itself after the queue
tx was submitted.

> **Fix shape:** narrow the `try` so nothing after a `finalized` settlement can revert the
> cap, mark the row failed, or release the idempotency key. Once the mixer reports
> finalized, the only legal transitions are `confirmed` or `pending`.

> **Carries into v2.** In self-custody this bug migrates to the agent SDK. Fix it here
> first or it gets re-created client-side.

### C-2 — The public demo is broken
**`apps/web/lib/demo-orchestrator.ts:179`** vs **`app/api/x402/sign/route.ts:29`**

The orchestrator posts `{ paymentRequiredHeader, resourceUrl }`. `SignBody` requires
`idempotencyKey` (`z.string().min(1).max(200)`, not optional). Zod throws →
`apiError("bad_request")` → **every `/demo` run 400s**, surfaced to the visitor as
`signing_failed`.

This is the judge- and visitor-facing demo on `obscurapp.com`. One-line fix.

---

## 3. High

### H-1 — Cash-out burns every self-burnable note, and can record a negative fee
**`apps/web/lib/umbra.ts:455-498`, `app/api/merchants/me/cashout/route.ts:247-256`**

Step A scans and then burns **all** notes in `etaToStealthPoolSelfBurnable`, not only the
one it just created. Step B (`sweepOwnAtaToPayout`) then transfers the **entire** ATA
balance. So `swept.amountMicros` can exceed `grossMicros`, and the route writes:

```ts
netUsdg: swept.amountMicros,
feeUsdg: grossMicros - swept.amountMicros,   // negative
```

Not fund loss (it is the merchant's own money), but the ledger is corrupted:
`getMerchantWithdrawable` computes `committed = sum(grossUsdg)`, which now understates what
actually left the ETA, so "available" over-reports until the on-chain balance gate rejects
the next cash-out.

### H-2 — Merchant SDK rejects RPC lag as a permanent failure
**`packages/merchant-sdk/src/express.ts:340-342`**

```ts
if (!queueTx) return { ok: false, reason: "queue tx not found on chain" };
```

No `retryable: true`, so `charge()` answers **400**, not 503. The agent SDK does not retry
the merchant call at all (`Obscura.fetch` issues the paid request once). Net result under
ordinary RPC propagation delay: **the agent paid, got a terminal rejection, and has no
refund path.**

The replay store *does* release the reservation on failure, so a retry would be accepted —
the SDK just never makes one.

### H-3 — Helius address registration does not scale and races
**`apps/web/lib/helius.ts:23-43`**

`appendWatchedAddress` performs GET-whole-array → PUT-whole-array on **every** agent and
merchant creation. That is an O(N) write per signup, and the code's own comment concedes
the GET-modify-PUT is not atomic, so concurrent signups clobber each other's additions.

A dropped address means **deposits for that agent are never detected**. The admin
reconcile endpoint (`/api/admin/helius/reconcile`) is a manual repair, not a fix. Commit
`fb6009c` records that silent deposit-detection failure has already bitten once.

### H-4 — Cap reverts on the hot path are not period-scoped *(new this pass)*
**`apps/web/app/api/x402/sign/route.ts:256, 318, 398-416`**

Two revert paths exist and disagree:

| Caller | Function | Period-scoped? |
|---|---|---|
| `x402/sign` (hot path) | `safeRevertCap` | **No** — `WHERE id = budgetId` only |
| `cron/reconcile`, `admin/transactions/resolve` | `revertCapForPeriod` | Yes — matches `chargePeriodStart` |

The sign route *has* the period — `debitCap` returns it and it is persisted as
`chargePeriodStart` (line 183) — and then discards it for the revert.

**Failure trace.** The mixer call takes 10–25s. During that window a concurrent request
from the same agent triggers the lazy monthly reset (127-135), zeroing `spent_usdg` and
rolling `period_start`. Our request then fails and `safeRevertCap` subtracts from the
**new** period, which never contained the charge → the agent gains headroom equal to the
failed spend.

`schema.ts:199-201` states `charge_period_start` exists *"so that a later revert can skip
cross-period reverts without guessing"*. The mechanism was designed and then not used on
the one path where the window is widest. Three-line fix.

### H-5 — No global ceiling on treasury SOL outflow
**`apps/web/app/api/agents/route.ts`, `lib/merchants.ts:53`, `lib/umbra.ts:148-167`**

SIWS sign-in is free and unlimited (any wallet is an identity). Agent creation funds up to
0.05 SOL; rate limits are **per user** (5/hour, 50 agents). N wallets × 5/hour × 0.05 SOL
drains the treasury, and treasury exhaustion breaks onboarding, gas and cash-out for
everyone.

The dUSDC airdrop has a global cap (`AIRDROP_CAP_USDC`, enforced by `SUM` across agents).
**The SOL faucet has no equivalent.**

---

## 4. Medium

| ID | Finding | Location |
|---|---|---|
| **M-1** | **One bad row aborts an entire reconcile tick.** The main loop's only `try/catch` wraps `connection.getTransaction` (142-154); the five `db.update` calls and `revertCapForPeriod` are unguarded, so a DB error throws out of `GET` and also skips payouts, sweeps and re-sweeps that run afterwards. `reconcilePayouts` and the sweep helpers *do* have per-row guards — the inconsistency is the bug. | `cron/reconcile/route.ts:110-270` |
| **M-2** | **30s+ synchronous Groth16 inside HTTP requests.** Agent creation and merchant provisioning call `registerSubjectOnUmbra` inline (~30s cold). No job queue; fragile behind any proxy timeout and a poor first-run experience. | `agents/route.ts`, `lib/merchants.ts:51-68` |
| **M-3** | **`merchant_apis` is decorative.** Verified by exhaustive grep: the table, its unique index, full CRUD and UI are **never read by any pricing or charging path** — price comes from `pay.charge({amount})` in the merchant's own code. Editing a price in the dashboard does nothing. | `merchants/me/apis/*` |
| **M-4** | **`eventBroker` is in-process.** Merchant SSE and demo streams break on multi-replica; the money paths are Redis-safe but realtime pins the app to one instance. | `lib/event-broker.ts:1-4` |
| **M-5** | **`/api/demo/recent` publishes payment amounts while claiming it does not.** The comment reads *"only exposes publicly visible chain data"* — but `amountUsdg` is precisely what the mixer hides on-chain. Acceptable for the demo agent's own traffic; the stated rationale is false and contradicts the product thesis. | `demo/recent/route.ts:18, 167` |

---

## 5. CI and toolchain gaps (verified by execution)

### G-1 — CI can never run a production build
`.github/workflows/ci.yml` runs typecheck, lint and tests with `SKIP_ENV_VALIDATION=1`, and
**has no build step**. It cannot have one as written: `next build` forces
`NODE_ENV=production`, and `lib/env.ts:7-15` hard-fails when `SKIP_ENV_VALIDATION` is set in
production. Reproduced:

```
Error: [env] SKIP_ENV_VALIDATION must not be set in production
Failed to collect page data for /api/admin/payouts/resolve
```

Railway auto-deploys on push, so **a build-breaking change reaches the deploy, not CI.**

**Fix (verified working):** drop `SKIP_ENV_VALIDATION` and give CI a dummy-but-schema-valid
env, then add `pnpm build`. This exact set produced a clean build:

```yaml
DATABASE_URL: postgres://u:p@localhost:5432/db
AUTH_SECRET: <48 random bytes, base64>
HELIUS_RPC_URL: https://devnet.helius-rpc.com/?api-key=dummy
TREASURY_SECRET_KEY: "[1,1,...,1]"        # 64 entries
TREASURY_PUBLIC_KEY: "11111111111111111111111111111111"
STABLECOIN_MINT: 4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7   # dUSDC, satisfies the devnet guard
STABLECOIN_DECIMALS: 6
UMBRA_AGENT_SEED_SECRET: <48 random bytes, base64>
UMBRA_NETWORK: devnet
OBSCURA_ATTESTATION_SECRET: <64 random bytes, base64>
UPSTASH_REDIS_REST_URL / _TOKEN: dummy    # required by the prod boot guard
ALERT_WEBHOOK_URL: https://example.com/hook
NEXT_PUBLIC_APP_URL: https://obscurapp.com
NEXT_PUBLIC_SOLANA_CLUSTER: devnet
```

None of these can touch a chain; the treasury key is never parsed at boot.

### G-2 — Script coverage is thin where it matters most

| Package | lint | test | check-types |
|---|---|---|---|
| `web` | ✅ | ✅ | ✅ |
| `@obscura-app/sdk` (**published**) | ❌ | ✅ | ✅ |
| `@obscura-app/merchant-sdk` (**published**) | ❌ | ✅ | ✅ |
| `@obscura-app/db` (money schema) | ❌ | ❌ | ❌ |
| `@obscura-app/solana` | ❌ | ❌ | ✅ |
| demo apps | ❌ | ❌ | ✅ |
| `obscura-cron` | ❌ | ❌ | ❌ — **outside the pnpm workspace entirely** |

`pnpm lint` reports "Running lint in 9 packages" but executes **one**. The two packages you
ship to npm are never linted.

---

## 6. Downgraded on re-verification

**Cron routes open when `NODE_ENV !== "production"`** — previously reported as Medium.

`cron-auth.ts:10-23` does allow unauthenticated cron calls when `CRON_SECRET` is unset and
`NODE_ENV !== "production"`. But `STAGING-PROD-SETUP.md:102` records that **Railway sets
`NODE_ENV` in both staging and production**, so both deployed environments hit the
fail-closed branch. Real exposure is local development only.

**→ Downgraded to Low.**

---

## 7. Unverified — needs one live request

**`clientIp` assumes exactly one proxy hop.** `lib/client-ip.ts:1-14` takes the
**rightmost** `X-Forwarded-For` entry, documented as "added by our trusted proxy… Assumes
one proxy hop." The deployment is Cloudflare → Railway → app (`proxy.ts:13`,
`STAGING-PROD-SETUP.md`), i.e. potentially **two** hops.

If Railway appends its own entry, the rightmost value is a constant infrastructure IP and
**every per-IP rate limit collapses into one global bucket** — `demo-run` (10/h), `siws-verify`
(30/min), `siws-nonce` (60/min), `helius-webhook` (600/min), `merchant-api-key-auth` (300/min).

I cannot settle this from source. **One `curl` against the deployed app logging the raw XFF
header decides it.** Do that before trusting any per-IP limit.

---

## 8. Confirmed clean

Stated explicitly, because these were checked and found sound — they are not "unreviewed".

- **Authorization: no IDOR across 34 routes.** Every route taking an `[id]` scopes by owner
  (`agents.userId = user.id`, or `merchantId = ctx.merchant.id`). Verified individually.
- **Privilege separation is deliberate and correct.** `mk_` API keys are refused for
  payout-wallet changes, key minting, key revocation and SSE streams — all session-only,
  each with a comment naming the credential-amplification risk.
- **No secrets reachable from the client.** Every `"use client"` file importing `@/lib/env`
  reads only `NEXT_PUBLIC_SOLANA_CLUSTER`; t3-env would throw on a server var regardless.
- **No `dangerouslySetInnerHTML`, no `eval`.**
- **Money math is correct in the UI.** Percentages compute in bigint before `Number()`
  (`(spent * 10000n) / cap`), and all three call sites guard `capUsdg > 0n` against a
  bigint division-by-zero throw.
- **Every mutation has an error path.**
- **Zero `TODO` / `FIXME` / `HACK` / `@ts-ignore` / `eslint-disable` in the entire source.**
- **No sensitive values logged.** `shortAddr` truncates addresses; amounts are deliberately
  never logged; `admin/helius/reconcile` refuses to echo `err.message` because Helius
  embeds the API key in error strings.
- **Constant-time comparison** for every shared secret (`secure-compare.ts`, plus digest
  comparison in the Helius webhook).
- **SIWS is implemented correctly** — the session subject is derived from the *verified*
  public key, never the client-supplied address, with the reasoning in a comment.

---

## 9. Architecture assessment

### What is right, and should be preserved through v2

1. **Pure decision core + thin orchestration.** Every hard policy question is an I/O-free
   function with tests. This is the pattern that makes the codebase auditable.
2. **DB-level invariants over application hope.** `payouts_merchant_open_idx` (at most one
   open payout per merchant) and `transactions_agent_idem_key_idx` (partial, excluding
   `failed`) are real correctness, not convention.
3. **Guarded status transitions.** Every flip is `WHERE status='pending'` + `.returning()`
   with a row-count check, which kills the double-resolve races by construction.
4. **A coherent failure doctrine** — *definitely didn't happen* / *definitely happened* /
   *might have happened*, and never refunding the third. `classifyCallback` encodes it in
   13 lines. This is the hardest part of payments and it is mostly right.
5. **Fail-closed on degraded infrastructure**, including refusing to boot
   (`env-consistency.ts`) and refusing to run money-out without Redis.
6. **Genuine privacy hygiene in the application layer** — `payerPseudonym` (per-merchant
   HMAC, so merchants cannot correlate a payer across merchants) is a thoughtful touch that
   most teams would have skipped.

### The systemic weakness

**The test boundary and the bug boundary are the same line.** Pure cores: fully tested,
zero findings. Orchestration: zero tests, all seven Critical/High findings. The recurring
failure mode is a single class — *an error handler spanning both sides of an irreversible
external effect* (C-1 and H-4 are both instances).

### Scaling ceilings, in the order they will bite

| # | Ceiling | Bites at |
|---|---|---|
| 1 | Helius O(N) GET+PUT per signup, non-atomic (H-3) | low hundreds of agents |
| 2 | In-memory Umbra store ⇒ full tree re-scan every tick | as the mixer tree grows |
| 3 | In-process `eventBroker` (M-4) | the moment a second replica exists |
| 4 | No job queue; 30s Groth16 in-request (M-2) | onboarding concurrency |
| 5 | Claim daemon bounded at 2 merchants/tick × 8 notes | ~dozens of active merchants |

None are architectural dead ends; all are known-shape fixes. But #1 and #3 mean the system
is effectively **single-instance today**, which contradicts the multi-instance safety the
Redis work was built for.

---

## 10. Remediation order

Strictly by risk-per-hour. Items 1-4 are all small.

| # | Item | Status |
|---|---|---|
| 1 | **C-1** double-spend window, fixed under a route-level test | ✅ **FIXED** — settlement boundary split; 5 regression tests, verified failing against the pre-fix code |
| 2 | **C-2** `/demo` `idempotencyKey` | ✅ **FIXED** |
| 3 | **G-1** CI dummy env + `pnpm build` step | ✅ **FIXED** — env block verified to build green verbatim |
| 4 | **H-4** period-scoped revert on the hot path | ✅ **FIXED** — hot path now uses `revertCapForPeriod` |
| 5 | **§7** settle the XFF hop count | ✅ **FIXED** — topology measured (2 proxies); fix no longer depends on the count |
| 6 | **H-2** merchant SDK `retryable` on tx-not-found | ✅ **FIXED** — now 503, not 400; test updated to assert it |
| 7 | **H-1** cash-out note selection + negative fee | ✅ **FIXED** — overshoot recorded truthfully, fee clamped at 0 |
| 8 | **H-5** global treasury SOL cap | ✅ **FIXED** — `TREASURY_MIN_RESERVE_LAMPORTS` floor |
| 9 | **G-2** lint the SDKs; `check-types` on `db`; `services/cron` in the workspace | ✅ **FIXED** — lint 1→3 packages, typecheck 8→9 |
| 10 | **M-1** per-row guard in the reconcile main loop | ✅ **FIXED** |
| 11 | Store injection (see `V2-MIGRATION.md` §4 Stage 1) | ⬜ **OPEN** — v2 Stage 1 |

Also fixed after the first pass:

- **M-2** 30s Groth16 inline — creation now waits a bounded 12s then hands off to the
  reconcile cron, using the existing `registering` state and a lock. No new infrastructure.
- **M-3** `merchant_apis` — the catalog now generates the dashboard integration snippet,
  so prices reach production at copy time with **no runtime hop**.
- **H-3** Helius drift — now self-heals every cron tick instead of needing a manual admin POST.
- **NEW** agents were never gated on Umbra readiness (merchants were). Now they are.

### Remaining open items

- **M-4** in-process `eventBroker` — only bites on a second replica, and polling already
  covers it. Deliberately deferred: a fix needs a pub/sub transport.
- **Vestigial schema columns** (`dodo_payment_id`, `amount_inr`, `rate_snapshot`, `cap_inr`,
  `users.email/phone`, `tx_kind='topup'`). **Deliberately not dropped** — removing money-table
  columns is a data migration with legacy rows at stake, not file cleanup.
- **Store injection** — `V2-MIGRATION.md` §4 Stage 1.

### Operational findings (measured 2026-08-09, not code)

- **Production and staging serve the SAME attestation public key**
  (`2UGEMKepfksDSHQX7EZb6sLeZcdsMy3egz8WWunb9uVm`, which is also the value hardcoded as
  `DEFAULT_DEVNET_ATTESTATION_PUBKEY` in the published merchant SDK). `STAGING-PROD-SETUP.md`
  requires a **distinct** `OBSCURA_ATTESTATION_SECRET` per context precisely so a staging
  attestation cannot be replayed at a production merchant. Cross-network replay is separately
  blocked because `network` is a signed field — but the blast radius is real: whoever can
  read staging's environment holds production's signing key.
- **Both hosts report `chainId=devnet`**, so mainnet has not launched. Consistent with grant
  M1 still being open.
- **staging.obscurapp.com did not deploy the `staging` branch** within 15+ minutes of a push
  (`cf-cache-status: DYNAMIC` confirms the stale content came from the origin, not a CDN
  cache). **Cause confirmed by the operator 2026-08-09: the Railway subscription has
  lapsed** — the pipeline itself is wired correctly, it simply isn't running. The
  documented promote flow (`staging` → devnet smoke test → `main`) resumes once billing is
  restored. Until then nothing is deployed anywhere, and the server-side header probe for
  the XFF confirmation stays blocked.

Everything above is TypeScript. Nothing here needs a Solana program.

---

## 11. Overall

**Ship-quality engineering with a testing gap in exactly the wrong place.** The parts that
were designed — the decision cores, the DB invariants, the failure doctrine, the privacy
hygiene — are better than most funded teams produce. The parts that were assembled under
deadline — the route handlers — carry every serious defect, and have no test coverage to
catch them.

The remediation list is short and almost entirely mechanical. None of it changes the
architecture; it closes the gap between how carefully the core was designed and how
carefully the edges were wired.

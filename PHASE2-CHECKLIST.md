# Phase 2 — RELIABLE · Progress Checklist

> Branch: `beta-launch`. Theme: don't lose money. Tests-first (vitest now wired).
> Withdraw/cash-out is intentionally OUT of this pass (parked separately).

Legend: `[ ]` todo · `[~]` in progress · `[x]` done (tested+verified) · `[—]` deferred

## Foundation
- [x] **Test runner** — vitest in `apps/web` + both SDK packages (`pnpm test`).
- [x] **Money-path integration harness** — pglite (in-process Postgres) test DB that
  applies the real Drizzle migrations (`tests/helpers/test-db.ts`). Cap ops extracted
  to `lib/budget-ops.ts` (injectable `DB`), wired into `x402/sign` + reconcile, and
  integration-tested against real Postgres (atomic over-cap reject, period-aware
  revert). 48 tests total across the repo.

## Ship-stoppers (the gate)
- [x] **S1 — reconcile must not confirm on queue-tx success** — `lib/reconcile.ts`
  (`decideReconcileAction`, unit-tested) + wired into `cron/reconcile/route.ts`.
  Reconcile now only fails+reverts on a failed queue tx; confirmation is owned by
  the Helius webhook (Option A). 4/4 tests green, type-check green.
- [x] **S2 — merchant verifies an Obscura-signed attestation** (the mixer hides
  recipient/amount on-chain, so on-chain binding is impossible — verified in the
  Umbra docs). Implemented as a **signed certificate**:
  - Backend signs each payment (network/asset/amount/recipient/resource/queueSig/
    attestedAt) with an ed25519 key → `lib/attestation.ts` (`signAttestation`),
    wired into `x402/sign`; env `OBSCURA_ATTESTATION_SECRET`; keygen at
    `apps/web/scripts/gen-attestation-key.ts`.
  - Merchant SDK verifies the signature against Obscura's published pubkey +
    freshness + in-window single-use → `merchant-sdk/src/attestation.ts`
    (`verifyAttestation`), wired into `verifyEnvelope`; new required config
    `obscuraAttestationPublicKey`.
  - **Golden test vector pinned identically in both packages** so the canonical
    message can't drift. 18 tests total green (web 6, merchant-sdk 12), all
    packages type-check + build, demo-merchant updated.
  - No agent-SDK change needed (it forwards the envelope unchanged).
  - **Residual (documented):** exact amount is *attested by Obscura*, not provable
    on-chain (mixer) — custodial trust, per plan item 8. **Durable cross-instance
    single-use store** for the decentralized SDK is still in-memory (seam noted) →
    track as hardening below.
- [x] **S2 audited** — 3 agents (impl correctness, breaks-nothing, Umbra-docs
  premise). All PASS / premise sound. Fixes applied from findings: extracted
  testable `checkAttestation` (+ freshness/skew tests), future-dated skew guard,
  documented cross-instance limit, updated all primary merchant snippets + README
  options table to include `obscuraAttestationPublicKey`. 18 SDK + 6 web tests green.

- [ ] **S2 follow-up: durable cross-instance replay store** for the merchant SDK
  (currently in-memory `seenQueueSigs` + a freshness window; fine single-instance).
## S2 comprehensive audit (workflow, 38 agents) — verdict: ship-with-fixes
Fixes applied from the audit:
- [x] Corrected misleading "dead-letter sweep exists" comments (reconcile.ts, route.ts).
- [x] **Publish the attestation pubkey** — `getAttestationPublicKey` + public
  `GET /api/attestation-key` (merchants were otherwise blocked). TDD'd (web 7/7).
- [x] `.env.example`: added required `OBSCURA_ATTESTATION_SECRET` (+ keygen note).
- [x] Demo + deploy docs: added `OBSCURA_ATTESTATION_PUBKEY`.
- [x] All doc snippets (pricing/networks/deploy + READMEs + in-app card) now include
  the required field.
- [x] Robustness nits: fail-fast env refine on the 64-byte secret; canonical-amount
  regex in `validateRequirements`.
Still open from the audit:
- [x] `verifyEnvelope` integration tests — 7 tests (valid accept + amount/recipient
  mismatch, missing/forged attestation, replay-hit, missing on-chain tx) with a
  signed envelope + mock Connection. `verifyEnvelope` exported for tests.
- [x] Minor test nits — clock-skew boundary (within-tolerance accept, just-past
  reject) + `buildResourceUrl` host precedence/localhost-fallback branches.
- (the stranded-pending dead-letter is the 🚨 money item above)
- [x] **Finalization-gate edge** — `lib/settlement.ts` `classifyCallback`: a
  `pruned` callback (computation dropped → nothing moved) now fails + REFUNDS the
  cap immediately; `timed-out`/unknown stays pending (may land async, never wrongly
  refunded). Reduces stranded-cap cases. TDD'd (web).
- [x] **S3 — merchant SDK resource-URL trust-proxy** — `packages/merchant-sdk`.
  Added `trustProxy` config (default off); `buildResourceUrl` honors
  `X-Forwarded-Proto` only when enabled. TDD'd (4/4) + check-types green. Set up
  vitest in the merchant-sdk package.

## Money-correctness (after ship-stoppers)
- [x] Validate `payTo` is an active registered merchant before minting the note —
  `x402/sign` now rejects an unregistered/inactive recipient before any cap debit.
- [x] Dodo webhook double-deposit race fix — per-payment Redis lock around
  `creditAgentForPayment` serializes concurrent/duplicate deliveries; backstopped
  by `transactions` UNIQUE(dodo_payment_id) + the existing-tx no-op check.
- [x] 🚨 **Dead-letter for stranded pending spends** (was the S2-audit MUST-FIX) —
  added `uncertain` tx status (schema + migration `0004`, offline-generated, no
  backfill). Reconcile now has no upper age bound and oldest-first: aged-out
  (>24h) pending spends whose queue tx didn't error are marked `uncertain` for
  manual review — never a wrong cap-revert. Decision TDD'd (`decideReconcileAction`
  + `agedOut`, web 10/10). Apply via `drizzle-kit push`/migrate to the fresh DBs.
- [x] Skip cap-revert across a period boundary — reconcile only reverts when the
  budget's `periodStart <= tx.createdAt` (i.e. the spend belongs to the current
  period). No migration needed (uses existing `createdAt` vs `periodStart`).
- [~] Agent SDK: post-send `network_error` terminal ✅ (TDD, `isRetryableSignError`,
  4/4 tests) + durable idempotency key — now largely covered: the Redis in-flight
  fingerprint guard dedups retries cross-instance, and `network_error` is terminal.
  A deeper tx-table idempotency check remains a follow-up.
- [x] Re-derive `cap_usdg` from `cap_inr` on period reset — done; FX re-quote only
  runs when a reset is actually due (not on the hot path).
- [x] Merchant earnings: exclude queue-only-confirmed rows — RESOLVED BY S1.
  Reconcile no longer rubber-stamps, so every `confirmed` spend is a real
  Helius-observed settlement; the earnings SUM is already correct.
- [x] **Helius webhook confirm `status='pending'` guard** — `webhooks/helius/route.ts`
  the confirm UPDATE is now atomic on `status='pending'`, so a late transfer can't
  resurrect a `failed`/cap-reverted row. *(Found during S1 verification.)*
- [ ] **Resource-URL `Host` is trusted unconditionally** — `merchant-sdk/express.ts:~317`
  `trustProxy` gates only the proto, not Host. Pre-existing (not introduced by S3);
  low severity since challenge+verify use the same computed value. Track for v2.

## Multi-instance / reliability
- [x] In-flight double-spend guard → Redis — `lib/inflight.ts` (store-agnostic,
  unit-tested) + Redis-backed store (Upstash SET NX + agent counters) with
  in-memory fallback; wired into `x402/sign`. Dedup + per-agent cap now hold
  across instances.
- [x] Lock the claim daemon (one run per merchant) — Redis per-merchant lock
  (`tryAcquireLock`/`releaseLock`) around `claimForMerchant`; in-memory no-op in dev.
- [ ] SSE connection counters → Redis + caps

## Abuse hardening
- [x] Rate limits keyed off trusted proxy IP (not raw XFF) — shared `clientIp`
  helper takes the rightmost XFF entry (trusted edge), used by demo/run + helius
  webhook. TDD'd (web). Assumes a single trusted proxy (Railway).
- [—] Demo SSE per-IP + global cap / SSE per-merchant counter → Redis — DEFERRED
  (soft connection caps; correct long-lived-connection counting in Redis needs a
  heartbeat-TTL design). In-process caps are fine single-instance.

## Monitoring
- [x] Alerting on stuck/in-flight payments — `GET /api/cron/monitor` (read-only)
  counts pending spends/topups older than 30m + `uncertain` rows and logs an
  error-level ALERT when money is wedged (wire log-aggregation alerting to it).

## Out of this pass
- [—] User cash-out / refund + withdraw path — parked (see `UMBRA-WITHDRAW-FINDINGS.md`)

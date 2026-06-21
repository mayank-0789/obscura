# Phase 1 — SECURE · Progress Checklist

> Branch: `beta-launch`. Theme: stop leaking private info + protect secrets.
> Source of truth for what's done. Updated as work lands.

Legend: `[ ]` todo · `[~]` in progress · `[x]` done · `[—]` deferred (with reason)

---

## Items

- [—] **#1 Encrypt the payment graph** — `transactions.counterparty / merchantHost / amountUsdg`
  - **DEFERRED — needs design + depends on deferred secret-manager work.**
  - Why: `counterparty` and `amountUsdg` are used in SQL `WHERE =` and `SUM()`
    (`merchant-queries.ts:20-26,77`, the Helius matcher, partial index
    `transactions_counterparty_confirmed_idx`). Naive column encryption **breaks
    merchant earnings + payment confirmation**. Requires a real design: a blind/HMAC
    index for equality lookups on `counterparty`, app-layer or denormalized
    aggregation for amounts, and an encryption key — which should live in the
    secret manager (the item we're doing later).
  - **Plan:** tackle alongside the secret-manager work so the key story is solved once.

- [ ] **#3 Master seed → secret manager** — DEFERRED by request (do later). Plan already drafted.

- [x] **#6 Constant-time cron secret compare** — `cron-auth.ts`
  - Extract shared `constantTimeEqual` util, reuse in cron + admin route. Raise
    `CRON_SECRET` min length 16 → 32 in `env.ts`.

- [x] **#7 Rate-limit `/api/auth/sync`** — added `checkLimit("auth-sync", sub, 30, "1 m")`.

- [x] **#5 Pseudonymize payer id** — `merchants/me/transactions/route.ts`
  - New `lib/pseudonym.ts`: `payerPseudonym(merchantId, agentId)` = HMAC keyed by
    a subkey derived from `AUTH_SECRET` (domain-separated → no new env var).
  - Response field renamed `agentId` → `payerRef`; updated hook type +
    `recent-payments-list`. Server-side `uniquePayersCount` (countDistinct) is
    unaffected (no per-row id leak).

- [x] **#2 Redact logs** — new shared `lib/log-redact.ts` (`shortAddr`); `umbra.ts`
  refactored to use it (removed its private copy). Redacted:
  - `umbra.ts` sol-fund (×3 addr), deposit (dropped `amountMicros`).
  - `dodo/webhook` success path: dropped paise/rate/micros/USD amounts; truncated
    `etaAddress`; payment.failed dropped amount.
  - `helius/webhook` no-match warn: truncated to/from addresses, dropped amount.
  - `x402/sign` + `reconcile` already clean (only internal ids + public sigs).
  - **Accepted exceptions:** refund/dispute operator logs keep amounts (rare,
    needed for manual resolution); `transactions.memo` may hold a refund amount —
    closes with #1 (graph encryption).

- [x] **#4 Honest trust doc** — `TRUST-MODEL.md` (custodial, protected-against-whom
  table, what's NOT protected, known gaps, v2 direction).

---

## Out of scope for Phase 1 (tracked elsewhere)
- Money-path tests + CI = Phase 2 item #5 (no test runner configured yet).

## Verification gates
- [x] `pnpm --filter web check-types` — passes
- [x] `pnpm --filter web build` — compiles, all routes generated
- [~] `pnpm --filter web lint` — clean for Phase 1 changes; **1 pre-existing
      warning** (`marketing/logo.tsx` `<img>`) trips `--max-warnings 0`. See audit.

## End-to-end code-quality audit (after fixes land)
- [x] Quality / maintainability / dead-code / staleness sweep → **`CODE-QUALITY-AUDIT.md`**
      (3 parallel auditors, headline findings hand-verified; corrected a wrong
      "remove snarkjs" call — it's a required peer dep).

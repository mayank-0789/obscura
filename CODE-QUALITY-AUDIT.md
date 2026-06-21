# Obscura Code-Quality Audit — 2026-06-21

> End-to-end quality / maintainability / staleness sweep (branch `beta-launch`).
> Three parallel auditors (dead-code, maintainability, frontend+SDK); headline
> findings re-verified by hand. **Quality only** — security lives in
> `BACKEND-AUDIT.md`, and findings already tracked there are not repeated.
>
> Verdict: the codebase is healthy. No dead files, no unused exports, no
> TODO/FIXME debt, env vars all used. Findings are refinements (duplication,
> a dead table, stale docs), not bugs.

---

## ✅ Corrected during verification

- **`snarkjs` is NOT an unused dependency.** It is a declared **peerDependency**
  of `@umbra-privacy/sdk@5.0.0-rc.6` (`peerDeps: {"snarkjs":"^0.7.6"}`). The app
  must declare it; keep it. `UMBRA-DEPS.md` is correct to list it. *(An auditor
  flagged it for removal — that would have been wrong.)*

---

## HIGH — worth doing

- **Lint gate is red on a pre-existing warning** — `components/marketing/logo.tsx:10`
  uses `<img>` (`@next/next/no-img-element`); `eslint --max-warnings 0` fails on it.
  From the recent "updated logo" commit, not the Phase 1 work. *Fix:* swap to
  `next/image` (needs width/height) or, if intentional, a scoped eslint-disable
  with a reason. Until then `pnpm lint` is non-green.

- **Dead replay table `x402_nonces`** — `packages/db/src/schema.ts:290-312` (+ type
  exports `:341-342`). Zero reads/writes anywhere; the real guard is the in-memory
  `seenQueueSigs` map in the merchant SDK. Already flagged in `BACKEND-AUDIT.md` and
  the beta plan. *Fix:* decide once — either wire it for durable cross-instance
  replay protection (Phase 2) or drop the table + its misleading "hourly TTL cron"
  comment. Don't leave a dead defense that reads as a control.

## MEDIUM — maintainability

- **Cursor codec duplicated** — `lib/agent-queries.ts:8-30` and
  `lib/merchant-queries.ts:43-67` are byte-for-byte the same base64url-JSON
  encode/decode with renamed types. *Fix:* extract `lib/cursor.ts`
  (`encodeTxCursor`/`decodeTxCursor`, shared `TxCursor`).

- **`shortAddr` defined twice, divergently** — `lib/log-redact.ts:9` (prefix-6) vs
  `lib/demo-orchestrator.ts:322` (4…4). Same address renders differently in logs.
  *Fix:* keep the `lib/log-redact.ts` one; delete the local copy (add an optional
  4+4 mode if the demo genuinely wants it). *(Introduced/surfaced by the Phase 1
  log-redaction work — good to close now.)*

- **Inline Solscan URLs instead of `lib/solscan.ts`** — `solscanTxUrl()` exists and
  is used elsewhere, but cluster-aware URLs are rebuilt inline in
  `components/dashboard/recent-spends-list.tsx:58-62` and
  `app/demo/demo-client.tsx:501-505`. *Fix:* call `solscanTxUrl()` in both.

- **Client IP extraction duplicated** — `app/api/demo/run/route.ts:135-139`
  (`!` assertion) vs `app/api/webhooks/helius/route.ts:61-64` (`?.`). Both trust
  `X-Forwarded-For` (the security side is in `BACKEND-AUDIT.md`). *Fix:* one
  `lib/request-ip.ts` helper, fix both at once.

- **Two near-identical reveal-key cards** — `components/dashboard/reveal-api-key-card.tsx`
  and `components/merchants/reveal-merchant-key-card.tsx` share the beforeunload
  guard + copy logic, with drifted timeouts (1500ms vs 1400ms). *Fix:* one
  `<RevealKeyCard>` with props (`acknowledgeCheckbox`, `timeoutMs`).

- **react-query cadence is ad-hoc across ~20 hooks** — `staleTime`/`refetchInterval`
  chosen per-hook (`use-merchant-keys` sets neither). *Fix:* a small
  `QUERY_PRESETS` (fast-polling / slow / poll-once) in one place.

- **Raw `NextResponse.json` in two routes** while everything else uses
  `apiError`/`apiOk` — `app/api/admin/helius/reconcile/route.ts` and
  `app/api/webhooks/helius/route.ts`. Inconsistent error shapes. *Fix:* route
  through `apiError` (or document why webhooks intentionally return bare status).

- **Scattered magic numbers** — duplicated `HEARTBEAT_INTERVAL_MS = 25_000`
  (`demo/recent` + `merchants/me/events`), confirm/race windows, per-agent inflight
  limit, topup min/max. *Fix:* a `lib/constants.ts` for limits/windows.

- **Unsafe casts in `x402/sign`** — `route.ts:239` `JSON.parse(raw) as PaymentRequired`
  (no validation), `:270` `as unknown as string`. *Fix:* a Zod schema for the x402
  challenge instead of casts.

## LOW — polish

- **`proofSignature` carried but never verified** — set in `x402/sign` envelope and
  typed in `merchant-sdk/src/express.ts:54`, but `verifyEnvelope` never reads it.
  Also in `BACKEND-AUDIT.md`. *Fix:* fold into the tx-binding fix (S2) — bind via
  decoded transfer, or drop the field so it isn't mistaken for a control. (Note:
  the merchant SDK is published, so treat envelope-shape changes as versioned.)

- **`use-authed-fetch` swallows `signOut()` failure** — `hooks/use-authed-fetch.ts:25-28`
  (`void signOut()`). *Fix:* await in try/catch + log.

- **`usdg` / `USDC` / `STABLECOIN_*` naming for one token** — internal columns say
  `usdg`, display says `USDC` (`STABLECOIN_TICKER`). Works, but onboarding-confusing.
  *Fix (optional, breaking):* settle on `…Micros` for amounts + always use
  `STABLECOIN_TICKER` for display.

## Staleness / housekeeping

- **Session logs in repo root** — `claude-session.jsonl` (~491KB),
  `codex-session.jsonl` (~45KB). Local artifacts, currently untracked. *Fix:* add to
  `.gitignore` (recommend keeping over deleting — they're your session history).

- **`UMBRA-V5-MIGRATION-PLAN.md` is stale** — the v5 migration is done (commit
  `af478a8`, SDK pinned `5.0.0-rc.6`, all v5 paths live). *Fix:* archive it or fold
  the still-useful bits into `UMBRA-DEPS.md` (which is current).

---

## Clean (checked, nothing to do)
- No unused exports / functions / types. No dead files. No TODO/FIXME/HACK markers.
- All `env.ts` vars referenced. No dead transaction columns (besides `x402_nonces`).
- SDK error handling + retry semantics are clear; READMEs broadly match code.
- React components generally have proper loading/empty/disabled states.

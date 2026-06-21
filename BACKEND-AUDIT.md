# Obscura Backend Audit — 2026-06-20

> Static code audit of the backend + SDKs (frontend excluded). 6 finders by dimension,
> every finding adversarially re-verified against the code, then synthesized.
> **31 confirmed findings.** Known roadmap gaps (custodial model, plaintext graph, no
> tests, in-process state, etc.) were deliberately excluded — these are NEW issues.

## Executive verdict

The backend is well-architected for a custodial beta — money mutations are mostly atomic,
the codebase encodes a clear "only `callbackStatus==='finalized'` is success" invariant, and
most secret comparisons and write routes are correctly guarded. **However, the reconcile cron
and the merchant SDK each contain a critical money-correctness defect that silently violates
the system's own settlement invariant, and a cluster of high-severity gaps (no recipient
validation, no durable replay protection, FX/cap drift) sit on the path to mainnet.** The
strong consistency machinery elsewhere makes these holes more dangerous, not less — they are
the *exceptions* to otherwise-careful invariants, so they hide in plain sight.

---

## CRITICAL

**Reconcile cron confirms spends on queue-tx success alone, ignoring the MPC callback** — `apps/web/app/api/cron/reconcile/route.ts:66-140` — The reconciler fetches only the *queue* (enqueue) tx and, if it has no on-chain error, flips the row to `status='confirmed'`, never inspecting `callbackStatus`. This directly contradicts the codebase's own invariant (`lib/umbra.ts:185,311`) that only `callbackStatus==='finalized'` proves the encrypted credit landed — the very rule `x402/sign` and the Dodo webhook enforce. A spend whose callback was `pruned`/`timed-out` (recipient never credited) is permanently recorded as a confirmed, delivered spend, corrupting merchant-earnings queries. *Fix:* require `callbackStatus='finalized'` before confirming; otherwise leave pending or mark `uncertain`.

**Merchant SDK verifies the queue tx exists but never binds it to recipient/amount/asset** — `packages/merchant-sdk/src/express.ts:199-246` — `verifyEnvelope` checks recipient/asset/amount against route config, but those are all attacker-supplied JSON from the base64 `PAYMENT-SIGNATURE` header. The only on-chain check is that `getTransaction(queueSignature)` returns a success — the tx is never decoded. **Any attacker who observes any successful Umbra queue tx can craft an envelope naming the victim merchant's ETA and the route's amount/asset and get the paid resource for free.** `proofSignature` exists in the type but is never read, so there is no authenticity anchor. Direct revenue loss for every merchant on the SDK. *Fix:* decode the tx and assert it credited `merchantEta` with `>= expectedAmount` of `expectedAsset` (via pre/post token balances) before returning ok.

---

## HIGH

**Pending spends older than 24h are never reconciled — permanent budget-cap leak** — `apps/web/app/api/cron/reconcile/route.ts:42` — The candidate query requires `createdAt > now()-24h`. `x402/sign` intentionally leaves non-finalized spends `pending` with the cap incremented, trusting reconcile to resolve them. Under any RPC/cron outage or backlog past `BATCH_LIMIT=50`, rows age out and are abandoned: cap stays debited forever, no refund, no visibility. *Fix:* widen/remove the upper bound for the failure path, or move aged-out rows to a dead-letter state that alerts.

**`x402/sign` trusts `payTo` from the merchant challenge with no registered-merchant lookup** — `apps/web/app/api/x402/sign/route.ts:179-181` — `recipientEtaAddress` is taken verbatim from the resource server's 402 header; only checked it's a syntactically valid pubkey. If `payTo` is Umbra-registered but not an active Obscura merchant, the backend creates a real on-chain note no claim daemon will ever sweep — funds leave the agent's balance, tx marked confirmed, note unclaimable forever, no error. *Fix:* before `createReceiverClaimableUtxo`, require `eq(merchants.etaAddress, payTo) AND umbraStatus='active'`. (`budgets.merchantAllowlist` exists but is unused.)

**Dodo webhook can double-process a concurrent re-delivery (double-deposit)** — `apps/web/app/api/webhooks/dodo/route.ts:100-140,156-219` — `claimEvent()` is non-exclusive while in-flight: a sub-statement TOCTOU lets invocation B read A's pending row before A's memo-UPDATE commits, reuse the id, and fire a *second* treasury deposit. One INR payment → two on-chain deposits → treasury loss. *Fix:* wrap claim+credit in a transaction with `SELECT FOR UPDATE` / advisory lock on the payment id, or set the in-flight memo atomically in the same INSERT.

**Agent SDK retries `network_error` after the request body was sent** — `packages/sdk/src/index.ts:28-40,163-167` — `timeout`/`signing_failed` are terminal but `network_error` is not, so a post-send socket reset is retried. The server-side `inFlightFingerprints` guard defends the single-instance path but is process-local — under horizontal scaling a retry hitting a second replica can proceed to a second debit. *Fix:* treat post-send network failures as terminal, or add a durable client-supplied idempotency key with cross-instance dedupe.

**Reconcile reverts a failed spend against the CURRENT period, corrupting `spent_usdg` after a lazy reset** — `apps/web/app/api/cron/reconcile/route.ts:104-115` — Revert filters only `agentId AND period='monthly'` with no link to the charging period. A spend failing after a month-end lazy reset is subtracted from the *fresh* period; `GREATEST(...,0)` blocks negatives, not under-counting — raising the effective cap by the stale amount. *Fix:* tag transactions with their charging period; skip reverts where `createdAt < periodStart`.

**`x402_nonces` replay table is never written or consumed (dead defense)** — `packages/db/src/schema.ts:289-312` — Documented as replay protection but no code touches it; real defense is a per-process `seenQueueSigs` Map, lost on restart/cold-start and not shared across replicas. Impact bounded (one extra free response per captured envelope after a restart/second replica). *Fix:* wire verify to persist consumed sigs (`ON CONFLICT DO NOTHING`), or delete the table and its misleading comment.

**FX conversion floor-divides INR→USDG** — `apps/web/lib/rates.ts:4-7` — `(paise * 1e10n) / rateScaled` truncates toward zero, always house-favoring. Magnitude is sub-micro-USDG (<$0.000001/tx) → economically negligible; treat as rounding-policy hygiene, not a leak.

**`proofSignature` declared but never verified** — `packages/merchant-sdk/src/express.ts:54,181-282` — Largely redundant with the recipient/amount-binding hole; it's a Solana tx sig, not a signature over the JSON. Fold into that fix: bind via decoded on-chain transfer, or remove the field so it isn't mistaken for a control.

---

## MEDIUM

**Topup two-hop can strand funds outside the encrypted ledger** — `apps/web/lib/umbra.ts:251-291` — Hop-1 SPL transfer can confirm while hop-2 self-deposit fails, leaving stablecoin in the subject ATA, invisible to `getEncryptedBalance`, with no topup reconciliation cron. *Fix:* make hop 1 idempotent vs current ATA balance; on hop-2 failure deposit the existing balance rather than re-transferring; add a sweep cron.

**Merchant earnings SUM counts queue-only-confirmed spends** — `apps/web/lib/merchant-queries.ts:16-30` — `getMerchantStats` sums confirmed spends; because reconcile confirms on queue success alone, `totalEarnedUsdg` can overstate settled funds. Reporting-integrity only (no withdraw wired). *Fix:* exclude queue-only-confirmed rows until settlement verified, or add a `settled` flag.

**Cap drifts from intended INR budget over time** — `apps/web/app/api/agents/route.ts:73-98` — `cap_usdg` frozen at signup FX; lazy reset never re-quotes from `cap_inr`. A "₹5000/month" cap silently grows/shrinks with USD/INR. *Fix:* re-derive `cap_usdg` from `cap_inr` on reset, or enforce in INR.

**Demo SSE endpoint has no connection cap** — `apps/web/app/api/demo/recent/route.ts:25-94` — Unauthenticated, no per-IP/global cap, no `checkLimit`. Unbounded subscribers + timers on the shared Node instance. *Fix:* per-IP + global cap, apply `checkLimit`.

**Same-instance replay race in the merchant SDK** — `packages/merchant-sdk/src/express.ts:222-274` — `seenQueueSigs.has()` read at :222 but `.set()` only at :274 after an awaited RPC — N concurrent requests with one valid envelope all pass. *Fix:* reserve the sig atomically before the RPC; delete on failure.

**Resource-URL binding breaks behind a TLS proxy** — `packages/merchant-sdk/src/express.ts:211-213,312-319` — `buildResourceUrl` uses `req.protocol` (defaults `http`) + Host with exact-string match; behind Railway's TLS proxy this yields `http` vs the agent's `https`, rejecting *every* legitimate payment. *Fix:* honor `X-Forwarded-Proto`/trust-proxy, normalize URLs, document it.

**Cron Bearer secret compared with non-constant-time `!==`** — `apps/web/lib/cron-auth.ts:28-29` — Timing-leaky compare on the secret guarding claim-daemon + reconcile, while every other secret compare uses `timingSafeEqual`. Low realistic risk, one-line fix. *Fix:* SHA-256 + `timingSafeEqual`; raise `CRON_SECRET` min to 32.

**Demo per-IP rate limit bypassable via spoofed `X-Forwarded-For`** — `apps/web/app/api/demo/run/route.ts:135-139` — Limiter keys off client-supplied first XFF entry. Blast radius bounded by the downstream SQL cap. *Fix:* use the platform's trusted client IP, add a global demo cap.

**Claim daemon counts benign double-claim rejections as `failedBatches`** — `apps/web/app/api/cron/claim-daemon/route.ts:77-134` — No store configured, so the scanner re-emits already-spent notes each tick; relayer rejects them but they pollute the metric and waste Groth16 compute. *Fix:* distinguish nullifier-rejected from real failures; persist a per-merchant scan cursor.

---

## LOW / NIT

- **Merchant transactions API leaks the payer's stable `agentId`** — `apps/web/app/api/merchants/me/transactions/route.ts:44` — Hands a persistent payer UUID to the counterparty merchant, letting them correlate a payer across all payments — the exact graph the mixer hides on-chain. (SSE feed does *not* leak this — only the REST endpoint.) *Fix:* emit a per-merchant `HMAC(merchantId, agentId)` pseudonym.
- **`safeRevertCap` targets a different budget row than the increment** — `apps/web/app/api/x402/sign/route.ts:139-148,314-332` — Increment by `agentId`, revert by `budget.id`, reconcile by `agentId AND period`. Coincide today (unique index); latent until daily budgets exist. *Fix:* thread the increment's returned id into both reverts.
- **Lazy period reset only handles `monthly`** — `apps/web/app/api/x402/sign/route.ts:106-116` — A daily budget would never reset and brick the agent at cap. Dormant. *Fix:* compute reset interval from the `period` column, or reject non-monthly at creation.
- **SDK retries on unknown/unparseable server error codes** — `packages/sdk/src/index.ts:172-183` — Missing/unknown `error` → retryable `unknown`; a 4xx/HTML page gets retried. Dangerous cases already terminal. *Fix:* treat any 4xx except `429` as terminal.
- **`decodePaymentRequirements` unconditionally accepts `solana-devnet`** — `apps/web/app/api/x402/sign/route.ts:244-250` — Decode/validate disagree on networks; not exploitable today. *Fix:* gate accepted networks by cluster in the decoder too.
- **`resolveRpcSubscriptionsUrl` mangles plain-http RPC** — `apps/web/lib/umbra.ts:94-97` — Forces `wss://` for both http/https; breaks non-TLS local/self-hosted. *Fix:* map `http→ws`, `https→wss`.
- **IP rate limits keyed on spoofable XFF/`X-Real-IP`** — `apps/web/app/api/webhooks/helius/route.ts:60-68` — Same spoof class; token-gated so bounded. *Fix:* use the trusted proxy-appended IP.
- **SSE per-merchant connection counter desyncs across instances / start-time throw** — `apps/web/app/api/merchants/me/events/route.ts:13-34,45-52` — In-process Map over-admits across instances; an unguarded throw can wedge a slot. *Fix:* increment inside `start()` with try/finally; move to Redis.
- **`formatUsdg`/`formatInrExact` route bigint through JS Number** — `apps/web/lib/money-format.ts:17-23` — Loses precision above 2^53 micros (~$9B aggregate). Display-only. *Fix:* format with bigint div/mod.
- **`/api/auth/sync` upsert has no rate limit** — `apps/web/app/api/auth/sync/route.ts:17-25` — Lone authenticated write without `checkLimit`; only rewrites caller's own row. *Fix:* add `checkLimit`.

---

## Cross-cutting themes

1. **One invariant, enforced everywhere except the reconciler.** The system correctly treats "queue tx landed ≠ settled" and gates on `callbackStatus==='finalized'` — *except* the reconcile cron, on the most consequential path. Three findings trace back to this one cron. Highest-leverage fix in the report.
2. **No on-chain decode anywhere money is verified.** Both the merchant SDK and `x402/sign` accept attacker-supplied fields and confirm only that *some* tx exists, never that it moved the claimed amount/asset to the claimed recipient.
3. **Process-local state used as a durable guarantee.** Replay protection, idempotency, and SSE caps are all in-memory Maps; each degrades silently across cold starts, restarts, and replicas — and the one DB table meant to back replay (`x402_nonces`) is dead.
4. **Spoofable trust in request headers.** Rate-limit keys (XFF) and resource-URL binding (`req.protocol`/Host) trust client headers without a trust-proxy boundary — weakening limits *and* breaking legit TLS-proxy deploys.
5. **Latent budget/period correctness.** Cap subsystem has three issues (frozen FX, monthly-only reset, divergent revert predicates) clustered around the single-row-per-agent assumption.

**Files most worth a focused second pass:** `apps/web/app/api/cron/reconcile/route.ts`, `packages/merchant-sdk/src/express.ts`, `apps/web/app/api/webhooks/dodo/route.ts`.

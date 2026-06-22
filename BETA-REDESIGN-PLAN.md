# Obscura — Beta Redesign Build Plan

> **Scope (locked):** the full redesign IS the beta. No v1→v2 split. **Custodial**
> (Obscura derives/holds ETA keys). **Wallet-native identity** from day one (zero users
> now → no migration later). **Crypto-in only** for beta (direct on-chain stablecoin
> deposit; fiat on-ramp deferred). Two build phases: **Phase 1 = Agent (payer)**,
> **Phase 2 = Merchant (receiver)**. Phase 1 lays shared foundations; Phase 2 reuses them.
>
> **Verification basis:** every claim below was checked on 2026-06-22 against the actual
> code (`file:line`) and the official docs / installed SDK types for each external piece
> (Umbra `@umbra-privacy/sdk@5.0.0-rc.6`, Solana SPL, Helius, SIWS/wallet-standard, x402,
> Upstash). Where the code/SDK contradicted an earlier assumption, the plan follows the code.

---

## ⚠️ Ground-truth corrections that shape the whole design (read first)

1. **Asset is USDC, not USDG.** Code pins mainnet **USDC** (`EPjFWdd5…`) and devnet **dUSDC**, 6 decimals, **legacy SPL Token program** (`TOKEN_PROGRAM_ID`). The `amount_usdg`/`cap_usdg` column names are just **unit labels** (6-dec micros), not the USDG token. There is **no USDG-yield revenue line** unless you deliberately switch assets. Use **USDC** everywhere below. Thread the correct `programId` (legacy SPL) through every ATA derivation/creation.
2. **Gas is signer-paid, not relayer-paid.** Umbra's deposit / note-create / withdrawal are signed *and fee-paid by the subject's own derived keypair* (SDK sets `feePayer = signer`; no external-fee-payer hook). Umbra's relayer is used **only** for merchant note-**claims (burns)**. → You cannot eliminate the per-keypair SOL seed with a relayer. **Model:** a central **gas wallet** (today's "treasury", renamed) keeps each subject keypair topped to a small SOL float; the SOL cost is **recovered in USDC at the fee boundaries.**
3. **Reconcile never confirms.** The **Helius webhook** is the async confirmer of spends today (`classifyCallback` confirms synchronously in the sign route when the callback is `finalized`; reconcile only fails / dead-letters / leaves-pending). Don't conflate them.
4. **Umbra ops are Arcium MPC (queue→callback).** Deposit and withdrawal return `{queueSignature, callback?}`; **credit/settle only on `callback` finalized**, never on the queue tx alone. Note-create (send) additionally needs a **Groth16 zkProver** and is up to **3 txs**.

---

## Dependency spine

```
P1.0 Foundations (CI, Upstash+boot-guard, secrets, cron scheduler)
 └ P1.1 Wallet identity (SIWS, drop NextAuth)        ← everything needs an owner
   └ P1.2 Data-model migration (USDC, wallet-keyed, deposit kind)
     └ P1.3 Payment-graph encryption-at-rest
       └ P1.4 Gas wallet + per-keypair SOL float + fee model
         └ P1.5 Agent provisioning (derive keypair + ETA, eager)
           └ P1.6 Direct USDC deposit (ENTRY + fee, Helius watch)
             └ P1.7 Spend path (x402/sign, caps, gas, fee)
               └ P1.8 Confirm/reconcile/monitor/dead-letter
                 └ P1.9 Agent dashboard & API
PHASE 2 (reuses P1.1–P1.4; consumes P1.6/P1.7 plumbing)
 P2.1 Merchant identity + ETA + payout-wallet capture
  └ P2.2 Merchant SDK hardening
    └ P2.3 Inbound payment path (note → merchant ETA)
      └ P2.4 Claim daemon (Umbra relayer burn)
        └ P2.5 Merchant earnings / analytics
          └ P2.6 Merchant cash-out (EXIT + fee, Umbra withdrawer)
            └ P2.7 Merchant dashboard
```

---

# PHASE 1 — AGENT (PAYER) SIDE

> ## ✅ PHASE 1 STATUS — AGENT SIDE BUILT END TO END (2026-06-22)
> Every agent-side section below is implemented, audited, and green
> (`check-types` 7/7 · `lint` 0 warnings · 79 tests). Branch `redesign/phase-1`.
>
> **Two things are intentionally NOT done — by design, not omission:**
> 1. **P1.3 payment-graph encryption — DEFERRED.** It's cross-cutting (the
>    `transactions` table is read by both agent and merchant code) so it lands once,
>    after the merchant read-path moves off the plaintext `counterparty` index (post
>    P2.5). It must ship before real mainnet data — tracked, not dropped.
> 2. **Devnet integration testing — YOURS to run.** The three paths that touch the
>    live network are static-verified only and need a real devnet run before the
>    mainnet flip: the **deposit MPC sweep** (P1.6), the **spend note-create MPC**
>    (P1.7), and the **wallet connect→sign-in UX** (P1.1).
>
> Also out-of-code (infra): the Railway **cron-trigger service** must be provisioned
> in the dashboard (P1.0) — the routes are built and `CRON_SECRET`-guarded; only the
> scheduler that pings them is a dashboard task. Fee/gas tuning (P1.4) is moot while
> fees = 0; turn on + rename when pricing is locked.

## P1.0 — Foundations & cross-cutting — ✅ DONE (code) · cron-trigger = dashboard task
> **Status 2026-06-22:** CI (`/.github/workflows/ci.yml`, vitest+typecheck+lint on
> dev/staging/main + PRs), Upstash Redis required-in-prod + boot guard, and per-env
> secret generation are all in. The cron **routes** (`reconcile`/`monitor`) are built
> and `CRON_SECRET`-guarded; provisioning the Railway cron-trigger service that calls
> them is a dashboard step (infra, not code).
- **Goal:** the rails everything assumes.
- **Builds on:** nothing.
- **Work:**
  - **CI** — `.github/workflows` does not exist today. Add one running `vitest` (web + both SDKs) on push.
  - **Cron scheduler (Railway-specific)** — routes exist (`api/cron/{reconcile,monitor,claim-daemon}`, cron-auth'd) but **nothing triggers them**. Railway has **no HTTP scheduler** and its cron runs a *short-lived service's command* (must exit) — it cannot call the always-on web service's routes. → Deploy a **separate tiny cron-trigger service** (Railway "Cron Webhook Trigger" template = curl endpoint with `CRON_SECRET` Bearer, then exit), scheduled in the **dashboard** (Settings → Cron Schedule). The routes are already `CRON_SECRET`-guarded, so only the trigger is missing. Without it, confirm/monitor/claim never run.
  - **Upstash Redis** — currently `.optional()` in `env.ts` (lock/in-flight degrade to per-process silently). Make it **required in prod** + add a boot guard (net-new; today's guard only checks network/mint/Dodo).
  - **Secrets** — `UMBRA_AGENT_SEED_SECRET` + gas-wallet key: documented blast-radius + rotation (raw env acceptable for beta; real secret-manager optional).
- **Done when:** push runs tests; crons fire on staging; prod boot fails closed without Redis.

## P1.1 — Wallet identity (SIWS) — ✅ DONE (full-stack)
> **Built 2026-06-22** (commits `62b8e34` scaffold → `a098484` atomic flip → `be8b2c3`
> subject-binding fix). NextAuth/Google fully removed. Server: HMAC `obscura_session`
> cookie, nonce/`verifySignIn` routes (subject = signature-verified pubkey, not the
> client `address`). Client: wallet-adapter (`wallets=[]` auto-detect) + a `useSession()`
> shim; ~20 consumer files repointed. Audited (held). Client UX is typecheck-verified
> only — runtime-verify the connect→sign-in flow on devnet/local.

- **Goal:** owner identity = Solana wallet, set now (zero users to migrate).
- **Builds on:** P1.0 (Redis for nonce store).
- **Today:** `auth-config.ts` = NextAuth/Auth.js v5 + Google only; `lib/auth.ts` `requireAuth` returns `{sub,email}` and **throws if email is missing** (`auth.ts:29`); identity = Google `sub` in `users.authId`.
- **Work (canonical, simple — don't retrofit NextAuth):**
  - Use the **wallet-standard `signIn` feature**: server builds `SolanaSignInInput` (domain, **single-use nonce**, statement, uri, issuedAt) → client `wallet.signIn(input)` → server **`verifySignIn(input, output)`** from `@solana/wallet-standard-util`.
  - **Consume the nonce from Redis** (single-use, short TTL) and **re-assert domain** server-side (lib verifies crypto binding only).
  - Mint a session (iron-session cookie or JWT) keyed to `output.account.address`.
  - Keep `requireAuth`/`requireUser`/`authGuard` *names/shapes* so routes don't churn — but **drop the mandatory `email`** (a wallet has none); return the wallet pubkey as the identity.
- **Done when:** wallet sign-in resolves to a `users` row keyed by pubkey; every existing `authGuard` route works; no email required.

## P1.2 — Data-model migration — ✅ DONE
> **Status 2026-06-22:** `users.authId` now holds the wallet pubkey; `deposit` txKind +
> unique `depositTxSignature` + `chargePeriodStart` + `merchants.payoutWallet` added;
> `x402_nonces` dropped (dead table, replaced by Redis durable idempotency); spend
> idempotency backstop column + partial unique index added. Caps are USDC-native.
> Migrations 0005 (additive), 0006 (drop x402_nonces), 0007 (idempotency backstop).
> Vestigial INR/dodo columns (`cap_inr`, dodo cols, `daily` enum, `merchantAllowlist`)
> are left as harmless no-reads — dropped in a later cleanup once nothing references them.

- **Goal:** schema reflects wallet identity + USDC deposit; INR/Dodo removed.
- **Builds on:** P1.1.
- **Today (verified):** `users.email` already nullable; `transactions.{amountInr,rateSnapshot,dodoPaymentId}` already nullable; **`dodoAccountId` is on `merchants`, not transactions**; `txKind` enum = `topup|spend|refund|payout` (**no `deposit`**); `webhook_provider` enum = `["dodo","helius"]` (**no `"li"`**); `budget_period` = `["monthly","daily"]` but **nothing can create `daily`**; `budgets.merchantAllowlist` is dead (zero reads).
- **Work:**
  - `users.authId` → wallet pubkey (drop Google-sub assumption; email stays optional).
  - `transactions`: **add `deposit` to `txKind`**; **add `depositTxSignature` (unique)** as the deposit idempotency key; **drop** `amountInr`/`rateSnapshot`/`dodoPaymentId` (+ its unique index) after P1.6.
  - `webhook_provider`: drop `dodo` after P1.6 (keep `helius`).
  - `budget_period`: **drop `daily`** (it's unreachable, not "rejected").
  - Drop dead `merchantAllowlist`.
  - Caps: today created in **INR** (`monthlyCapInr` → FX → `capUsdg`). Switch the create-agent contract to a **USDC cap**; make `capUsdg` the source of truth; remove `capInr`/FX coupling (`agents/route.ts:73`).
- **Done when:** migration applied; no code reads INR; `deposit` kind + `depositTxSignature` unique live; caps are USDC-native.

## P1.3 — Payment-graph encryption-at-rest — ⏭️ DEFERRED (cross-cutting, post-merchant)
> **Deferred 2026-06-22 (NOT done in the agent backend pass):** the `transactions`
> table is read by BOTH agent and merchant code (merchant earnings still SUM by the
> plaintext `counterparty` index). Encrypting `amount`/`counterparty` mid-agent-phase
> would break merchant earnings → a broken intermediate. So encryption lands as one
> cross-cutting step AFTER both read-paths move to the on-chain ETA balance (i.e. after
> the merchant side, P2.5). It is the SECURE definition-of-done and must land before real
> data flows on mainnet — tracked, not dropped.

- **Goal:** privacy survives a DB leak (the SECURE definition-of-done).
- **Builds on:** P1.2.
- **Today:** `transactions.{amountUsdg,counterparty,merchantHost}` are **plaintext**; no encryption layer exists.
- **Work:** app-layer encrypt those columns with a key in the secret store (not the DB); decrypt-on-read in dashboards/queries. Land **before** real data flows.
- **Done when:** a raw DB dump exposes no amounts/counterparties/hosts; dashboards still render.

## P1.4 — Gas wallet + per-keypair SOL float + fee model — ⏭️ PARTLY DEFERRED
> **Status 2026-06-22:** treasury-as-bank is already gone (Dodo deleted in P1.6). The
> remaining items — renaming treasury→gas/fee wallet, tuning `SUBJECT_UMBRA_SOL_TARGET`
> below 0.05, and per-call USDC fee/gas recovery — are **deferred and moot today**: the
> deposit fee is 0 (entry rate unset, not guessed) and per-call fee is 0, so there's no
> USDC cost to recover yet. Subject keypairs still pay their own Umbra-op gas from the
> treasury-funded SOL float (correct — Umbra forces signer=feePayer). Turn the fees on +
> rename when pricing is locked.

- **Goal:** replace treasury-as-bank with a lean **gas/fee wallet**; fund the SOL that Umbra ops require; define where fees are taken.
- **Builds on:** P1.0 (secrets), P1.1.
- **Today:** a **treasury** keypair (`getTreasury`) funds a **0.05 SOL seed** per subject (`SUBJECT_UMBRA_SOL_TARGET`, used by **both** agents and merchants) and pays the Dodo-deposit SPL transfer. `UMBRA_RELAYER_URL` is **Umbra's claim relayer** (merchant burns only) — unrelated to gas.
- **Work (corrected — no general gas relayer):**
  - Rename treasury → **gas/fee wallet**. It no longer holds user float (direct deposit removes that).
  - **Subject keypairs must hold SOL** for the Umbra ops they sign (deposit, note-create, withdrawal). Keep an **optimized SOL float** (tune below 0.05; top-up on-demand when low) — *not* a relayer.
  - **Recover the SOL cost in USDC** at the fee boundaries (P1.6 entry, P2.6 exit).
  - Fee sink = the gas/fee wallet's USDC account.
- **Done when:** a deposit + a spend complete with the subject keypair paying its own gas from a managed float, and the USDC fee covers it.

## P1.5 — Agent provisioning *(done)*
> **Status 2026-06-22:** provisioning derives the keypair, registers the ETA eagerly,
> and registers the deposit address with Helius (P1.6). The cap is now **USDC-native end
> to end**: the create-agent form sends `monthlyCapUsdc` (whole dollars), `agents/route.ts`
> converts dollars → 6-dec micros (`capUsdg`), and the budget guard enforces micros — no
> INR/FX anywhere in the path. The flat 0.05 SOL seed is retained (Umbra needs the signer
> funded) — see P1.4.

- **Goal:** create agent → derive keypair → register ETA eagerly.
- **Builds on:** P1.1 (owner), P1.4 (gas float).
- **Today (verified names):** `agents/route.ts` derives via `deriveAgentEtaAddress`, calls `fundSubjectAddressIfNeeded` (SOL seed) then `registerSubjectOnUmbra("agent", id)` (eager); keypair = HMAC of `UMBRA_AGENT_SEED_SECRET`.
- **Work:** keep HMAC-derived keypair + eager `registerSubjectOnUmbra`; **fund the optimized SOL float** (P1.4) instead of a flat 0.05 seed; caps set in **USDC** (P1.2). Registration: `anonymous:true` needs `getUserRegistrationProver()`; confidential-only needs no prover.
- **Done when:** new agent has an active ETA + deposit address + a funded SOL float; cap stored in USDC.

## P1.6 — Direct USDC deposit (ENTRY + fee) *(replaces Dodo)* — ✅ DONE (devnet-verify the MPC sweep)
> **Status 2026-06-22:** all Dodo code deleted. The Helius webhook is the deposit
> watcher: auth-header + on-chain signature re-verify, claim-first idempotency
> (`webhook_log` insert before processing), `depositTxSignature` unique guard, treasury
> guard, min-deposit floor, and on-chain balance-delta verify at **`finalized`**. The
> sweep is the ATA→ETA self-deposit leg only (`selfDepositAtaIntoEta`), credited on the
> MPC callback. Deposit fee = 0 (`DEPOSIT_FEE_BPS`), so net = gross until pricing is set.
> **Devnet-verify:** the Arcium MPC sweep actually finalizing on-chain.

- **Goal:** dev sends USDC → agent's USDC ATA → swept into ETA; **% fee at the ETA boundary.**
- **Builds on:** P1.5 (ETA + address), P1.4 (gas), P1.2 (`deposit` kind + `depositTxSignature`).
- **Today (verified):** deposit is **Dodo-triggered**. `webhooks/dodo/route.ts` → `depositTreasuryToEncryptedAccount` (`umbra.ts:216`) does **two hops**: (1) treasury→subject ATA SPL transfer, (2) subject self-deposit ATA→ETA via `getATAIntoETADirectDepositorFunction`. The in-flight-memo idempotency lives **inside the Dodo route**. The **Helius route confirms spends** (matches `kind='spend'`, `fromUserAccount`=agent) — it has **no deposit logic**.
- **Work:**
  - **Delete** `lib/dodo/{client,webhook}.ts`, `api/topup/{session,quote,status}`, `api/webhooks/dodo` (incl. in-file `recordRefund`/`recordDisputeOpened`), `components/topup/*` + topup hooks, INR `pricing.ts`.
  - **Deposit-watch (net-new path):** one **Helius enhanced webhook** per env (`transactionTypes:["TRANSFER"]`, `txnStatus:"finalized"`, an **`authHeader`** verified on the route). On agent provisioning (P1.5), **`appendAddressesToWebhook`** with the agent address (one webhook holds **100k addresses** → **per-agent address, no memo** — memo approach is cut as over-engineering). Match incoming by `tokenTransfers[].toUserAccount`==agent, `mint`==USDC, amount ≥ min.
  - **Idempotency:** key on `depositTxSignature` (Upstash `set nx` + the unique index). **Port** the in-flight-memo bracket out of the deleted Dodo route into this path.
  - **Sweep:** split `depositTreasuryToEncryptedAccount` → keep only the **ATA→ETA self-deposit** leg (treasury SPL transfer is gone; dev's funds are already in the ATA). **Rename** it (no treasury). It's an **Arcium MPC queue→callback** op → **credit on callback `finalized`, not the queue tx**.
  - **ATA safety:** funds live in the **ATA** (not the owner pubkey) — verify/sweep against the ATA; `createAssociatedTokenAccountIdempotent` as needed; finalized commitment for crediting.
  - **Fee:** rewrite `pricing.ts` to a **% of USDC**, deducted at the ETA boundary (covers the SOL gas + margin).
- **Done when:** sending USDC to an agent address credits spendable ETA balance (minus fee) exactly once per tx, after callback-finalization.

## P1.7 — Spend path (x402/sign) — ✅ DONE (devnet-verify the note-create MPC)
> **Status 2026-06-22:** durable idempotency = Redis in-flight lock + a DB partial-unique
> backstop on `(agent_id, idempotency_key)` (survives a Redis flush, doesn't block retries
> after a no-charge failure). Atomic `debitCap` returns the exact charged period, tagged on
> the tx for an exact-period revert. Network decode/validate unified on the `x402-solana`
> CAIP-2 constants (hand-rolled map deleted). payTo→active-merchant gate before any debit/
> mint. Per-call fee = 0 (gas paid by the agent keypair's SOL float). **Devnet-verify:** the
> zkProver + MPC note-create (`createReceiverClaimableUtxo`, up to 3 txs) settling on-chain.

- **Goal:** agent pays per call privately, within caps, gas + fee handled.
- **Builds on:** P1.6 (funded balance).
- **Today (verified, keep):** `agentAuthGuard` (`pk_` key), in-flight guard (Redis if Upstash set), payTo→active-merchant check (`route.ts:98`), atomic `debitCap`, note via `createReceiverClaimableUtxo` (= `getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction`, **zkProver-required, up to 3 txs, MPC callback**), `classifyCallback` (finalized→confirmed). **Gas = agent keypair's own SOL** (no relayer); **no per-call fee exists today.**
- **Work (fold in audit fixes):**
  - **Durable idempotency key** end-to-end (Upstash `set nx ex`, distinct from the short-TTL in-flight lock which is released in `finally`) so a *later* retry can't double-debit *(#105 — today only concurrent retries are guarded; SDK already treats `network_error`/`timeout`/`signing_failed` as terminal)*.
  - **`x402_nonces`:** it's a fully **dead table** (defined + indexed, never read/written) → either wire it for durable cross-instance replay protection or **delete it**.
  - **Explicit charging-period tag** on `transactions` (today inferred from `createdAt` vs `periodStart` in `revertCapForPeriod`) *(#104)*.
  - **Network-alias gate (#113):** delete the hand-rolled `CLUSTER_CAIP2` map (`route.ts:26-29`, values look corrupted/truncated) and **unify decode + validate on the `x402-solana` constants**.
  - **Per-call gas + fee:** agent keypair pays gas from its float (P1.4); take a small per-call fee = gas cost-recovery (margin lives at the boundaries). *(Both gas-recovery and fee are net-new — none exists today.)*
- **Done when:** sign→pay settles a note; concurrent **and** later-retried signs never double-debit; caps hold across resets.

## P1.8 — Confirm / reconcile / monitor / dead-letter — ✅ DONE
> **Status 2026-06-22:** Helius confirms spends; reconcile fails/dead-letters/leaves-
> pending with an exact-period cap revert, and now also picks up **orphan pending rows**
> (null `queue_signature` — a sign-route crash before the queue sig is recorded) and
> dead-letters them once aged out. Monitor posts to a Slack-compatible `ALERT_WEBHOOK_URL`
> (no more silent `console.error`). Admin route `admin/transactions/resolve` resolves
> `uncertain` rows (confirm/writeoff). All cron routes are `CRON_SECRET`-guarded (the
> dashboard trigger that pings them is the one infra task — see P1.0).

- **Goal:** every spend reaches a correct terminal state; nothing strands silently.
- **Builds on:** P1.7, P1.0 (scheduler).
- **Today (verified):** the **Helius webhook** flips `pending` spends → `confirmed` on the real transfer; **reconcile never confirms** — it only `fail_and_revert` / `dead_letter`(→`uncertain`, cap held) / `leave_pending`; period-aware revert is correct; **monitor only `console.error`s**; cap on an `uncertain` row is reclaimed at the next monthly reset (not literally forever).
- **Work:**
  - Keep Helius-confirms-spend + reconcile-fails/dead-letters (correct); just ensure both are **scheduled** (P1.0).
  - **Dead-letter remediation:** an admin route/UI to resolve `uncertain` rows (today none).
  - **Real alerting** (Sentry/Slack/webhook), replacing `console.error` *(#10)*.
- **Done when:** a stuck/aged-out spend alerts and has a resolution action; no reliance on log-tailing.

## P1.9 — Agent dashboard & API — ✅ DONE (deposit-UX polish optional)
> **Status 2026-06-22:** `api/me`, `api/agents*`, balance, transactions, and USDC caps
> all work; the agent's ETA address (= its deposit address) is surfaced and copyable in
> the agent detail views. Transactions render in plaintext today — decrypt-on-read wires
> in with P1.3 when encryption lands. A dedicated "send USDC" deposit card (instructions/
> QR) is an optional frontend polish on top of the already-functional copyable address.

- **Goal:** owner manages agents, sees balance/history, sets caps.
- **Builds on:** P1.1–P1.8.
- **Work:** `api/me`, `api/agents*`, balance (`getEncryptedBalanceQuerierFunction`), transactions (decrypt-on-read per P1.3), caps in **USDC**, a **deposit-address + "send USDC"** UI (replaces the Dodo checkout + `topup` components/hooks).
- **Done when:** full agent lifecycle works end-to-end on devnet.

---

# PHASE 2 — MERCHANT (RECEIVER) SIDE *(reuses P1.1–P1.4; consumes P1.6/P1.7)*

> ## ✅ PHASE 2 STATUS — MERCHANT BACKEND BUILT END TO END (2026-06-22)
> The merchant-side logic, P2.1–P2.6, is implemented, gated green (`check-types`
> 7/7 · `lint` 0 · tests sdk 4 / merchant-sdk 32 / web 47) and audited.
>
> **Intentionally NOT done — by design:**
> 1. **P2.7 merchant dashboard UI + docs/marketing copy — DEFERRED (frontend pass).**
>    Phase-2 UI is deferred (same call as the agent-side deposit UI). The cash-out
>    UI, payout-wallet settings card, sidebar `soon:true` removal, and the
>    Dodo/INR/"coming soon" docs+marketing copy cleanup all land in the frontend pass.
>    The backend they sit on (P2.6 cash-out, P2.1 payout wallet) is done.
> 2. **Devnet integration testing — YOURS.** Live-network paths static-verified only:
>    the claim-daemon scan/burn via the Umbra relayer (P2.4), and the ETA→ATA
>    withdrawal MPC + `destinationAddress=owner` assumption (P2.6).
>
> **Deferred follow-ups (tracked, not blocking beta):** automated payout reconcile
> for stuck pending/uncertain payouts (rare crash case; table gives visibility + the
> withdraw awaits finalization synchronously); exit-fee collection sweep (moot at
> EXIT_FEE_BPS=0); claim-daemon persistent cursor (deliberately omitted — relayer
> rejects double-claims and we classify them as benign).

## P2.1 — Merchant identity + ETA + payout-wallet capture — ✅ DONE
> **Status 2026-06-22:** provisioning already derived the merchant ETA, SOL-seeded it,
> eagerly registered on Umbra, minted the `mk_` key, and registered the ETA with Helius.
> Added: `payoutWallet` captured at provisioning = the owner's SIWS wallet pubkey
> (`user.authId`), distinct from the derived ETA — the cash-out destination P2.6 reads.
> Surfaced in `GET /api/merchants/me`. Changing it / advanced custom pubkey = P2.7 UI.
- **Goal:** a wallet-signed-in user becomes a merchant with an ETA (eager), an `mk_` key, and a **recorded payout wallet** (the cash-out destination).
- **Builds on:** P1.1 (SIWS), P1.4 (gas float), P1.5 pattern.
- **Today (verified):** `provisionMerchant` derives merchant ETA, **DOES SOL-seed it** (`fundSubjectAddressIfNeeded`, same 0.05 as agents), `registerSubjectOnUmbra("merchant", id)` eagerly, inserts `merchants` (`umbraStatus:"active"`) + bumps `users.role="both"`, mints `mk_` key, and `registerMerchantPayoutAddress(etaAddress)` registers the **ETA itself** with Helius. **There is NO separate connected/payout wallet column** — the "payout wallet" UI shows the ETA.
- **Work:**
  - Reuse SIWS identity; derive merchant keypair; eager `registerSubjectOnUmbra` (must be eager — agents pay *to* the ETA, so it must exist first); **fund the optimized SOL float** (P1.4), not a flat 0.05.
  - **Add a `payoutWallet` column** to `merchants` and **capture the connected wallet** at onboarding — this is the cash-out destination (P2.6). (New; doesn't exist today.)
- **Done when:** becoming a merchant yields an active ETA + `mk_` key + a saved **payout wallet** distinct from the ETA.

## P2.2 — Merchant SDK hardening — ✅ DONE
> **Status 2026-06-22:** attestation bumped to **v2** binding `callbackSignature` into
> the signed message (both builders; golden vectors recomputed in lockstep) — a borrowed
> envelope can no longer have a foreign callbackSignature swapped in. Replay guard is now
> a pluggable **`ReplayStore`** (`InMemoryReplayStore` default keeps the SDK dependency-free;
> multi-instance merchants pass a Redis `SET NX PX` impl). Dead **`proofSignature`** removed
> (SDK type + x402/sign emit). x402 header-name deviation (PAYMENT-* vs X-PAYMENT-*)
> documented; demo merchant sets `trustProxy:true`.

- **Goal:** verification is sound, multi-instance-safe, minimal.
- **Builds on:** P2.1.
- **Today (verified):** `verifyEnvelope` binds scheme/network/recipientEtaAddress/asset/amount/resource + checks the attestation + on-chain queue/callback. **Gaps:** `callbackSignature` is **not** in the attestation (`attestation.ts` signs queueSig only) yet is trusted; `seenQueueSigs` is an **in-process Map**; `proofSignature` is a **dead** envelope field; `trustProxy` exists, defaults `false`.
- **Work:**
  - **Bind `callbackSignature` into the attestation** (both builders: `apps/web/lib/attestation.ts` + `packages/merchant-sdk/src/attestation.ts`).
  - **Move replay guard (`seenQueueSigs`) to Upstash** (`set nx` keyed on queueSig) for cross-instance safety.
  - **Remove the dead `proofSignature`** field (envelope type + `x402/sign` emit).
  - Ensure first-party merchant deploys set **`trustProxy:true`**.
  - **x402 header alignment (note):** code uses `PAYMENT-REQUIRED`/`PAYMENT-SIGNATURE`; the spec uses **`X-PAYMENT`/`X-PAYMENT-RESPONSE`** with requirements in the 402 JSON body. Decide whether to align to spec (interop) or keep custom — at minimum document the deviation.
- **Done when:** a forged/borrowed/cross-instance-replayed envelope is rejected; no unsigned field is trusted.

## P2.3 — Inbound payment path (note → merchant ETA) — ✅ DONE (verify-only)
> **Status 2026-06-22:** no code change needed — `x402/sign` already gates `payTo` to an
> active registered merchant ETA and mints the receiver-burnable note to it via
> `createReceiverClaimableUtxo`. Confirmed correct against P2.1's eager ETA.

- **Goal:** an agent spend lands as a claimable note addressed to the merchant ETA.
- **Builds on:** P1.7 (mints the note) + P2.1 (target ETA).
- **Today (verified):** `x402/sign` validates `payTo` against an active merchant and mints via `createReceiverClaimableUtxo` to the merchant ETA. This is the **sender side** — an **MPC + Groth16** op (up to 3 txs), heavier than a single transfer; model it as such (don't treat as one cheap tx).
- **Work:** confirm the note targets the P2.1 ETA; `payTo`=merchant ETA, `asset`=USDC mint kept honest in the x402 requirements.
- **Done when:** an agent paying a merchant endpoint produces a note the merchant can claim.

## P2.4 — Claim daemon (Umbra relayer burn) — ✅ DONE
> **Status 2026-06-22:** the daemon (per-merchant Redis lock, bounded merchants/tick,
> relayer burn) now **classifies benign spent-nullifier rejects** vs real failures and
> surfaces `benignRejects` separately so the monitor doesn't false-alarm. Persistent
> per-merchant cursor is **deliberately omitted** (the SDK manages an internal cursor and
> the relayer rejects double-claims → correctness holds; cost = at most one redundant
> prove per spent note). Scheduling via the P1.0 cron trigger (dashboard task).

- **Goal:** notes are swept into the merchant ETA reliably and observably.
- **Builds on:** P2.3, P1.0 (scheduler).
- **Today (verified):** per-merchant **Redis lock** (done); scans via `getBurnableStealthPoolNoteScannerFunction` (zero-arg, **SDK-internal cursor, NO persistent cursor**); burns the `etaToStealthPoolReceiverBurnable` bucket via `getReceiverBurnableStealthPoolNoteIntoETABurnerFunction` through **Umbra's relayer** (`getUmbraRelayer` — the *one* op that uses it); processes **2 merchants/tick**.
- **Work:** add a **persistent per-merchant scan cursor** + **classify nullifier-rejects vs real failures** *(#114)*; keep the relayer wiring (`submitBurn`/`pollBurnStatus`/`getRelayerAddress`); schedule via P1.0. (Worker/queue scale-up optional for beta.)
- **Done when:** notes reliably land in the merchant ETA; benign double-claims are distinguished from real failures.

## P2.5 — Merchant earnings / analytics — ✅ DONE (settled-join not buildable)
> **Status 2026-06-22:** earnings = `confirmed` spend rows to the merchant ETA (honest
> "payments received"); documented that the cash-out-able number is the on-chain ETA
> balance (read at P2.6). The #109 "settled = claimed-into-ETA" per-payment join is **not
> buildable** — the mixer deliberately severs the note↔transaction linkage — so cash-out
> reads the real balance instead. Pseudonymization already in place. Added per-IP (3) +
> global (200) connection caps to the public demo SSE stream (#117/#118; was unbounded).
> Moving SSE counters to Redis is moot for beta (the event broker is in-process; cross-
> instance fan-out is a deferred-past-beta item) — caps are per-instance to match.

- **Goal:** accurate, privacy-preserving earnings.
- **Builds on:** P2.4.
- **Today (verified):** earnings filter `status='confirmed'` — but `confirmed` is set at **sign time** (note finalized), **not** "claimed into the merchant ETA by the daemon." So today's earnings = finalized-notes, **looser than settled**. Payer is pseudonymized (done, `payerPseudonym`). SSE counters are **in-process Maps** (over-admit across instances).
- **Work:** define "settled" = claimed-into-ETA and exclude queue-only/unclaimed rows from earnings *(#109)* (needs a claim-confirmation signal that doesn't exist yet — add it in P2.4); keep pseudonymization; move SSE counters to **Upstash** (`incr`+`expire`) and increment inside `start()` with try/finally; add demo-SSE per-IP/global caps *(#117/#118)*.
- **Done when:** earnings reflect only settled funds; no raw payer id; SSE can't be exhausted or over-admit.

## P2.6 — Merchant cash-out (EXIT + fee) *(main net-new build)* — ✅ DONE (devnet-verify the MPC)
> **Status 2026-06-22:** `withdrawEtaIntoAta` wraps `getETAIntoATAWithdrawerFunction`
> (`/withdrawal`) — one-hop ETA→payout-wallet ATA, merchant keypair signs+pays gas (no
> relayer/ZK; Arcium MPC queue→callback), destination ATA created idempotently first
> (treasury pays rent). `POST /api/merchants/me/cashout`: per-merchant lock, balance gate
> against the on-chain ETA balance, durable idempotency (`payouts` table + partial unique,
> migration 0008), fund the merchant SOL float, withdraw net, classify callback. Exit fee
> = 0 (`splitWithdrawal`); collection sweep deferred until pricing turns on. **Devnet-verify:**
> `destinationAddress=owner` (SDK derives the ATA) + MPC callback finalization.

- **Goal:** merchant withdraws ETA → their **payout wallet**; **% fee at exit.**
- **Builds on:** P2.1 (ETA + payout wallet), P2.4 (settled balance), P1.4 (SOL float).
- **Verified SDK truth (`@umbra-privacy/sdk@5.0.0-rc.6`):**
  - Function = **`getETAIntoATAWithdrawerFunction`** at subpath **`/withdrawal`** (the doc's `…DirectWithdrawer` / `/withdraw` is stale). Today it is **unwired** (no import, no wrapper, no route).
  - Signature: `getETAIntoATAWithdrawerFunction({ client })` → `withdraw(destinationAddress, mint, amount, options?)`.
  - **One-hop, arbitrary recipient** — pay the payout wallet directly.
  - `destinationAddress` = the **owner address** (SDK derives the ATA); *(devnet-confirm this one line)*.
  - **Does NOT auto-create the destination ATA** — **must `createAssociatedTokenAccountIdempotent` for the payout wallet's USDC ATA first** (idempotent = always-safe, no branch).
  - **Signer (merchant ETA keypair) pays gas; no relayer; no ZK.** It's an **Arcium MPC queue→callback** op → run as an **async job** (pending→confirmed), `awaitComputationFinalization` defaults on.
- **Work:** wrap the withdrawer in `umbra.ts`; idempotent-create the destination ATA; ensure the merchant keypair has SOL float (P1.4); **skim the % fee** at this boundary; async job + status surfacing; payout = the **recorded payout wallet** (custom pubkey = advanced + irreversible confirm).
- **Done when:** a merchant cashes out to their payout wallet on devnet, fee deducted, gas paid from float, pending→confirmed surfaced.

## P2.7 — Merchant dashboard — ⏭️ DEFERRED (frontend + docs/marketing pass)
> **Deferred 2026-06-22:** Phase-2 UI is deferred. The backend everything below sits on
> is done (P2.1–P2.6). Remaining = pure frontend + content: cash-out UI, payout-wallet
> settings card, sidebar `soon:true` removal, and the **false Dodo/INR/"coming soon" copy**
> across `app/docs/**` + `components/marketing/*` (must be replaced with the real crypto
> cash-out flow before public launch — tracked, not dropped).

- **Goal:** merchant manages account, key, earnings, cash-out.
- **Builds on:** P2.1–P2.6.
- **Today (verified):** cash-out is `soon:true` in the sidebar; the merchants page + docs carry **false "cash-out via Dodo / INR within hours" copy** (`merchants/page.tsx` lines 91,139,190,318,320,660-673; `docs/.../quickstart`).
- **Work:** account + `mk_` issuance; earnings views (P2.5); **cash-out UI** (P2.6); **remove all "via Dodo" / "coming soon" copy** and replace with the real crypto cash-out flow; SDK setup docs (pricing-in-code, `trustProxy`, x402 header names).
- **Done when:** full merchant lifecycle works end-to-end on devnet; no marketing copy contradicts the build.

---

## Cut from scope (deleted with the redesign)
Dodo (`lib/dodo/*`, webhook, refund/dispute, double-deposit race #102, INR topup), INR pricing/FX/money-format-INR paths, the false Dodo cash-out copy, the dead `x402_nonces` table (unless wired), dead `merchantAllowlist`, `daily` budget enum, the shared-address+memo deposit idea. *(Note: the ATA→ETA self-deposit hop is **kept** — only the Dodo trigger + treasury SPL leg go.)*

## Deferred past beta
Non-custodial (agent keys from owner wallet); fiat on-ramp (Onmeta/Transak) — only if a non-crypto path is wanted; claim daemon → real worker/queue; hot-path latency optimization (measured, not optimized); Umbra SDK rc → stable; secret-manager (KMS/Vault).

## Rejected alternatives (evaluated 2026-06-22, not used — do not re-litigate)
- **Privy for the agent/merchant Umbra-subject wallet — REJECTED.** Umbra accepts any `IUmbraSigner` (incl. MPC/remote signers) and balance decryption survives because the master seed derives from a `signMessage` *signature*, not raw key bytes — so it's *technically possible*. But it would trade Obscura's stateless, single-secret (`UMBRA_AGENT_SEED_SECRET`), I/O-free deterministic key+address derivation for: random externally-custodied keys (must store per-subject Privy IDs; `deriveSubjectEtaAddress` breaks), a hard per-op availability/auth dependency on Privy, an **existential recovery dependency** (can't reconstruct the master seed without Privy), per-signature/wallet cost, and an existential **`signMessage`-determinism** requirement. All to gain TEE custody — a property already deferred to non-custodial v2/v3. **Keep the HMAC-derived keypairs.**
- **Privy for owner login — REJECTED too. No Privy anywhere.** No Umbra conflict (it's a layer above), but it's an extra vendor/dependency/cost for nothing the simpler/free SIWS path (P1.1) doesn't already do for a crypto-native base. Owner login = plain SIWS only. (Embedded-wallet onboarding for non-crypto users could revisit this far later — not now.)

## Definition of done — "beta launched (redesigned)"
- Wallet identity (SIWS); no Google, no migration debt.
- Agent: direct **USDC** deposit (fee at entry, MPC-settled) → private per-call spend → confirmed, multi-instance-safe and **scheduled**.
- Merchant: ETA receive → claim (settled) → earnings → **cash-out to payout wallet (fee at exit)**.
- Privacy holds vs a DB/log leak (graph encrypted, logs redacted).
- Money loop tested (incl. one e2e), monitored with real alerting, dead-letters resolvable.
- Gas model: subject keypairs funded from a managed SOL float, cost recovered in USDC fees.
- Custodial trust model documented.

## Open items to confirm on devnet (cheap, before building the dependent step)
1. Withdrawal `destinationAddress` = owner address (strong evidence; 1-line confirm). [P2.6]
2. Helius enhanced-webhook payload field exactness for an SPL transfer to an ATA (`toUserAccount` vs `toTokenAccount` matching). [P1.6]

---

## Affected-file traceability checklist (every touched file → action → section)
Legend: **NEW** create · **EDIT** modify · **DEL** delete · **VFY** verify-only/keep. Built from the actual repo tree (2026-06-22) so nothing slips.

### P1.0 Foundations
- **NEW** `.github/workflows/ci.yml` — CI only (vitest + typecheck on push/PR). NOT deploy — Railway auto-deploys on branch push.
- **NEW** Railway **cron-trigger service** (short-lived, curls `cron/{reconcile,monitor,claim-daemon}` with `CRON_SECRET` Bearer, exits) + dashboard Cron Schedule. Railway cron can't hit the web service's routes directly (no HTTP scheduler).
- **EDIT** `apps/web/lib/env.ts` — make `UPSTASH_REDIS_REST_*` required in prod; boot guard.
- **EDIT** `apps/web/lib/env-consistency.ts` — add Redis-presence check.
- **VFY** `apps/web/lib/ratelimit.ts` — Redis-backed lock/in-flight (prod path).

### P1.1 Wallet identity (SIWS)
- **EDIT** `apps/web/lib/auth-config.ts` — NextAuth/Google → SIWS verify.
- **NEW** `apps/web/app/api/auth/siws/{nonce,verify}/route.ts` (or equiv) — issue/verify, Redis nonce.
- **DEL/EDIT** `apps/web/app/api/auth/[...nextauth]/route.ts` — remove or repurpose.
- **EDIT** `apps/web/lib/auth.ts` — drop mandatory `email`; identity = wallet pubkey.
- **EDIT** `apps/web/app/api/auth/sync/route.ts` — key user on pubkey.
- **EDIT** hooks `use-sync-user.ts`, `use-user.ts`, `use-signout.ts`; `components/auth/*`; `lib/onboarding.ts`, `app/onboarding/page.tsx`, `components/onboarding/*`.
- **DEP** add `@solana/wallet-standard-util`; drop `next-auth`.

### P1.2 Data-model migration
- **EDIT** `packages/db/src/schema.ts` — +`deposit` txKind; +`depositTxSignature` unique; +`merchants.payoutWallet`; +charging-period tag on transactions; drop INR/dodo cols+index; drop `dodo` from webhook enum; drop `daily` from budget_period; drop `merchantAllowlist`.
- **NEW** `packages/db/migrations/0005_*.sql` — the migration.
- **VFY** `packages/db/src/index.ts`, `apps/web/lib/db.ts` — exported types.
- **EDIT** `apps/web/app/api/agents/route.ts` — cap input INR→USDC.
- **EDIT** `apps/web/lib/money-format.ts` — drop INR formatters; bigint (#124).
- **DEL** `apps/web/lib/fx.ts`, `apps/web/lib/rates.ts` — INR↔USDG conversion (after Dodo/caps cut).

### P1.3 Payment-graph encryption
- **NEW** `apps/web/lib/graph-cipher.ts` — encrypt/decrypt helper (key in secret store).
- **EDIT** `apps/web/app/api/x402/sign/route.ts` — encrypt `amountUsdg`/`counterparty`/`merchantHost` on write.
- **EDIT** read paths: `lib/agent-queries.ts`, `lib/merchant-queries.ts`, `agents/[id]/transactions/route.ts`, `merchants/me/transactions/route.ts` — decrypt-on-read.

### P1.4 Gas/fee wallet
- **EDIT/RENAME** `packages/solana/treasury.ts`, `apps/web/lib/solana.ts` (`getTreasury`→gas/fee wallet).
- **EDIT** `apps/web/lib/umbra.ts` — `SUBJECT_UMBRA_SOL_TARGET` → optimized float; `sendSolFromTreasury` rename.
- **EDIT** `apps/web/lib/env.ts` — gas-wallet key.

### P1.5 Agent provisioning
- **EDIT** `apps/web/app/api/agents/route.ts` — float not flat 0.05 seed; USDC cap.
- **EDIT** `apps/web/lib/umbra.ts` — `fundSubjectAddressIfNeeded`, `registerSubjectOnUmbra`.
- **VFY** `apps/web/lib/agent-keys.ts`.

### P1.6 Direct USDC deposit (replaces Dodo)
- **DEL** `apps/web/lib/dodo/{client,webhook}.ts`; `app/api/webhooks/dodo/route.ts`; `app/api/topup/{quote,session,status}/route.ts`; `components/topup/*`; hooks `use-create-topup-session.ts`,`use-topup-quote.ts`,`use-topup-status.ts`; pages `(user)/topup/page.tsx`,`(user)/topup/done/page.tsx`.
- **EDIT** `apps/web/app/api/webhooks/helius/route.ts` — add deposit-watch path (port in-flight-memo idempotency here).
- **EDIT** `apps/web/lib/helius.ts` — register agent addresses (`appendAddressesToWebhook`), authHeader verify.
- **EDIT** `apps/web/lib/umbra.ts` — split `depositTreasuryToEncryptedAccount`→ATA→ETA-only, rename; settle on callback-finalized.
- **REWRITE** `apps/web/lib/pricing.ts` — % of USDC (deposit fee).
- **VFY** `apps/web/lib/settlement.ts` — callback classification reused for deposit.

### P1.7 Spend path
- **EDIT** `apps/web/app/api/x402/sign/route.ts` — durable idempotency; period tag; delete local `CLUSTER_CAIP2` map → use x402-solana consts; per-call gas+fee.
- **EDIT** `packages/sdk/src/index.ts` — send idempotency key.
- **EDIT** `apps/web/lib/budget-ops.ts` — period tag use.
- **EDIT** `packages/db/src/schema.ts` — wire or **DEL** `x402_nonces`.
- **VFY** `lib/inflight.ts`, `lib/ratelimit.ts` — idempotency key ≠ in-flight lock.

### P1.8 Confirm/reconcile/monitor
- **EDIT** `app/api/cron/monitor/route.ts` — real alerting (Sentry/Slack) not console.
- **EDIT/EXTEND** `app/api/admin/helius/reconcile/route.ts` — `uncertain` dead-letter resolution (this admin route already exists).
- **VFY** `app/api/cron/reconcile/route.ts`, `lib/reconcile.ts`, `app/api/webhooks/helius/route.ts` (spend-confirm stays).
- **NEW** alerting integration module.

### P1.9 Agent dashboard & API
- **EDIT** pages `(user)/dashboard/page.tsx`, `(user)/agents/[id]/page.tsx`, `(user)/agents/[id]/spends/page.tsx`.
- **EDIT** `lib/agent-queries.ts`, `lib/agent-serialize.ts`; hooks `use-agent*.ts`, `use-create-agent.ts`; `components/{agents,dashboard}/*`.
- **EDIT** `app/api/agents/[id]/{balance,transactions}/route.ts`, `app/api/me/route.ts` — USDC, decrypt-on-read.
- **NEW** deposit-address + "send USDC" UI (replaces topup components).

### P2.1 Merchant identity + payout
- **EDIT** `apps/web/lib/merchants.ts` — float not flat seed; capture `payoutWallet`.
- **EDIT** `app/api/onboarding/role/route.ts`, `app/api/merchants/route.ts`, `apps/web/scripts/provision-merchant.ts`.
- **EDIT** `apps/web/lib/helius.ts` — `registerMerchantPayoutAddress`.

### P2.2 Merchant SDK hardening
- **EDIT** `packages/merchant-sdk/src/express.ts` — bind callbackSig, Redis replay, remove `proofSignature`, trustProxy.
- **EDIT** `packages/merchant-sdk/src/attestation.ts` + `apps/web/lib/attestation.ts` — sign callbackSig.
- **EDIT** `packages/merchant-sdk/src/{types.ts,index.ts}`; `app/api/x402/sign/route.ts` (drop proofSignature emit; x402 header names).
- **VFY** `app/api/attestation-key/route.ts`.

### P2.3 Inbound path
- **VFY/EDIT** `app/api/x402/sign/route.ts` (note→merchant ETA), `apps/web/lib/umbra.ts` (`createReceiverClaimableUtxo`).

### P2.4 Claim daemon
- **EDIT** `app/api/cron/claim-daemon/route.ts` — persistent scan cursor + nullifier-vs-failure classification.
- **EDIT** `packages/db/src/schema.ts` — cursor storage (new col/table).
- **VFY** `apps/web/lib/umbra.ts` (scan/burn wrappers).

### P2.5 Merchant earnings / analytics
- **EDIT** `apps/web/lib/merchant-queries.ts` — settled (claimed-into-ETA) semantics.
- **EDIT** `app/api/merchants/me/events/route.ts`, `apps/web/lib/event-broker.ts`, `app/api/demo/recent/route.ts` — SSE→Redis + caps.
- **VFY** `lib/pseudonym.ts`, `app/api/merchants/me/transactions/route.ts` (pseudonym done).

### P2.6 Merchant cash-out
- **EDIT** `apps/web/lib/umbra.ts` — NEW `getETAIntoATAWithdrawerFunction` wrapper (`/withdrawal`) + idempotent dest-ATA create.
- **NEW** `app/api/merchants/me/cashout/route.ts` + async withdrawal job/cron; fee skim.
- **VFY** `packages/db/src/schema.ts` — `payout` txKind for cash-out records.

### P2.7 Merchant dashboard + docs cleanup
- **EDIT** pages `(merchant)/merchants/{page,dashboard,settings,payments,apis}.tsx`; `components/merchants/*` (sidebar `soon:true`, payout-wallet-card, cash-out UI); hooks `use-merchant*.ts`; `lib/merchant-apis.ts` + `app/api/merchants/me/apis/**`.
- **EDIT (DOCS)** `app/docs/**/*.mdx` — remove Dodo/INR/USDG copy; fix to USDC, SIWS, deposit, cash-out, x402 header names. Specifically: `merchants/{deploy,flow,install,pricing,quickstart,receipts,reference}`, `agents/{quickstart,install,flow,reference,advanced,errors}`, `concepts/{x402,networks,spend-caps,mixer}`, and `app/docs/page.tsx`.
- **EDIT** marketing: `components/marketing/*` (footer "Solana × Dodo × x402", earnings-card "→ bank (Dodo)").

### Cross-cutting / not yet placed
- **VFY** `lib/demo-orchestrator.ts`, `app/api/demo/run/route.ts`, `app/demo/page.tsx` — demo flow uses the spend path; update for USDC/SIWS.
- **VFY** `lib/error-messages.ts`, `lib/parse-api-error.ts` — strip Dodo/INR error strings.
- **VFY** `lib/solscan.ts` — explorer links (unaffected unless cluster strings change).
- **VFY** `lib/merchant-auth.ts`, `lib/agent-auth.ts`, `lib/merchant-keys.ts`, `lib/agent-keys.ts` — runtime API-key auth (kept; confirm no INR/Dodo coupling).

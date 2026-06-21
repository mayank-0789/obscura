# Obscura — Beta Launch Plan (LOCKED)

> Target: a **custodial mainnet beta** on USDC. Build & harden on devnet, flip to
> mainnet last. Non-custodial is the documented v2 direction, **not** in beta scope.

## Scope decisions (locked)

- **Custodial beta.** Operator holds the master seed, signs server-side. This is
  the trust model we launch with; it is documented honestly, not hidden.
- **No multisig** for the beta. Treasury protection = proper secret management +
  a documented blast-radius/response plan. Multisig is a post-beta item.
- **No smart contracts written.** Privacy = the deployed **Umbra program**; money
  = the standard **token program**. Obscura is SDK + backend glue that *calls*
  these. The only scenario that would pull in a contract is on-chain-enforced
  spend caps, and we'd reuse **Squads**, not write our own. Out of beta scope.
- **Non-custodial = v2.** Move key-holding + signing into the agent SDK (hybrid:
  fiat top-up stays custodial, spending becomes agent-signed). Deletes the master-seed
  risk, the DB graph leak, and custody at the root. Planned, not built in beta.

## Order of work (the spine)

Stop the leak → make it un-loseable & multi-instance-safe → make it fast → turn on real money.
Each phase is safe to build only once the one before it holds.

Phases 1–3 are done on **devnet** (bugs cost nothing). Phase 4 is the **mainnet** flip.

---

## Phase 1 — SECURE (privacy + key safety) · grant M1 · devnet

1. **Encrypt the payment graph.** Stop storing `counterparty`, `merchantHost`,
   `amountUsdg` as plaintext in `transactions`. App-layer encryption with a key in
   the secret manager (not the DB). Dashboards decrypt on read.
2. **Redact logs everywhere.** Audit every `console.*` for amounts/addresses;
   truncate addresses, drop exact amounts. Finish what `umbra.ts` started —
   especially `x402/sign` and the webhooks.
3. **Master seed → real secret manager** (not a raw host env var) + written
   rotation procedure + documented blast radius.
4. **Honest trust doc.** One page: what's custodial, what's protected against whom,
   and that non-custodial is the v2 plan. Protects us with reviewers and users.

## Phase 2 — RELIABLE (don't lose money) · grant M2 + M3 · devnet

5. **Tests on the money path first.** Integration tests for sign → pay → verify →
   claim, plus failure branches (`signing_failed`, over-cap, non-finalized callback).
   Add CI to run them on every push. *(Foundation — do before any reliability refactor.)*
6. **In-flight state → Redis.** The double-spend guard (in-memory `Set`/`Map` in
   `x402/sign`) must be shared so two app instances can't both let a payment through.
   Redis is already half-wired.
7. **Lock the claim daemon.** One run per merchant at a time; no overlapping crons.
8. **Money-correctness in the merchant SDK.** Today it checks the payment tx exists
   & succeeded, but not that it moved the right amount to the right merchant. Tighten
   as far as the mixer allows; document the residual assumption.
9. **User cash-out + refund path.** Let a user withdraw unspent balance; define what
   happens when an agent pays but the API call fails. "Money in, never out" is a
   trust-killer even in beta.
10. **Monitoring/alerting** on stuck/in-flight payments — something that shouts when
    money is wedged, beyond the silent `reconcile` cron.

## Phase 3 — FAST (make it feel instant) · after correctness is locked · devnet

11. **Trim the hot path.** Parallelize/cache the encrypted-balance query; revisit
    callback-finalization waits. The ZK proof is the floor; the surrounding waits aren't.
12. **Claim daemon → real worker/queue** instead of "2 merchants per cron tick," so
    it scales past the demo.

## Phase 4 — MAINNET (flip the switch last) · grant M4 + M5

13. **Exercise the real USDC 6-decimal path** (devnet used 9-decimal WSOL — untested;
    classic "off by 1000x" risk). First real test happens at the flip.
14. **Real treasury float + INR→USDC top-up bridge** (today a manual crypto float).
15. **Move off the release-candidate Umbra SDK** if a stable release exists by then.
16. **Public beta:** onboard first external merchants/agents + write-up.

---

## 🚨 SHIP-STOPPERS — beta cannot launch with these open

From the backend audit (2026-06-20, full detail in `BACKEND-AUDIT.md`). These three are
hard gates — every other item can slip, these cannot:

- [ ] **S1 — Reconcile cron must confirm on `callbackStatus='finalized'`, not queue-tx success** *(CRITICAL)* — `apps/web/app/api/cron/reconcile/route.ts`. Today it stamps payments whose mixer callback never landed as "confirmed & delivered," corrupting merchant earnings. Highest-leverage fix in the audit.
- [ ] **S2 — Merchant SDK must decode the tx and bind it to recipient + amount + asset** *(CRITICAL)* — `packages/merchant-sdk/src/express.ts`. Today anyone who observes *any* successful Umbra tx can replay its signature in a forged envelope and get the paid API for free.
- [ ] **S3 — Merchant SDK resource-URL must honor `X-Forwarded-Proto` / trust-proxy** *(DEPLOY BLOCKER)* — `packages/merchant-sdk/src/express.ts:211`. Behind a TLS-terminating proxy (Railway, etc.) it compares `http` vs the agent's `https` and rejects **every legitimate payment**.

---

## Audit findings merged into milestones (2026-06-20)

Source: `BACKEND-AUDIT.md` — 31 confirmed findings after adversarial verification. Mapped
to phases below. "NEW" = not previously on the roadmap. Ship-stoppers repeated here for tracking.

### Phase 1 — SECURE (fold into M1)
- [ ] **Pseudonymize payer id in merchant transactions API** — `apps/web/app/api/merchants/me/transactions/route.ts:44`. Emit `HMAC(merchantId, agentId)`, not the raw stable UUID. *(NEW — a privacy leak distinct from the DB-graph encryption; lets a merchant track a payer across all payments.)*
- [ ] **Constant-time cron secret compare** — `apps/web/lib/cron-auth.ts:28`. Use `timingSafeEqual`; raise `CRON_SECRET` min length to 32.
- [ ] **Rate-limit `/api/auth/sync`** — `apps/web/app/api/auth/sync/route.ts`. Lone authenticated write with no `checkLimit`.

### Phase 2 — RELIABLE · money correctness (fold into M2)
- [ ] 🚨 **S1 — reconcile confirm-on-`finalized`** *(CRITICAL)* — `cron/reconcile/route.ts:66-140`.
- [ ] 🚨 **S2 — merchant SDK bind tx to recipient/amount/asset** *(CRITICAL)* — `merchant-sdk/src/express.ts:199-246`. Also remove or justify the unused `proofSignature` field so it isn't mistaken for a control.
- [ ] **Validate `payTo` against an active registered merchant before minting the note** — `x402/sign/route.ts:179`. Else funds leave the agent into an unclaimable note, marked confirmed, no error. *(NEW. `budgets.merchantAllowlist` exists but is unused.)*
- [ ] **Fix Dodo webhook double-deposit race** — `webhooks/dodo/route.ts:100-219`. Wrap claim+credit in a tx with `SELECT FOR UPDATE` / advisory lock, or set the in-flight memo atomically in the same INSERT. *(NEW — one INR payment can fire two treasury deposits.)*
- [ ] **Dead-letter / widen the reconcile window** — `cron/reconcile/route.ts:42`. Pending spends >24h are abandoned with the cap still debited, no refund, no alert. *(NEW.)*
- [ ] **Tag tx with its charging period; skip cap-revert across a period boundary** — `cron/reconcile/route.ts:104`. *(NEW — reverting a stale spend corrupts the fresh period's `spent_usdg`.)*
- [ ] **Agent SDK: treat post-send `network_error` as terminal + add a durable idempotency key** — `sdk/src/index.ts:28-40,163`. Prevents double-debit under horizontal scaling.
- [ ] **Merchant SDK: reserve `queueSig` atomically before the RPC** — `express.ts:222-274`. Same-instance concurrent requests with one valid envelope all pass today.
- [ ] **Wire `x402_nonces` for durable replay protection — or delete the dead table + misleading comment** — `schema.ts:289`.
- [ ] **Topup two-hop: idempotent hop-1, recover-on-hop-2-failure, add a sweep cron** — `lib/umbra.ts:251-291`. Funds can strand in the subject ATA, invisible to balance queries.
- [ ] **Merchant earnings: exclude queue-only-confirmed rows until settlement verified** — `merchant-queries.ts:16`. (Follows from S1.)
- [ ] **Re-derive `cap_usdg` from `cap_inr` on period reset (or enforce in INR)** — `agents/route.ts:73`. Cap silently drifts with FX.
- [ ] **`safeRevertCap`: thread the increment's budget id into both reverts** — `x402/sign/route.ts:139,314`. Latent until daily budgets ship.
- [ ] **Lazy reset: handle non-monthly periods, or reject them at creation** — `x402/sign/route.ts:106`.
- [ ] **`decodePaymentRequirements`: gate accepted networks by configured cluster** — `x402/sign/route.ts:244`.
- [ ] **Claim daemon: distinguish nullifier-rejects from real failures + persist a per-merchant scan cursor** — `cron/claim-daemon/route.ts:77-134`.

### Phase 2 — RELIABLE · abuse / multi-instance hardening
- [ ] **Demo SSE: per-IP + global connection cap** — `demo/recent/route.ts`. Currently unauthenticated, uncapped.
- [ ] **SSE per-merchant counter: increment inside `start()` with try/finally; move to Redis** — `merchants/me/events/route.ts`. In-process Map over-admits across instances.
- [ ] **Rate limits: key off the trusted proxy IP, not raw `X-Forwarded-For`** — `demo/run/route.ts`, `webhooks/helius/route.ts`.

### Phase 4 — MAINNET / deploy hardening
- [ ] 🚨 **S3 — merchant SDK resource-URL trust-proxy** *(DEPLOY BLOCKER)* — `express.ts:211`. *(Arguably fix now — the SDK is already published at v0.1.2.)*
- [ ] **`resolveRpcSubscriptionsUrl`: map `http→ws`, `https→wss`** — `lib/umbra.ts:94`. Breaks non-TLS self-hosted setups.
- [ ] **`formatUsdg`/`formatInrExact`: format with bigint div/mod, no Number cast** — `money-format.ts:17`. Display-only, precision loss above ~$9B aggregate.
- [ ] **FX floor-divide: document the rounding policy** — `rates.ts:4`. Economically negligible; hygiene only.

---

## Definition of done — "beta launched"

- **All three ship-stoppers (S1, S2, S3) closed and tested** (see audit section above).
- Privacy holds even against a DB/log leak (Phase 1).
- Core money loop is tested, multi-instance-safe, and monitored (Phase 2).
- Users can get money back out (refund/cash-out).
- Real USDC moves correctly on mainnet; first external merchants & agents onboarded.
- Custodial trust model + non-custodial v2 plan are publicly documented.

## Judgment calls baked in (vetoable)

- **Tests (#5) before Redis/reliability work** — refactoring untested money code
  creates the bugs we're trying to prevent.
- **User cash-out (#9) is in beta scope, not mainnet** — a custodial beta that
  can't return funds is a harder trust sell than the privacy story itself.

# Umbra SDK — Withdrawal Capability: Verified Findings

> **RESOLVED on devnet 2026-06-26 (dUSDC, rc.6).** Question #1 below is answered:
> `destinationAddress` is **IGNORED** — the direct withdrawer always pays the
> **signer's own ATA**. Traced in the compiled SDK (`buildWithdrawalData` never reads
> it; the only recipient account is `userSplAta`), and confirmed by the official
> **rc.9 deleting the param from the signature entirely**. So a one-hop withdraw to an
> arbitrary payout wallet is impossible on this path.
> **FIX (implemented + devnet-verified): two-step cash-out** — (A) `withdrawEtaIntoOwnAta`
> (ETA → merchant's own ATA), (B) `sweepOwnAtaToPayout` (merchant-signed SPL transfer
> own-ATA → payout wallet). Reconcile resumes either step from on-chain truth.
> Measured fees (corrects "fee = 0" below): **withdrawal protocol fee = 57/16384 ≈
> 0.35%** (`getHardcodedWithdrawalProtocolFeeProvider` = 57, NOT 0); deposit 0;
> create-UTXO/spend 57 (borne by the merchant — receives net); claim 0; relayer 0.

> For the merchant cash-out feature. Verified against `@umbra-privacy/sdk@5.0.0-rc.6`
> type definitions (`.d.ts` — source of truth) + `API.md` + README, with exact
> citations. **No money-out code should be written until the "Must verify on
> devnet" items below are settled empirically.**

## The function

`getEncryptedBalanceToPublicBalanceDirectWithdrawerFunction` (main `/umbra` subpath)
and `getETAIntoATAWithdrawerFunction` (`/withdrawal` subpath) are the **same
function**, aliased. This is the **direct** (non-mixer) withdrawal path.

Returned function signature (`operations/withdrawal/index.d.ts:168`):
```
(destinationAddress: Address, mint: Address, withdrawalAmount: U64, options?) => Promise<WithdrawResult>
```

## ✅ Verified (high confidence, from .d.ts)

- **Finalization = same model as deposits.** `WithdrawResult = { queueSignature,
  callback?: { status: "finalized" | "pruned" | "timed-out", signature?, elapsedMs }, rentClaim? }`
  (`index-l9rNqfnd.d.ts:278`, `:215`). Awaits the MPC callback **by default**.
  → Confirm only on `callback.status === "finalized"` (respects ship-stopper S1).
  → `"timed-out"` is **ambiguous, not failed** — the callback may still land later;
    must be reconciled, exactly like non-finalized spends. Never blind-retry.
- **Two-phase on-chain.** Queue ix returns immediately; the **encrypted balance is
  not debited until the Arcium MPC callback** decrypts, checks
  `balance >= amount + fees`, debits, and transfers to the destination. So a failed
  withdrawal moves **nothing** (no balance change without a finalized callback).
- **Amount** is `U64` (bigint), **gross**, in **base units** (1_000_000 = 1 USDC).
- **Error type** `EncryptedWithdrawalError` with discriminated `stage`:
  `initialization | validation | mint-fetch | pda-derivation | instruction-build |
  transaction-build | transaction-compile | transaction-sign | transaction-send`.
  All stages **before** `transaction-send` ⇒ funds definitely did not move.
  `transaction-send` ⇒ **ambiguous** (queue may have landed) → reconcile, don't retry.
- **Fee is currently zero.** The SDK's hardcoded withdrawal fee provider is
  `0 base fee, 0 BPS` (`API.md:37079`). So today the recipient receives exactly the
  requested amount, and the on-top-vs-deducted doc contradiction is moot.

## ⚠️ Important design implications

- **Direct withdrawal is LINKABLE (not private at the exit).** The fact of the
  withdrawal and the **destination account are observable on-chain**; only the
  *amount* is hidden by the MPC (`withdrawal/index.d.ts:535-546`). The docs say
  verbatim: *"Use the UTXO claim path instead when the withdrawal must be unlinkable
  from the original deposit."* So a direct cash-out **publicly links the merchant's
  Umbra (ETA) identity → their payout wallet.** Unlinkable exit requires the
  UTXO/mixer claim path (Groth16 proof, same heavy machinery as the claim-daemon).
  → **Product decision required.** (DECISION PENDING)

## 🚩 Must verify on devnet BEFORE writing the real flow (docs contradict / silent)

1. **Is `destinationAddress` a wallet or an ATA?** Type docs say "Associated Token
   Account address" (`:398, :451, :574`); README/examples pass `signer.address` (a
   wallet). MEDIUM confidence either way. **A wrong guess sends funds to the wrong
   account.** → Probe: withdraw a tiny amount, observe where it lands.
2. **Does the SDK create the destination ATA, or must it pre-exist?** NOT DOCUMENTED
   (the on-chain accounts include `associatedTokenProgram`, hinting at possible
   auto-create, but unconfirmed). → Probe both: missing-ATA and pre-created-ATA.
   Safe default: **we create the ATA idempotently ourselves** (treasury pays rent).
3. **Who pays SOL gas?** NOT DOCUMENTED; standard assumption = the signer (the
   merchant's custodial keypair, funded with ~0.05 SOL at provisioning). → Confirm
   the subject's SOL is what's spent; add a top-up if depleted.

## Lower-priority gaps
- No protocol **minimum** withdrawal (NOT DOCUMENTED) → we impose our own (~$1).
- No runtime **fee-quote** API → fee is currently 0; re-verify before mainnet, and
  don't assume 0 forever.
- Doc version drift: `.d.ts` says on-chain ix `v18`/"V14", `API.md` says `v11`/"V4"
  for the aliased function. Cosmetic for us (we call the SDK), but noted.

## Cash-out design decisions locked so far (PARKED pending probe)
From the brainstorming session — settled, so we don't re-litigate on resume:
- **Form:** crypto withdrawal to the merchant's own Solana wallet (USDC). Fiat/INR
  off-ramp = v2.
- **Destination:** one **saved payout wallet**, set in settings; changes are
  **session-auth only** (never an `mk_` API key) + confirmation + cooldown before
  first use (a leaked API key can't redirect funds).
- **Trigger/amount:** manual "Withdraw" button, full or partial (≥ ~$1 minimum).
- **Safety:** auto-process + **per-merchant rolling 24h cap** + operator **alert**
  on every withdrawal.
- **Fees:** we add none in beta; treasury pays SOL gas + destination-ATA rent;
  Umbra protocol fee currently 0.
- **Reliability:** reuse the spend pattern — pending → confirmed-on-`finalized`,
  `timed-out` reconciled, failure restores nothing-moved.

**Still OPEN (decide after probe):** direct (linkable) vs mixer/UTXO (unlinkable)
exit path. Probe NOT yet written (deferred by request).

## Folded in from the full-SDK study (2026-06-21) — also part of this track

A 16-agent study of the whole SDK vs our usage (4 confirmed findings) surfaced two
money-safety primitives we don't use yet. Both belong on the cash-out track because
they share the exit/recovery machinery.

- **Stranded-fund recovery (F1, HIGH).** When an Arcium MPC callback never finalizes,
  custodial USDG sits staged in the pool ATA and today the only remedy is manual
  on-chain surgery (deposit path throws "manual reconciliation needed"; sign path
  holds the cap pending). The SDK ships `getStagedSplRecovererFunction`
  (`account/index.d.ts:453`; native SOL = `getStagedSolRecovererFunction:236`) which
  sweeps it back in **one call, no MPC/ZK** — pool ATA + token program auto-derived.
  Returned fn: `(mint, amount, destinationAta, optionalData?, hooks?) => Promise<sig>`.
  → Build a guarded operator recovery routine alongside withdraw (same Umbra exit
    surface). Most directly fits the Dodo deposit path's staged-SPL scenario.
- **On-chain recipient registration check (F2, MEDIUM).** Before minting a receiver
  note we only check our own DB (`merchants.umbraStatus='active'`), which can drift
  from chain. `getUserAccountQuerierFunction` (`query/index.d.ts`) returns the decoded
  account with `isUserAccountX25519KeyRegistered`; asserting `state==='exists'` + key
  registered is the authoritative pre-send guard. **Post-beta hardening** — adds a
  hot-path round-trip; the DB check (we control registration) suffices for beta.
- **F4 = this exact withdraw path**, confirmed: `getETAIntoATAWithdrawerFunction` is
  what refunds, dispute clawbacks, and merchant cash-out all use. No new work.
- **No "wrong" findings** — our Umbra usage is correct and not over-complicated. The
  only simplify was a 4-line wss-URL regex duplicated across `umbra.ts` + 2 scripts
  (F5, LOW); left as-is — its other half is the master-seed key derivation, not worth
  churning crown-jewel address derivation for marginal dedup.

## The empirical probe (proposed, devnet only)
A throwaway script: register a test subject, deposit a tiny USDC amount to its ETA,
then withdraw to (a) a fresh wallet with no ATA and (b) a wallet with a pre-created
ATA. Record: which call shape works, where tokens land, exact balance delta vs
received, gas source, and the `WithdrawResult.callback.status`. Settles items 1–3
with zero guesswork before any production code.

# Obscura v2 — Non-Custodial Migration Plan

> **Status:** planning. Nothing in this document has been built yet.
> **Written:** 2026-08-09, against working tree `2d7ee20` (clean, `main`).
> **Basis:** a full source read of `@umbra-privacy/sdk` `5.0.0-rc.6` and `5.0.0-rc.9`
> (npm tarballs — every `umbraprivacy.com` host is dead, so the package *is* the docs).

Every claim below is tagged:

- **[VERIFIED]** — read directly from SDK `.d.ts` / `API.md` / our own source.
- **[TO VERIFY]** — plausible but unconfirmed; needs the devnet probe in §5.
- **[DECISION]** — a choice we are making, not a fact.

---

## 1. Why v2

v1 is custodial by construction. `UMBRA_AGENT_SEED_SECRET` derives every agent and
merchant keypair (`apps/web/lib/umbra.ts:63-85`), and because Umbra derives its
decryption keys from that signer's signature, the operator can **spend any balance,
read any balance, and see the entire agent↔merchant graph**.

The README states this honestly — the privacy guarantee is *against everyone else*.
But it means the product claim "confidential payments" is true for chain observers and
false for the operator, and that is the wrong shape for a raise.

**The v2 goal is to remove Obscura from the position of being able to lie.**

---

## 2. Ground truth from the SDK read

These findings are why v2 is much cheaper than we assumed.

### 2.1 Umbra is natively non-custodial [VERIFIED]

From `master-seed-schemes` (**byte-identical in rc.6 and rc.9**, frozen since v3):

```
signature  = signer.signMessage(utf8(UMBRA_MESSAGE_TO_SIGN))   // Ed25519, deterministic
masterSeed = kmac256(MASTER_SEED_DOMAIN, signature, { dkLen: 64, personalization: … })
```

`createSignerFromWalletAccount({ wallet, account })` is documented as *"the primary
adapter for browser wallets (Phantom, Backpack, Solflare…)"*, requiring the
`solana:signTransaction` and `solana:signMessage` features.

**Custody was our choice, not Umbra's constraint.** We substituted
`createSignerFromPrivateKeyBytes(HMAC-derived key)` as a synthetic per-subject wallet.
Going non-custodial is fundamentally *a signer swap*.

This also explains the INVARIANT at `umbra.ts:91` — Ed25519 signatures are deterministic,
so the same message always yields the same seed.

### 2.2 A merchant can verify a payment without trusting anyone [VERIFIED]

Note payloads are AES-encrypted under an **X25519 ECDH** shared secret. The indexer
publishes `depositorX25519PublicKey` per note. The AES plaintext is 68 bytes:

```
0..8    amount (LE u64)
8..40   destination address
40..56  modified generation index
56..68  domain separator
```

`DecryptedStealthPoolNoteData` therefore gives the **recipient**, using only its own key:
`amount`, `destinationAddress`, `treeIndex`, `insertionIndex`, `h1Hash`, `h2Hash`,
`kind`, `source`.

**Consequence: the ed25519 attestation is not structurally necessary.** A merchant that
holds its own key reads the amount in plaintext. The payer cannot lie about it.

### 2.3 Notes can be bound to a specific HTTP request [VERIFIED]

```ts
CreateStealthPoolNoteOptions.optionalData?: OptionalData32   // exactly 32 arbitrary bytes
```

Documented as *"stored in the proof account … for application-specific metadata."*
We put `H(resourceUrl ‖ nonce ‖ amount)` there — that is the anti-replay binding that
makes a decrypted note a *receipt for this call* rather than "some payment happened."

### 2.4 Claiming can be delegated without spend authority [VERIFIED]

From `claim/self-into-encrypted.ts`:

> *"In the receiver-claimable variant, the locker key pair comes from the recipient's
> permanent user account (`masterViewingKey` + `poseidonPrivateKey`), **allowing a third
> party to claim on their behalf**."*

So a self-custody merchant can keep using our claim daemon by sharing MVK + Poseidon key
while retaining the Ed25519 signing key. **[TO VERIFY]** that this pair confers no spend
authority in practice.

### 2.5 The SDK already ships the persistence we hand-rolled [VERIFIED]

`persistence/store` + `persistence/adapters`, **byte-identical in rc.6** (no upgrade needed):

- `StorageBackend` — three methods (`read` / `write` / `delete`, opaque blobs by key).
- Scan-range tracking: `mergeRanges`, `findUnscannedRanges`, `createUtxoKey`. The scanner
  *"loads getScanProgress → computes gaps → skips fully-scanned trees."*
- A nullifier lifecycle state machine: `scanned → submitted → processing →
  confirmed | failed | timed-out`, with `ALLOWED_TRANSITIONS`, `isValidTransition`,
  plus `reconcileWithOnChainState`, `syncFromIndexer`, `nullifierExistsInTreaps`.
- Injected via `utxoDataStore?` / `nullifierStore?` on the client factory.

SDK docs: *"defaults are in-memory closures suitable for ephemeral use; production
applications inject custom variants."* **We are running the in-memory defaults** — that is
the real root cause of "the storeless scanner re-sees every note each tick," and why
`claimed_notes` + `isNullifierAlreadyBurnt` exist. Migrations `0015`/`0016` (`umbra_kv`
created then dropped) were an abandoned attempt at exactly this.

### 2.6 rc.6 → rc.9 is one real change [VERIFIED]

Everything else in the diff is tsup chunk-hash renaming. The single semantic change is in
`operations/withdrawal`: the field `readonly destination: Address` was **removed**, and the
docs changed to *"back into the **signer's own** public Associated Token Account."*

**This confirms our workaround comment verbatim** (`umbra.ts:378-381`). The two-step
cash-out is permanent architecture, not debt.

### 2.7 Corrections to our own docs [VERIFIED]

| Our claim | Reality |
|---|---|
| README: Path A has *"24-account manual wiring; SDK does not expose a high-level helper"* | **False.** `operations/transfer` ships `getTransferorFunction` with 8 variants, API-identical in rc.6. Path B is still right on privacy grounds — the *stated reason* is wrong. |
| Brain: `UMBRAD2…` executable on devnet **and** mainnet | It is the **mainnet** program. Devnet uses `DSuKkyqGVGgo4QtPABfxKJKygUDACbUhirnuv63mEpAJ`. Both configs fully populated; nothing blocks the mainnet flip. |
| README: Dodo top-ups, `/api/topup`, NextAuth, `UMBRA-DEPS.md`, `lib/rates.ts`, "withdrawals not wired" | All false. Auth is SIWS, deposits are Helius-webhook direct, cash-out shipped, those files do not exist. |

---

## 3. Target architecture

### 3.1 Payment — today

```
Agent SDK ──POST /api/x402/sign──► Obscura
                                     ├─ derive agent key from master seed
                                     ├─ decrypt balance, Groth16 (~10s), submit, await MPC
                                     └─ sign ed25519 attestation
                                          │
Merchant SDK: decode → checkAttestation(OBSCURA_PUBKEY) → getTransaction(queueSig)
                            ▲
                      trusts Obscura
```

### 3.2 Payment — target

```
Agent (hosted OR self-custody) ──► mixer note, optionalData = H(resource‖nonce‖amount)
                                     │
Merchant SDK: decode → getTransaction(queueSig)
                        ├─ extract AES blob
                        ├─ X25519 ECDH + AES-decrypt with OWN key
                        ├─ assert amount, destinationAddress
                        └─ assert optionalData == expected
                            ▲
                      trusts nobody
```

### 3.3 Cash-out — today, and after non-custody

```
TODAY          STEP A  ETA → self-burnable note → burn into subject's OWN ATA
               STEP B  own ATA → payout wallet (plain SPL transfer)

NON-CUSTODIAL  STEP A  ETA → note → burn into the MERCHANT'S OWN WALLET ATA
               STEP B  — deleted, the funds are already home —
```

Step B exists only because the merchant's identity is `HMAC(seed, merchantId)`, an address
they do not control. Once the signer *is* their wallet, "the signer's own ATA" **is** their
ATA.

| | today | non-custodial |
|---|---|---|
| Step B (`sweepOwnAtaToPayout`) | required | **deleted** |
| `merchants.payout_wallet` | required | vestigial / optional re-routing |
| A stuck payout leaves funds under | **Obscura's** derived key | the **merchant's own** key |

The last row is a strict safety upgrade: the bad state stops being custodial.

---

## 4. Stages

Ordered by dependency. Stages 0 and 1 are independent of every open question.

### Stage 0 — Prerequisites (no Rust, ~2 days)

Must land before touching the payment path.

| # | Item | Where |
|---|---|---|
| 0.1 | **Post-mixer double-spend window.** The `try` spans the mixer call *and* the DB update *and* attestation signing; the `catch` reverts the cap, marks the tx `failed` (dropping it out of the partial unique index) and releases the idempotency lock. A throw after a finalized transfer ⇒ a retry makes a **second real transfer**. | `app/api/x402/sign/route.ts:219-322` |
| 0.2 | **`/demo` is broken.** Posts `{paymentRequiredHeader, resourceUrl}`; `SignBody` requires `idempotencyKey`. Every run 400s. | `lib/demo-orchestrator.ts:179` vs `x402/sign/route.ts:29` |
| 0.3 | **Route-level test harness.** `tests/integration/budget.test.ts` already proves pglite works — extend it to the sign route and inject the failure in 0.1. | `apps/web/tests/integration/` |
| 0.4 | README truth-up (§2.7) + make the repo public (grant M1). | `README.md` |

> 0.1 lives precisely in the untested layer, and the infrastructure to catch it is already
> in the repo. **In self-custody this bug migrates to the agent SDK — fix it properly now
> or re-create it client-side.**

### Stage 1 — Store injection (no Rust, ~2 days, zero dependencies)

Available in rc.6 today. The cheapest real win in the repo.

- Add `lib/umbra-store.ts` implementing `StorageBackend` over Postgres (~60 lines,
  3 methods). Reinstate the `umbra_kv` table from migration `0015`.
- Pass `utxoDataStore` + `nullifierStore` into `buildSubjectUmbraClient`
  (`lib/umbra.ts:105`).
- Delete `lib/claim-ledger.ts` (48 lines), `tests/claim-ledger.test.ts` (105), and the
  `claimed_notes` table (migration `0017`).
- Shrink `app/api/cron/claim-daemon/route.ts` from 312 → ~130 lines.

**Net ≈ −350 lines and one table.** More importantly, `isNullifierAlreadyBurnt` — which
matches on `"0x6d64"` / `"custom":28004` inside an error blob, with a comment conceding the
digits could coincide — is replaced by reading the on-chain nullifier treap.
**We stop inferring money state from error strings.**

Performance: the claim daemon goes from **O(whole tree) per merchant per tick** to
**O(new notes)**. The gap widens as the tree grows.

### Stage 2 — Merchant self-verification (no Rust, ~3 days, gated by §5)

Add a verification mode to the merchant SDK; keep attestation for hosted mode.

```ts
obscura({ merchantEtaAddress, verify: "attestation" | "self" | "either" })
```

- `"attestation"` — today's behaviour. Unchanged, still correct for hosted agents.
- `"self"` — decrypt the note with the merchant's own key; assert amount, destination and
  the `optionalData` binding.
- `"either"` — transition default, so hosted and self-custody agents can hit the same
  merchant.

`lib/attestation.ts`, `packages/merchant-sdk/src/attestation.ts` and the golden test
vectors all stay.

**Latency:** the merchant SDK already calls `getTransaction(queueSignature)`. If the AES
blob is recoverable from that transaction (§5), self-verification is a drop-in swap for
`checkAttestation` at **zero added latency** — and we can drop the second
`getTransaction(callbackSignature)` call, making it *faster*.

### Stage 3 — Merchant non-custody (no Rust, ~1 week)

- Merchant's Umbra signer becomes their own wallet
  (`createSignerFromWalletAccount`). SIWS, wallet-adapter and `useSignout` already exist.
- Cash-out signed in the browser. **Step B deleted** (§3.3).
- Claim daemon keeps running via MVK + Poseidon delegation (§2.4).
- `buildSubjectUmbraClient(subject, subjectId, signer?)` — one added parameter; everything
  downstream in `umbra.ts` is already signer-agnostic.

Merchants first, because that is where money accumulates (agents hold small float) and the
wallet UX is already built.

### Stage 4 — Agent self-custody (no Rust, ~1 week)

Ship **both** modes in `@obscura-app/sdk`:

- `mode: "hosted"` — today's 5-line integration, calls `/api/x402/sign`.
- `mode: "self"` — holds its own key, proves and submits locally.

Self-custody costs the agent: SOL for gas, runtime-fetched proving artifacts (**no
`.zkey`/`.wasm` is bundled — 4.7 MB of real SDK code, artifacts fetched at runtime**
[VERIFIED]), and 10–25s of local work per payment.

> **[DECISION] Default to hosted; market non-custodial as the guarantee.**
> Full non-custody removes Obscura from the money path entirely. What remains sellable is
> the registry, claim service, dashboards and reconciliation. Shipping "non-custodial only"
> would be philosophically clean and commercially empty.

In self-custody `/api/x402/sign` stops being a signer and becomes a **directory + ledger**:
merchant registry lookup, spend policy (advisory), receipts.

### Stage 5 — On-chain spend caps (Rust/Anchor, optional, ~2-3 weeks)

The **only** piece that needs a program. Today `debitCap` works because if our server
refuses to sign, no payment happens. Once the agent holds the key, a server counter is
advisory — an on-chain PDA holding `{cap, spent, period_start}` that the transfer must pass
through is the only way "enforced" stays a true word.

> **Do not pitch this as the innovation.** Per `preferences/crypto-guarantee-is-the-free-part`,
> enforced spend limits fail the strip-the-crypto-out test — gateways bundle them free.
> This restores a feature that non-custody breaks. The receipt (§2.2) is the interesting part.

---

## 5. The devnet probe (gates Stage 2, and may simplify cash-out)

A short script that creates one receiver note and answers:

1. Is the AES ciphertext recoverable from the **queue transaction**, or only via the
   indexer? **[TO VERIFY]**
2. Can `treeIndex` / `insertionIndex` be recovered from the queue tx?
   `CreateUtxoFromEncryptedBalanceResult` returns only
   `{populateProofAccountSignature, queueSignature, callback?, rentClaim?}` — **it does not
   return them**. [VERIFIED] So the sender cannot directly tell the merchant where the note
   landed. **[TO VERIFY]** whether the tx exposes it.
3. Does `optionalData` survive the **proof-account auto-close** (rent reclaimed), i.e. is it
   readable from tx instruction data? **[TO VERIFY]**
4. Does the rc.9 **direct** `getETAIntoATAWithdrawerFunction` actually debit, or still
   finalize as an Arcium `ClaimFailure`? **[TO VERIFY]** — behaviour, invisible in the type
   diff. If fixed, cash-out collapses to a single step and
   `withdrawEtaIntoOwnAtaViaNote` (~85 lines + a 12×5s scan-retry loop) is deleted.

**All of 1–3 "yes"** ⇒ merchant self-verification is synchronous and zero-latency.
**Any "no"** ⇒ verification becomes asynchronous: the merchant serves optimistically and
reconciles. That is a materially different product and must be decided consciously.

Indexer lag is real — our own code retries 12× over 60s for self-notes
(`umbra.ts:455-463`).

---

## 6. Account migration — the money-at-risk step

**Not yet designed. This is the biggest unaddressed hazard in the plan.**

Existing merchants and agents hold balances under `HMAC(seed, id)` keys. Wallet-derived
identities are **different accounts**. Migrating means moving real funds:

- Old ETA (Obscura-signed) → new ETA (wallet-signed), per subject.
- The old master seed must be retained until every subject has migrated — it cannot be
  destroyed on cutover.
- A partially-migrated subject must never be able to spend from both.
- `agents.eta_address` / `merchants.eta_address` are unique-indexed; migration needs a
  second column or a status flag, not an in-place update.

Also in scope: `merchant-sdk@1.0.2` ships a baked attestation pubkey. Merchants running it
in production need `verify: "either"` on our side and a graceful upgrade path before
anything about attestation changes.

---

## 7. What does not change

- **Payment latency: 10–25s.** Dominated by Groth16 + Arcium MPC. Nothing in this plan
  touches it. Only Path A would, and Path A is linkable — it sells the thesis. Keep Path B.
- **The two-step cash-out**, until the probe says otherwise (§5.4).
- **The reconcile cron** — deposits, payouts, dead-lettering are unaffected.
- **The decision cores** — `settlement.ts`, `reconcile.ts`, `budget-ops.ts`,
  `withdrawal-fee.ts`, `airdrop.ts`, `env-consistency.ts` are signer-agnostic and survive
  untouched. This is the part of v1 that was built right.
- **DB-level invariants** — the partial unique indexes and guarded status flips stay.

---

## 8. Carried-over defects (independent of v2)

| Severity | Item |
|---|---|
| High | Cash-out step A burns **all** self-burnable notes, not just the one created (`umbra.ts:493`); step B sweeps the entire ATA, so `feeUsdg = gross − swept` can go **negative**. |
| High | Merchant SDK returns non-retryable 400 for "queue tx not found" — RPC lag ⇒ agent paid and refused, with no refund path. |
| High | Helius `appendWatchedAddress` does GET-whole-array → PUT-whole-array per signup. O(N) per signup, non-atomic, concurrent signups clobber. Silently degrades deposit detection at scale. |
| High | `clientIp` takes the rightmost XFF entry assuming **one** proxy hop; deployment is Cloudflare → Railway (**two**). If so, every per-IP rate limit collapses into one global bucket. |
| Medium | Cron routes open when `NODE_ENV !== "production"`. |
| Medium | No global cap on treasury SOL outflow (SIWS signup is free; 0.05 SOL per agent). |
| Medium | One bad row aborts a whole reconcile tick (no per-row try/catch in the main loop). |
| Medium | 30s+ synchronous Groth16 registration inside HTTP requests (agent + merchant creation). No job queue. |
| Medium | `merchant_apis` catalog is decorative — never read by the charging path. |
| Medium | In-process `eventBroker` pins realtime SSE to a single instance. |
| Blocker | `DEFAULT_MAINNET_ATTESTATION_PUBKEY = ""` in shipped merchant-sdk 1.0.2 (grant M1). |

---

## 9. Effort summary

| Stage | Rust? | Est. | Depends on |
|---|---|---|---|
| 0 — prerequisites | No | ~2 d | — |
| 1 — store injection | No | ~2 d | — |
| 2 — merchant self-verify | No | ~3 d | probe (§5) |
| 3 — merchant non-custody | No | ~1 w | stage 2 |
| 4 — agent self-custody | No | ~1 w | stage 3 |
| 5 — on-chain caps | **Yes** | ~2-3 w | optional, last |
| 6 — account migration | No | **unscoped** | stages 3-4 |

**The Rust is not on the critical path.** Stages 0–4 are all TypeScript.

---

## 10. Checklist

- [ ] 0.1 double-spend window fixed, under test
- [ ] 0.2 `/demo` fixed
- [ ] 0.3 route-level pglite harness
- [ ] 0.4 README truth-up + repo public
- [ ] 1 store injected; `claimed_notes` + `claim-ledger.ts` deleted
- [ ] 5 devnet probe run, all four questions answered
- [ ] 2 `verify` mode shipped in merchant-sdk
- [ ] 3 merchant wallet signer + step B deleted
- [ ] 4 agent SDK dual mode
- [ ] 6 account migration designed **before** any cutover
- [ ] mainnet attestation keyset generated (grant M1)

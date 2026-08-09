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

> ### ⚠ STAGE ORDER CORRECTED 2026-08-09 — read this before the stages below
>
> An engineering review (`/plan-eng-review` + an independent second reviewer) found
> that **Stage 2 cannot deliver its property before Stage 3**, and several claims in
> the original stage text were wrong. Verified against the shipped SDK types:
>
> 1. **The merchant has no key to self-verify with.** `GetUmbraClientArgs.signer` is
>    REQUIRED, and the master seed is documented as *"equivalent in sensitivity to a
>    root private key."* There is **no viewing-only client construction**. Today a
>    merchant's key is `HMAC(UMBRA_AGENT_SEED_SECRET, "umbra/v1/merchant-signing-key|"+id)`
>    — held by us. Shipping "merchant self-verification" today would mean putting a
>    **spend-capable secret into every merchant's Express process** while we keep our
>    copy. §2.4's MVK+Poseidon delegation covers *claiming*, not note decryption.
> 2. **`UtxoDataItem` carries no `optionalData` field**, so the indexer path can never
>    carry the request binding. Transaction parsing is mandatory, not optional.
> 3. **Self-verification is SLOWER, not faster.** The AES ciphertext is in the queue
>    tx's args, but the depositor X25519 key needed for ECDH is in a *different*
>    transaction (`populateProofAccountSignature`) — which `x402/sign` currently drops
>    from the envelope. That is 2-3 RPC round trips, not fewer.
>
> **New order: 0 → 1 → 3 → 2.** Once the merchant self-custodies, Stage 2 costs almost
> nothing. Account migration (§6) is entangled with Stage 3 and must be designed with it.

### Stage 2 — Merchant self-verification (no Rust, ~3 days) — BLOCKED ON STAGE 3

Add a verification mode to the merchant SDK; keep attestation for hosted mode.

```ts
obscura({ merchantEtaAddress, verify: "attestation" | "self" })
```

- `"attestation"` — today's behaviour. Unchanged, still correct for hosted agents.
- `"self"` — decrypt the note with the merchant's **own** key (requires Stage 3);
  assert amount, destination, mint and the `optionalData` binding.
- **`"either"` was rejected.** Accept-if-either sets security at the weaker path, so a
  stolen attestation key still forges payments everywhere and the stage buys nothing.
  It was proposed to bridge a transition that does not exist: the binding is written at
  note creation in our backend, so **hosted agents' notes carry it too**.

**Design decisions taken in review:**

- **The merchant issues the binding nonce**, not the agent. If the agent picks it, the
  merchant verifies a value the agent chose against a hash the agent built — it always
  matches. Carry it in the x402 standard's `extra` field, not a private format.
- **Prefer a STATELESS nonce**: `HMAC(merchantSecret, resource‖amount‖timeBucket)`.
  A stored nonce makes 402 issuance an unauthenticated write (anyone can loop-GET a paid
  route and force unbounded allocation) and adds a second shared store on top of
  `ReplayStore` — fatal for serverless merchants where the 402 and the retry land on
  different instances.
- **Bind mint and recipient into the preimage.** The 68-byte note plaintext has **no
  mint**, and `ChargeConfig.asset` lets a merchant override the mint per route — so
  without this, a payment in a different allowlisted mint with the same integer amount
  passes every check.
- **Reserve a version byte**: `[1B scheme][31B hash]`. `OptionalData32` is exactly 32
  bytes with no length prefix, and the value is baked into on-chain notes forever.
  Retrofitting a version is a flag day across all history.

**UNRESOLVED — strict `"self"` + nonce is a double-charge path.** The agent SDK issues
exactly ONE retry of the resource request (`packages/sdk/src/index.ts`). A 503
"not visible yet" returns to the caller **already debited**; a fresh `.fetch()` gets a new
402 with a new nonce, so the paid note's binding no longer matches and the only way to get
the resource is to pay again. Fixing this needs a nonce **redemption state machine**
(not a set) plus an agent-SDK release. Do not ship strict-503 without it.

### Stage 3 — Merchant non-custody (no Rust, ~1 week) — DO THIS FIRST

- Merchant's Umbra signer becomes their own wallet
  (`createSignerFromWalletAccount`). SIWS, wallet-adapter and `useSignout` already exist.
- Cash-out signed in the browser. **Step B deleted** (§3.3).
- Claim daemon keeps running via MVK + Poseidon delegation (§2.4).
- `buildSubjectUmbraClient(subject, subjectId, signer?)` — one added parameter; everything
  downstream in `umbra.ts` is already signer-agnostic.

Merchants first, because that is where money accumulates (agents hold small float) and the
wallet UX is already built. **This is also the prerequisite for Stage 2** — see the stage
order note above.

**What it actually costs (verified, and more than the original text implied).** Cash-out
becomes real cryptography in the browser: the merchant must create a self-note, scan for
it, and burn it — all signed by their wallet. That needs, in the browser:

- `@umbra-privacy/web-zk-prover` (published, v2.0.1, 112 KB unpacked; proving artifacts
  fetched at runtime, not bundled)
- `createBrowserStorageBackend()` (IndexedDB) so the scan has a persistent cursor instead
  of re-walking the tree on every visit
- the Umbra SDK itself, code-split so it only loads on the cash-out page

Both pieces exist, so this is viable — but it is not the "one added parameter" the
original text suggested.

**Failure mode is strictly SAFER than today, and that is the point.** If the merchant
closes the tab mid-flow, the funds are either still in their ETA or already in their own
ATA — both accounts *they* control. Today the equivalent stall leaves money under a key
**we** derive. Cash-out must therefore be resumable: on next visit, detect a non-empty own-ATA
and offer to finish.

**Blocked on:** account migration (§6). Existing merchant balances sit under
`HMAC(seed, merchantId)` keys; a wallet-derived identity is a **different Umbra account**,
so migrating means physically moving funds while retaining the old seed until every
merchant has moved. Design this WITH Stage 3, not after it.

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

**Mostly answered from source 2026-08-09 — the probe is much smaller than stated.**

1. ~~Is the AES ciphertext recoverable from the queue transaction?~~ **ANSWERED: yes.**
   `interfaces-BU20MsEx.d.ts:1584-1590` — the five callback-only fields
   (`aesEncryptedData`, `optionalData`, …) *"moved to `queue.args` … they never
   participated in proof verification."* They are literal instruction arguments, and
   `@umbra-privacy/umbra-codama` ships a parser for the instruction.
2. Can `treeIndex` / `insertionIndex` be recovered? The result object returns only
   `{populateProofAccountSignature, queueSignature, callback?, rentClaim?}` [VERIFIED],
   but this no longer matters — verification parses the transaction, not the tree.
3. ~~Does `optionalData` survive the proof-account auto-close?~~ **ANSWERED: irrelevant.**
   Nothing reads that account; the value is in the instruction args, which are permanent.
4. Does the rc.9 **direct** `getETAIntoATAWithdrawerFunction` actually debit, or still
   finalize as an Arcium `ClaimFailure`? **[STILL TO VERIFY]** — behaviour, invisible in
   the type diff. If fixed, cash-out collapses to a single step and
   `withdrawEtaIntoOwnAtaViaNote` (~85 lines + a 12×5s scan-retry loop) is deleted.

**Corrections this forces:**

- **The indexer path can NEVER carry the binding.** `UtxoDataItem` has no `optionalData`
  field at all [VERIFIED: `absoluteIndex, treeIndex, insertionIndex, finalCommitment,
  aesEncryptedData, timestamp, slot, eventType`]. Transaction parsing is mandatory.
- **Self-verification is slower, not faster.** The ciphertext is in the queue tx, but the
  depositor X25519 key needed for ECDH is in the *populate-buffer* transaction. The
  envelope currently drops `populateProofAccountSignature`, so it must be added — and
  verification becomes 2-3 RPC calls, not one. The earlier "zero added latency … *faster*"
  claim was wrong.
- **Parsing couples us to a program version.** The instruction parser is
  `…V18Instruction`. A program upgrade to v19 breaks every merchant-sdk already installed,
  with no push path. Attestation has zero program-version coupling. Accept this knowingly.

Indexer lag is real — our own code retries 12× over 60s for self-notes
(`umbra.ts:539`).

## 5b. The strategic alternative, recorded rather than dismissed

The review's sharpest challenge: **the demo merchant charges 0.5–1.5 cents**
(`apps/demo-merchant-news/src/index.ts`). Fraud in a pay-per-call rail is bounded by a
single request. Stage 2 proposes cross-transaction parsing, a nonce protocol, a large new
dependency and a program-version coupling — to prevent a one-cent lie.

The cheaper construction: **serve optimistically, reconcile asynchronously** against the
balance the claim daemon already credits, and cut off agents that fail reconciliation. It
needs no nonce, no `optionalData`, no transaction parsing and no merchant key. A
transparency log of signed attestations would make any operator lie publicly detectable
after the fact.

At cent scale, **detection may be the right bar and prevention the wrong one.** The
earlier text dismissed this as "a materially different product"; that dismissal was not
argued, and it should be, before Stage 2 is built.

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

Order corrected 2026-08-09 — 3 now precedes 2.

| Stage | Rust? | Est. | Depends on | State |
|---|---|---|---|---|
| 0 — prerequisites | No | ~2 d | — | ✅ done |
| 1 — store injection | No | ~2 d | — | ✅ done |
| **3 — merchant non-custody** | No | ~1 w | **6 (migration design)** | next |
| **6 — account migration** | No | **unscoped** | designed WITH 3 | **money at risk** |
| 2 — merchant self-verify | No | ~3 d | **3** | blocked |
| 4 — agent self-custody | No | ~1 w | 3 | optional |
| 5 — on-chain caps | **Yes** | ~2-3 w | **4** | optional |

**The Rust is not on the critical path.** Stages 0–4 are all TypeScript, and Stage 5 is
only needed once agents hold their own keys (Stage 4) — skip 4 and 5 is unnecessary.

**Stage 4 buys trust and availability, not performance.** Measured: it removes one HTTP
round trip to Obscura and hands the agent ~4 RPC calls Obscura was making for it, while
moving Groth16 from a warm shared prover to a usually-cold local one. Per-payment latency
is neutral-to-worse. The genuine wins are that Obscura can no longer see or spend, that
Obscura being down no longer stops payments, and that the `PER_AGENT_INFLIGHT_LIMIT = 3`
concurrency cap disappears. If those are not what you are buying, do not build it.

**SDK weight, measured.** `@obscura-app/sdk` is 5.8 KB with zero runtime deps;
`@obscura-app/merchant-sdk` is 11.9 KB with one. Only Stage 2 makes the merchant SDK
heavier, and only Stage 4 makes the agent SDK heavier — they do not compound onto one
package. Ship self-custody as a **separate package or optional peer dependency** so hosted
users download nothing extra.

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

---

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|--------|---------|-----|------|--------|----------|
| CEO Review | `/plan-ceo-review` | Scope & strategy | 0 | — | — |
| Codex Review | `/codex review` | Independent 2nd opinion | 0 | not installed | fell back to Claude subagent |
| Eng Review | `/plan-eng-review` | Architecture & tests (required) | 1 | issues_open | 5 issues, 1 critical gap, scope reduced |
| Design Review | `/plan-design-review` | UI/UX gaps | 0 | — | — |
| DX Review | `/plan-devex-review` | Developer experience gaps | 0 | — | — |

**Scope:** reduced. Stages 2-4 tripped the complexity gate (~23 files, 3 packages, 2 new
modules). Cut to Stage 2 + a shared protocol package — then the review invalidated even
that ordering (see below).

**Architecture findings (2 raised, both decided):**
1. The request binding was decorative — no nonce issuer specified. → merchant issues it,
   carried in the x402 `extra` field. Also closes stolen-envelope replay.
2. `verify: "either"` would leave the attestation forgeable everywhere. → strict modes
   only; inconclusive returns 503 retryable.

**OUTSIDE VOICE (Claude subagent — Codex not installed):** 22 findings. Three were
verified independently against the shipped SDK types and are load-bearing:

- **P0 — Stage 2 cannot ship before Stage 3.** `GetUmbraClientArgs.signer` is required and
  there is no viewing-only construction; the merchant has no key of its own to decrypt
  with. Self-verification today would mean shipping a spend-capable secret to every
  merchant. **Stage order corrected to 0 → 1 → 3 → 2.**
- **P1 — the indexer can never carry the binding.** `UtxoDataItem` has no `optionalData`
  field. Transaction parsing is mandatory, and self-verification is 2-3 RPC calls —
  SLOWER than attestation, not faster as the plan claimed.
- **P1 — the probe was over-stated.** Three of its four questions are answered by the
  shipped `.d.ts`; only the rc.9 direct-withdraw behaviour still needs devnet.

**CRITICAL GAP (1):** strict `"self"` + merchant nonce is a **double-charge path**. The
agent SDK issues one retry; a 503 returns to the caller already debited, and a fresh fetch
gets a new nonce the paid note cannot match. Needs a nonce redemption state machine plus
an agent-SDK release. Recorded in the Stage 2 section; **do not ship strict-503 without it.**

**CROSS-MODEL TENSION:** the review recommended building Stage 2 next; the outside voice
argues Stage 2 is the wrong next thing entirely — at 0.5-1.5 cents per call, optimistic
serve plus asynchronous reconciliation (plus a transparency log) achieves "don't trust the
operator" with no nonce, no transaction parsing and no merchant key. Recorded in §5b,
undecided.

**VERDICT:** ENG REVIEW COMPLETE — plan corrected, NOT cleared to implement as written.
Stage 3 + account migration is the next buildable unit.

**UNRESOLVED DECISIONS:**
- Whether to build Stage 2 at all, or adopt optimistic-serve + async reconciliation (§5b).
- The double-charge path in strict `"self"` + nonce — design not chosen.
- Merchant SDK weight: light path (noble primitives + conformance test) vs heavy path
  (`@umbra-privacy/sdk`, ~23 MB installed). Moot until Stage 3 lands.

# Umbra in Obscura — end-to-end reference

Everything you need to know to maintain Obscura's Umbra integration: what we use, where we call it from, what it costs, how it can fail, and how to upgrade it. Companion to the high-level pitch in `README.md`; this is the maintainer-grade doc.

---

## 1. What Umbra is (in one paragraph)

[Umbra Privacy](https://umbraprivacy.com) is a Solana-native confidential-payments protocol with three building blocks:

- **Encrypted Token Accounts (ETAs)** — per-user accounts holding a balance that's homomorphically encrypted. The owner can decrypt locally with their X25519 key; nobody else can.
- **Arcium MPC** — validates encrypted state transitions (deposits, transfers, claims) without seeing plaintext. Each transition emits a callback transaction confirming validity.
- **A receiver-claimable UTXO mixer** — leaves are commitments addressed to recipients; recipients scan the tree, decrypt commitments addressed to them, and claim them into their encrypted balance via Groth16 ZK proof + a relayer that pays gas.

Combined, these give you: pay encrypted amounts to encrypted addresses, with no public link between sender and receiver — all on Solana, all auditable in the sense that the *commitments* are on chain even though the *plaintext* isn't.

---

## 2. What Obscura uses from Umbra

Every Umbra SDK function we call, with its single call site. All Umbra integration is funneled through `apps/web/lib/umbra.ts` — there are no other call sites to `@umbra-privacy/sdk` (or its subpaths) in the codebase. As of the v5 migration the SDK is split into subpath entry points: `@umbra-privacy/sdk` (core), `/deposit`, `/burn`, `/query`, `/registration`, `/types`, and `/zk-prover` (the standalone `@umbra-privacy/web-zk-prover` package no longer exists).

| # | SDK function | Import from | Obscura wrapper | Where called from |
|---|---|---|---|---|
| 1 | `getUmbraClient` | `@umbra-privacy/sdk` | `buildSubjectUmbraClient` | every Umbra op |
| 2 | `createSignerFromPrivateKeyBytes` | `@umbra-privacy/sdk` | inside `buildSubjectUmbraClient` | every Umbra op |
| 3 | `getUserRegistrationFunction` | `@umbra-privacy/sdk/registration` | `registerSubjectOnUmbra` | agent + merchant provisioning |
| 4 | `getATAIntoETADirectDepositorFunction` | `@umbra-privacy/sdk/deposit` | `depositTreasuryToEncryptedAccount` (subject self-deposit) | Dodo top-up webhook (`webhooks/dodo/route.ts`) + devnet scripts |
| 5 | `getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction` | `@umbra-privacy/sdk/deposit` | `createReceiverClaimableUtxo` | x402 sign route (`x402/sign/route.ts`) |
| 6 | `getBurnableStealthPoolNoteScannerFunction` | `@umbra-privacy/sdk/burn` | `scanReceiverClaimableUtxos` and inline at `cron/claim-daemon/route.ts` | merchant claim daemon (cron) |
| 7 | `getReceiverBurnableStealthPoolNoteIntoETABurnerFunction` | `@umbra-privacy/sdk/burn` | `claimReceiverClaimableUtxos` and inline at `cron/claim-daemon/route.ts` | merchant claim daemon (cron) |
| 8 | `getUmbraRelayer` | `@umbra-privacy/sdk` | inside `claimReceiverClaimableUtxos` and the cron route | merchant claim daemon |
| 9 | `getEncryptedBalanceQuerierFunction` | `@umbra-privacy/sdk/query` | `getEncryptedBalance` | x402 sign pre-flight + dashboard balance |
| 10 | `getEncryptedBalanceToPublicBalanceDirectWithdrawerFunction` | `@umbra-privacy/sdk/withdraw` | (no wrapper currently in `lib/umbra.ts`) | (no caller in v1 — slated for merchant cash-out UI; see §5.8) |

ZK provers (all from `@umbra-privacy/sdk/zk-prover` since v5 — the old `@umbra-privacy/web-zk-prover` package is gone):

| # | Prover | Used by |
|---|---|---|
| A | `getUserRegistrationProver` | registration step (`anonymous: true`) |
| B | `getETAIntoStealthPoolNoteCreatorProver` | sender-side mixer create |
| C | `getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver` | receiver-side mixer claim |

---

## 3. Identity model and key derivation

Every agent, merchant, and the treasury has its own Umbra keypair. We do **not** store keypairs in the database — they're derived deterministically from a single env-stored master secret.

### The derivation

```
master_seed = env.UMBRA_AGENT_SEED_SECRET   (32+ bytes, env-only)

seed(subject, id) = HMAC-SHA256(
   key   = master_seed,
   data  = "umbra/v1/" + subject + "-signing-key|" + id
)

keypair(subject, id) = Ed25519.fromSeed(seed(subject, id))
ETA address(subject, id) = keypair.publicKey.toBase58()
```

`subject` is `"agent"` or `"merchant"`. `id` is the corresponding row's UUID.

### Properties

| Property | How |
|---|---|
| **Non-invertible** | An attacker with the DB cannot reconstruct keypairs without `UMBRA_AGENT_SEED_SECRET` — HMAC's keyed structure protects against rainbow attacks. |
| **Domain-separated** | An `agents.id` and a `merchants.id` (both UUIDs) cannot collide on a single keypair, even under deliberate ID-engineering. The `umbra/v1/agent-signing-key\|` prefix guarantees disjoint inputs. |
| **Versioned** | The `v1` prefix is a future-proof rotation point. Bumping to `v2` rotates *every* key (would require a migration job; not built). |
| **Deterministic** | Re-deriving the same `(subject, id)` produces the same keypair forever. Lets us treat `eta_address` columns as a cache, not source of truth. |
| **No DB key column** | Compromise of just the database is insufficient to spend funds. Both DB AND `UMBRA_AGENT_SEED_SECRET` must leak. |

### Critical operational rule

**`UMBRA_AGENT_SEED_SECRET` is the single most important value in production.** Lose it and every encrypted balance becomes unrecoverable. Treat it like the root signing key of a custodian:

- Stored only in deployment env (Railway, .env files locally), never in DB, never in logs.
- Rotated only via the `v1` → `v2` migration path (and would require a coordinated drain + re-deposit per subject).
- Backed up offline before any large-fund deployment.

---

## 4. Subject lifecycle

The full life of an agent's or merchant's Umbra identity, in order:

```
   ┌──────────────────────────────────────────────────────────────────┐
   │                                                                  │
   │  1. DERIVE      etaAddress = keypair(subject, id).publicKey      │
   │                 (pure HMAC, no I/O — safe inside DB batches)     │
   │                                                                  │
   │  2. FUND        treasury → etaAddress, ~0.05 SOL                 │
   │                 (lets the subject pay its own register fees)     │
   │                                                                  │
   │  3. REGISTER    register({confidential: true, anonymous: true})  │
   │                 ─ creates X25519 key for direct deposits         │
   │                 ─ creates user commitment for mixer ops          │
   │                 ~3 transactions, ~10–60s                         │
   │                                                                  │
   │  4. OPERATE     deposit / spend / receive / withdraw             │
   │                 (any combination, any number of times)           │
   │                                                                  │
   │  5. (idle)      account stays on-chain forever; rent-free        │
   │                                                                  │
   └──────────────────────────────────────────────────────────────────┘
```

Steps 1–3 happen in `createAgentWallet` (in `apps/web/app/api/agents/route.ts`) and `createMerchantWallet` (in `apps/web/lib/merchants.ts:75`). They are run in sequence inside the provisioning flow and are idempotent (re-running on an already-registered subject is a no-op for completed steps).

---

## 5. Per-primitive deep dive

### 5.1 `getUmbraClient` — the SDK entry point

The Umbra SDK is constructed per-subject. Each call to a higher-level helper (`getUserRegistrationFunction`, `getPublicBalance...`, etc.) takes a client.

```ts
// apps/web/lib/umbra.ts — buildSubjectUmbraClient
export async function buildSubjectUmbraClient(subject, subjectId) {
  const signer = await createSignerFromPrivateKeyBytes(
    deriveKeypair(subject, subjectId).secretKey,
  );
  return getUmbraClient({
    signer,
    network: env.UMBRA_NETWORK,                  // "devnet" | "mainnet" | "localnet"
    rpcUrl: env.HELIUS_RPC_URL,                  // https
    rpcSubscriptionsUrl: resolveRpcSubscriptionsUrl(),  // wss
    indexerApiEndpoint: env.UMBRA_INDEXER_URL,
  });
}
```

**Caching:** subject clients are NOT cached (we have many subjects, each is cheap to rebuild). As of the v5 migration there is no longer a treasury Umbra client at all — the `getTreasuryUmbraClient`/`buildTreasuryUmbraClient` helpers were removed because the treasury is no longer an Umbra depositor (see §5.3). The treasury is now used only for plain SPL token transfers.

**`rpcSubscriptionsUrl` derivation:** the SDK's transaction-confirmation path uses WebSocket subscriptions, which need a `wss://` endpoint. Most Solana providers (Helius, QuickNode, Triton) mirror their HTTP endpoint at `wss://` on the same path. We derive by default but allow `UMBRA_RPC_SUBSCRIPTIONS_URL` to override.

**`UMBRA_NETWORK`:** validated as `"devnet" | "mainnet" | "localnet"` in `apps/web/lib/env.ts`. Don't pass freeform strings — the SDK uses this internally to pick on-chain program IDs. (The merchant-sdk's *config-level* `network` field is separately tagged `"solana-devnet" | "solana"` because that's what the x402 envelope namespace expects; the two must not be confused.)

### 5.2 `getUserRegistrationFunction` — registration

```ts
// apps/web/lib/umbra.ts — registerSubjectOnUmbra
// import { getUserRegistrationFunction } from "@umbra-privacy/sdk/registration";
// import { getUserRegistrationProver } from "@umbra-privacy/sdk/zk-prover";
export async function registerSubjectOnUmbra(subject, subjectId) {
  const client = await buildSubjectUmbraClient(subject, subjectId);
  const register = getUserRegistrationFunction(
    { client },
    { zkProver: getUserRegistrationProver() },
  );
  const signatures = await register({ confidential: true, anonymous: true });
  return signatures.map(String);
}
```

**Two modes, both required for Obscura's flows:**

- **`confidential: true`** sets the X25519 key for direct deposits and balance decryption. Without this, the subject cannot self-deposit via `getATAIntoETADirectDepositorFunction`.
- **`anonymous: true`** registers the user commitment. Required on **both** the sender AND the receiver before any ETA → ETA mixer transfer. Without it, `createReceiverClaimableUtxo` throws Umbra error `18003` (`ENCRYPTED_USER_ACCOUNT_IS_ACTIVE_FOR_ANONYMOUS_USAGE_BIT_MUST_BE_SET`).

**Why we set both eagerly:** any merchant might receive an x402 mixer transfer; any agent might pay one. Registering with the union of capabilities at provisioning is cheaper than retrofitting later.

**Idempotency:** the SDK reads on-chain status bits per step. Calling `register` on a subject that's already `confidential` and `anonymous` runs zero transactions and returns an empty signatures array. Calling it on a subject that's `confidential` but not `anonymous` runs only the anonymous step. This means a one-shot bootstrap script for retrofitting old subjects is safe.

**Latency:** ~10–60s. Cold-cache Groth16 prove dominates. The prover is CPU-bound; on a low-spec server it can hit 30s+ on the first call, dropping to ~5–10s once the proving key is in memory.

### 5.3 `getATAIntoETADirectDepositorFunction` — direct deposits (transfer + self-deposit)

**Architecture changed in v5.** The treasury can no longer act as the Umbra depositor: the treasury's encrypted account was registered under SDK v4, and v5's `assertUserAccountKeyConsistency` rejects any v4-registered subject with a `KeyConsistencyError`. So `depositTreasuryToEncryptedAccount` now runs two ordinary moves instead of one treasury deposit:

1. **Plain SPL token transfer** of the stablecoin from the treasury's ATA to the **subject's** ATA. This is an ordinary token move (via `@solana/spl-token`) with no Umbra key check.
2. **Subject self-deposits** ATA → its own ETA via `getATAIntoETADirectDepositorFunction`, using the subject's *own* Umbra client. The subject is registered under v5, so its key-consistency check passes.

The wrapper signature changed accordingly — from `{ etaAddress, amountMicros }` to `{ subject, subjectId, amountMicros }`.

```ts
// apps/web/lib/umbra.ts — depositTreasuryToEncryptedAccount
// import { getATAIntoETADirectDepositorFunction } from "@umbra-privacy/sdk/deposit";

// 1. Plain SPL transfer: treasury ATA → subject ATA (no Umbra key check).
await transferStablecoinToSubjectAta(input.subject, input.subjectId, input.amountMicros);

// 2. Subject self-deposits its own ATA → its own ETA.
const client = await buildSubjectUmbraClient(input.subject, input.subjectId);
const deposit = getATAIntoETADirectDepositorFunction({ client });
const result = await deposit(
  address(getStablecoinMint().toBase58()),           // mint (USDC or WSOL)
  input.amountMicros as U64,                         // amount in mint's atomic units
);
```

**What's hidden vs visible:**
- **Visible on chain:** the SPL transfer (treasury → subject ATA) and the self-deposit (subject ATA → subject ETA), mint, gross amount.
- **Hidden:** the resulting encrypted balance value (the recipient's running total stays encrypted).

**Why we tolerate the visible deposit:** the funds came from fiat-to-crypto rails (Dodo) anyway, which cannot be made private. The privacy budget is spent on the *spending pattern* (mixer transfers), not the deposit step.

**The `DepositResult`:** carries `queueSignature`, `callbackSignature` (when finalized), and `callbackStatus`. `"finalized"` is the only success state; any other state means the deposit may still complete async — verify on-chain before retrying.

> **v4 → v5 key incompatibility.** Any Umbra subject registered under v4 — old agents, the treasury's own encrypted account, old merchants — cannot be operated on by v5 (`assertUserAccountKeyConsistency` throws `KeyConsistencyError`), and existing v4 encrypted balances are not readable by v5. Such subjects must be re-provisioned under v5. Two devnet helpers support this: `apps/web/scripts/deposit-to-agent.ts` (treasury SPL-transfer → agent self-deposit) and `apps/web/scripts/provision-merchant.ts` (register a fresh v5 merchant + insert its DB row).

### 5.4 Mixer create — `getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction`

The hot path. Runs every time an agent pays a merchant via x402.

```ts
// apps/web/lib/umbra.ts — createReceiverClaimableUtxo
// import { getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction } from "@umbra-privacy/sdk/deposit";
// import { getETAIntoStealthPoolNoteCreatorProver } from "@umbra-privacy/sdk/zk-prover";
const zkProver = getETAIntoStealthPoolNoteCreatorProver();
const createUtxo = getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction(
  { client: senderClient },
  { zkProver },
);
const result = await createUtxo({
  amount: input.amountMicros as U64,
  destinationAddress: address(input.recipientEtaAddress),  // merchant ETA
  mint: address(getStablecoinMint().toBase58()),
});
// result: { createProofAccountSignature, queueSignature, callbackSignature?, callbackStatus? }
```

**What it does, mechanically:**
1. Decrypts the sender's encrypted balance locally with the sender's X25519 key.
2. Generates a Groth16 proof: sender has ≥ amount, the new commitment is well-formed, the nullifier is fresh.
3. Submits a "create-proof-account" transaction (stages the proof on chain).
4. Submits the queue transaction: encrypted balance debit + UTXO insertion into the mixer tree.
5. Awaits the Arcium MPC callback: the MPC verifies the encrypted state transition, emits a callback transaction, sets `callbackStatus = "finalized"` on success.

**What's hidden vs visible:**
- **Visible on chain:** sender ETA, queue tx, callback tx — but the *recipient's ETA address is NOT visible* (the destination is encoded in the encrypted UTXO commitment leaf).
- **Hidden:** amount, recipient.

**Why this is Path B:** Umbra exposes two ETA → ETA paths. Path A (direct codama-level instruction) is a 24-account transaction with no high-level helper; transfers at protocol level but leaves a public sender→recipient link in the queue tx accounts list. Path B (mixer) routes through the receiver-claimable UTXO tree, breaking the sender→recipient link via the commitment tree. We pick B for strictly stronger privacy.

**Latency:** ~10–25s on devnet warm. Breakdown: ~5s prove (warm) + 2–3 transaction round-trips + Arcium MPC callback. Cold prove can hit 30s+ on the first call after process restart.

**Critical post-call rule** (in `apps/web/app/api/x402/sign/route.ts`):

```ts
if (!finalized) {
  // The queue tx already landed. The encrypted balance debit IS already
  // in flight on chain. We CANNOT revert the cap counter without
  // diverging from on-chain truth. Leave cap incremented, mark tx
  // pending, refuse to issue payment header. Reconciler resolves later.
  return apiError("signing_failed", "...");
}
```

This is the load-bearing safety property: *if Arcium hasn't confirmed, we treat the agent's spend as committed for cap-purposes*. Otherwise an agent could exploit "callback didn't finalize" as a free-spend bug.

### 5.5 Mixer scan — `getBurnableStealthPoolNoteScannerFunction`

```ts
// inline at apps/web/app/api/cron/claim-daemon/route.ts and in umbra.ts
// import { getBurnableStealthPoolNoteScannerFunction } from "@umbra-privacy/sdk/burn";
const scan = getBurnableStealthPoolNoteScannerFunction({ client: merchantClient });
const result = await scan();   // zero-arg in v5
// result: {
//   etaToStealthPoolReceiverBurnable, ataToStealthPoolReceiverBurnable,
//   etaToStealthPoolSelfBurnable,     ataToStealthPoolSelfBurnable,
//   networkBalance…, scannedTrees,
// }
```

The scanner walks the on-chain mixer commitment tree. For each leaf, it attempts to decrypt with the subject's key. Successfully-decrypting leaves are ones addressed to this subject. **In v5 `scan()` is zero-arg** — it scans the full tree and returns notes split by category.

**No cursor in v5:** the v4 `(treeIndex, startInsertionIndex)` cursor and the `U32` branded-bigint arguments are gone — `scan()` takes no arguments and walks the whole tree each call. (The old `Cannot mix BigInt and other types` gotcha that came from passing a JS `number` to those branded args no longer applies.) The serverless cron route therefore re-scans the full tree every run; the relayer's spent-nullifier check keeps that correct — see deferred hardening item 7 below.

**Filtered categories:** `etaToStealthPoolReceiverBurnable` is the only slice we use — notes addressed to this subject via the receiver-burnable path. The self-burnable categories (`etaToStealthPoolSelfBurnable`, `ataToStealthPoolSelfBurnable`) and the ATA-receiver variant are ignored.

### 5.6 Mixer claim — `getReceiverBurnableStealthPoolNoteIntoETABurnerFunction`

```ts
// apps/web/lib/umbra.ts — claimReceiverClaimableUtxos
// import { getUmbraRelayer } from "@umbra-privacy/sdk";
// import { getReceiverBurnableStealthPoolNoteIntoETABurnerFunction } from "@umbra-privacy/sdk/burn";
// import { getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver } from "@umbra-privacy/sdk/zk-prover";
const relayer = getUmbraRelayer({ apiEndpoint: env.UMBRA_RELAYER_URL });
const zkProver = getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver();
const claim = getReceiverBurnableStealthPoolNoteIntoETABurnerFunction(
  { client: merchantClient },
  {
    fetchBatchMerkleProof: client.fetchBatchMerkleProof,  // from indexer
    zkProver,
    relayer: {
      // v5 renamed the relayer adapter keys; map them onto the existing relayer methods.
      submitBurn: relayer.submitClaim,
      pollBurnStatus: relayer.pollClaimStatus,
      getRelayerAddress: relayer.getRelayerAddress,
    },
  },
);
const result = await claim(scanResult.etaToStealthPoolReceiverBurnable);
// result: { batches: Map<batchId, { status: "completed"|"failed", ... }> }
```

**What it does:**
1. Fetches Merkle proofs from the indexer for each UTXO leaf (one round-trip per batch).
2. Generates a Groth16 claim proof: I own this leaf, the leaf is in the on-chain tree, the nullifier is fresh.
3. Submits the claim batch to the relayer.
4. The **relayer pays gas, signs, and broadcasts** the on-chain claim transaction. The merchant's wallet never appears as fee payer.
5. Waits for relayer status to flip to `completed` (or `failed`).

**Why the relayer matters for privacy:** without it, the merchant's actual wallet would have to pay gas on the claim, putting it on chain at every claim event. The relayer abstraction means the merchant's wallet stays untouched; only the encrypted balance accumulates.

**Indexer trust:** the indexer is **untrusted**. It can lie about which leaves exist, but the SDK verifies Merkle proofs against on-chain state before submitting the claim. A malicious indexer can't make us claim a leaf that doesn't exist.

**Per-claim fee model (devnet measured 2026-04-26):**
- 1,000,000-micro transfer → recipient credited 995,733 micros.
- Protocol fee ≈ 4,267 micros ≈ **0.43%** of the gross.
- Formula (from SDK): `baseFee + floor((amount - baseFee) * bps / 10_000)`.
- Mainnet figures will differ; re-measure before quoting.

**Spent-nullifier behavior:** the relayer batches claims. **The whole batch fails if any single nullifier in it is already spent.** If the scanner returns 5 leaves but 1 is already claimed (e.g. another reconciler finished it), submitting all 5 as a batch reverts all 5, wasting prove cycles for the other 4. Mitigation (deferred to mainnet): maintain a Redis-backed `claimedLeafIds` set keyed by `merchant:<id>` and filter scan results before submitting. Today the serverless `/api/cron/claim-daemon` doesn't persist this and relies on relayer-side rejection — fine at hackathon volumes.

**Latency:** ~30s per claim in steady state. Groth16 prove (~25s) + indexer round-trip + relayer sign + on-chain confirm.

### 5.7 Encrypted balance read — `getEncryptedBalanceQuerierFunction`

```ts
// apps/web/lib/umbra.ts — getEncryptedBalance
// import { getEncryptedBalanceQuerierFunction } from "@umbra-privacy/sdk/query";
const query = getEncryptedBalanceQuerierFunction({ client });
const result = await query([address(getStablecoinMint().toBase58())]);
const entry = result.get(mintAddr);
if (entry?.state === "shared") return BigInt(entry.balance);
return null;
```

**Local decrypt, no MPC.** Subjects in `state === "shared"` mode have an X25519 key pair the SDK can use to locally decrypt the balance without an Arcium round-trip. Fast (<100ms), no on-chain interaction.

**Other states:**
- `mxe` — balance is in MPC-managed state, would need an MPC round-trip. Not used in our flow (we register everyone as confidential = shared).
- `uninitialized` — per-mint balance account exists but never funded.
- `non_existent` — per-mint balance account doesn't exist on chain yet (subject registered but never received any deposit for this mint).

For dashboard purposes we collapse all three into "treat as zero" — the subject has no usable funds.

### 5.8 Withdrawals — `getEncryptedBalanceToPublicBalanceDirectWithdrawerFunction`

The Umbra SDK exposes a direct (non-mixer) withdrawer — call shape, for reference:

```ts
const withdraw = getEncryptedBalanceToPublicBalanceDirectWithdrawerFunction({
  client: subjectClient,
});
const result = await withdraw(
  address(destinationAddress),    // public ATA receiving the funds
  address(getStablecoinMint().toBase58()),
  amountMicros as U64,
);
```

Like deposits, the withdraw event is on chain; only the prior encrypted balance state stays hidden. The privacy thesis: the per-call payment graph is protected through the mixer, and the withdraw is a single, expected privacy-leak point at the end (end-of-day cash-out).

**Status: not wired in `lib/umbra.ts` today.** A `withdrawFromEncryptedAccount(...)` wrapper used to live there but was removed in a dead-code cleanup pass — there were zero callers, since the merchant cash-out UI is still on the roadmap. When that UI ships, the wrapper will return as a ~15-line helper mirroring the deposit shape. Operator emergency drains require a one-off script invocation against the SDK directly until then.

---

## 6. Cost and latency model

### 6.1 Per-operation latency on Solana devnet (warm cache)

| Operation | Wall-clock | Where it dominates |
|---|---|---|
| `register({confidential, anonymous})` | 10–60s | Groth16 prove (~30s cold) + 3 txs |
| `depositTreasury...` | 10–20s | Queue tx + Arcium callback |
| `createReceiverClaimableUtxo` | 10–25s | Prove (~5s warm) + 2 txs + callback |
| `scanReceiverClaimableUtxos` | 1–3s | One indexer round-trip + decrypt |
| `claimReceiverClaimableUtxos` | 30–60s | Prove (~25s) + indexer + relayer + tx |
| `getEncryptedBalance` | <100ms | Local decrypt, no MPC |
| `withdrawFromEncrypted...` | 10–20s | Same shape as deposit, reversed |

### 6.2 Mainnet expectations

Mainnet RPC quality and Arcium throughput will improve numbers, but the prove-time floor is CPU-bound and roughly the same. Budget for: same prove costs, halved tx-confirmation cost.

### 6.3 Per-transfer fee (mixer claim)

Devnet measured 2026-04-26: ~0.43% of gross transfer amount, deducted at claim time. The merchant receives `gross - protocol_fee`. Subtract this when computing what merchant earns vs what agent paid in dashboards.

---

## 7. Operational notes

### 7.1 Idempotency and retries

| Operation | Idempotent? | Mechanism |
|---|---|---|
| `register` | ✅ | SDK reads on-chain status bits per step |
| `deposit` | ❌ | Each call mints a new commitment. Caller must dedupe (we use `webhook_log` UNIQUE on Dodo event ID). |
| `createReceiverClaimableUtxo` | ❌ | Each call adds a new UTXO. Caller must dedupe (we use in-flight fingerprint set in `x402/sign/route.ts`). |
| `scan` | ✅ | Read-only. |
| `claim` | ✅ | Nullifier check — re-claiming a spent leaf reverts on chain. |
| `withdraw` | ❌ | Same shape as deposit; caller must dedupe. |

### 7.2 Failure modes worth knowing

| Symptom | Cause | Recovery |
|---|---|---|
| `ENCRYPTED_USER_ACCOUNT_IS_ACTIVE_FOR_ANONYMOUS_USAGE_BIT_MUST_BE_SET` (error 18003) | Sender or receiver registered with `anonymous: false` | Re-call `register({anonymous: true})` — idempotent re-run runs only the missing step. |
| `KeyConsistencyError` (from `assertUserAccountKeyConsistency`) | Subject was registered under SDK v4; v5 cannot operate on it | Re-provision the subject under v5 (fresh registration). Use the devnet helper scripts (`scripts/deposit-to-agent.ts`, `scripts/provision-merchant.ts`). v4 encrypted balances are not recoverable by v5. |
| Queue tx lands but `callbackStatus !== "finalized"` | Arcium MPC didn't finalize within the SDK's monitor window | Reconciler (`/api/cron/reconcile`) inspects queue tx via Helius RPC, marks confirmed/failed within 5 min |
| Whole claim batch reverts | One spent nullifier in the batch | Persist `claimedLeafIds` (e.g. Redis keyed by merchant) and filter scan results before submitting. Not yet implemented. |

### 7.3 Replay protection (merchant SDK)

The merchant SDK keeps a 5-minute cache (`seenQueueSigs` map in `packages/merchant-sdk/src/express.ts`) of queue signatures it has accepted. A second presentation of the same envelope is rejected. This prevents an agent from caching a successful payment header and reusing it across multiple paid calls.

### 7.4 Plaintext logging

`apps/web/lib/umbra.ts` currently logs `amountMicros`, ETA addresses, and tx signatures in plaintext at info level. **Devnet OK; mainnet not OK** — a log scraper correlating with the indexer can reverse the privacy story we're selling. Pre-mainnet hardening: redact amounts to log buckets ("1k–10k" / "10k–100k") or omit. Tracked in section 8.

---

## 8. Deferred hardening (pre-mainnet checklist)

Items the Day 6 audit (2026-04-26) flagged that we knowingly deferred. None block hackathon submission; address before any mainnet rollout. Order of priority:

1. **Reconciliation job for non-finalized MPC callbacks** — ✅ DONE (`/api/cron/reconcile`).
2. **Idempotency key against client retries** — ✅ DONE (in-process `inFlightFingerprints` set in `x402/sign/route.ts`). Multi-instance deployments need Redis with the same key shape.
3. **Per-agent concurrency cap** — ✅ DONE (`PER_AGENT_INFLIGHT_LIMIT = 3` in `x402/sign/route.ts`). Same Redis caveat for multi-instance.
4. **Plaintext amount logging** — ❌ TODO. Redact to log buckets before mainnet.
5. **`web-zk-prover` ↔ `sdk` peerDep mismatch** — ✅ RESOLVED by the v5 migration. The standalone `@umbra-privacy/web-zk-prover` package no longer exists (provers moved to `@umbra-privacy/sdk/zk-prover`), so there is no cross-package peerDep to reconcile and the `peerDependencyRules` workaround was removed. Nothing to re-validate here.
6. **Daemon overlap lock** — ❌ TODO. Cron at 2-min cadence with claims taking ~30s+ → overlapping invocations claiming the same notes. Safe (nullifier check reverts the second claim) but wasteful. Production fix: Redis advisory lock (`SET NX merchant_claim_lock:<id>`) with a short TTL.
7. **`claimedLeafIds` persistence** — ❌ TODO. The v5 scanner is zero-arg, so `/api/cron/claim-daemon` re-scans the whole tree every run and relies on relayer-side spent-nullifier rejection. Production fix: Redis-backed `claimedLeafIds` keyed by `merchant:<id>` and filtered before submitting. Defer until traffic justifies it.

---

## 9. Dependency pinning

The Umbra SDK is **pinned to an exact version** in `apps/web/package.json` (no `^` or `~` range) — a minor bump could change a ZK-prover interface and break proving at runtime, not at compile time:

| Package | Version | Notes |
|---|---|---|
| `@umbra-privacy/sdk` | `5.0.0-rc.6` | Exact pin. Now ships the ZK provers (`/zk-prover`) and the deposit/burn/query/registration subpaths in-package. |
| `@umbra-privacy/web-zk-prover` | *(removed)* | No longer a dependency — the provers were folded into `@umbra-privacy/sdk/zk-prover`. |
| `@umbra-privacy/umbra-codama` | `3.0.0-rc.6` (transitive) | No longer a direct dependency; `sdk@5` pulls it in transitively. |
| `snarkjs` | `^0.7.6` | Required peer dep declared in `apps/web` (Groth16 proving). |
| `@wallet-standard/core` | `^1.1.0` | Required peer dep declared in `apps/web`. |
| `@solana/spl-token` | `^0.4.13` | Added in `apps/web` for the new deposit flow's plain SPL transfer (treasury ATA → subject ATA). |

### No more peerDep workaround

Under v4 we ran a separate `@umbra-privacy/web-zk-prover@2.0.1` package whose `peerDependencies` declared `@umbra-privacy/sdk@2.0.3` while we shipped `sdk@4.0.0`. To silence pnpm's peer-mismatch warning, the **root `package.json`** carried a `pnpm.peerDependencyRules.allowedVersions` override mapping `@umbra-privacy/web-zk-prover>@umbra-privacy/sdk` to `4.0.0`.

**That entire workaround is gone.** v5 folds the provers into `@umbra-privacy/sdk/zk-prover`, so there is no separate prover package and therefore no cross-package peerDep to reconcile. The `pnpm.peerDependencyRules.allowedVersions` block was **removed** from the root `package.json` — it is obsolete.

### Upgrade rules

- **Keep `@umbra-privacy/sdk` pinned exact** — no `^`/`~`. A version bump can change the ZK-prover or burn-adapter interface and break things at runtime, not at compile time.
- **Before bumping `@umbra-privacy/sdk`**:
  1. Diff the subpath exports (`/deposit`, `/burn`, `/query`, `/registration`, `/zk-prover`, `/types`) and the relayer-adapter key names (`submitBurn`/`pollBurnStatus`/`getRelayerAddress`) — these moved between v4 and v5.
  2. Run a live demo cycle (`pnpm dev:demo` + demo-agent) and confirm queue + callback signatures land for at least one paid call.
  3. Confirm the declared peer deps (`snarkjs`, `@wallet-standard/core`) still satisfy the new SDK version.

---

## 10. Quick reference

**Where Umbra lives:** the bulk of the integration is in `apps/web/lib/umbra.ts`. Two carve-outs intentionally import the SDK directly:
  - `apps/web/app/api/cron/claim-daemon/route.ts` — uses `getBurnableStealthPoolNoteScannerFunction` and `getReceiverBurnableStealthPoolNoteIntoETABurnerFunction` (both from `@umbra-privacy/sdk/burn`), `getUmbraRelayer`, and the matching prover from `@umbra-privacy/sdk/zk-prover`. Keeping this self-contained lets the cron run without pulling the full `lib/umbra.ts` module graph.
  - `apps/web/app/api/webhooks/dodo/route.ts` — imports `assertU64` from `@umbra-privacy/sdk/types` for the brand-narrowing on the deposit amount.

Anywhere else, fold imports back through `lib/umbra.ts`.

**Single secret to protect:** `UMBRA_AGENT_SEED_SECRET`.

**Single env var to flip for mainnet:** `UMBRA_NETWORK = "mainnet"` (plus the cluster swap on `HELIUS_RPC_URL`, `STABLECOIN_MINT`, `STABLECOIN_DECIMALS`, indexer/relayer URLs).

**Single command to verify the rail still works:** `pnpm dev:demo` + `cd apps/demo-agent && pnpm start` → expect 3 paid calls in ~80s on devnet.

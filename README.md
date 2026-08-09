# Obscura

**Confidential pay-per-call payments for AI agents on Solana, built on the [Umbra Privacy](https://umbraprivacy.com) protocol.**

Obscura turns the [x402](https://github.com/coinbase/x402) HTTP standard into a privacy-preserving rail: agents pay merchants per API call from an encrypted balance, the on-chain link between sender and receiver is broken by Umbra's mixer, and the transferred amount is hidden. Merchants integrate with one Express middleware; agent developers integrate with one fetch wrapper.

**Companion documents**

| Doc | What it covers |
|---|---|
| [`V2-MIGRATION.md`](./V2-MIGRATION.md) | The non-custodial v2 plan, and what the Umbra SDK actually supports (source-read) |
| [`ENGINEERING-REVIEW.md`](./ENGINEERING-REVIEW.md) | Full code + architecture review, verified findings, remediation order |
| [`STAGING-PROD-SETUP.md`](./STAGING-PROD-SETUP.md) | Environment matrix, boot guards, release/promote flow |
| `docs.obscurapp.com` | User-facing docs (source in `apps/web/app/docs/`) |

---

## Table of contents

1. [What problem this solves](#what-problem-this-solves)
2. [Trust model](#trust-model--custodial-in-v1)
3. [Architecture overview](#architecture-overview)
4. [The money flow, end to end](#the-money-flow-end-to-end)
5. [Umbra integration](#umbra-integration)
6. [The two SDKs](#the-two-sdks)
7. [Repo structure](#repo-structure)
8. [Running locally](#running-locally)
9. [Security model](#security-model)
10. [Known limitations](#known-limitations)

---

## What problem this solves

x402 is an HTTP standard for pay-per-call APIs: a merchant returns `402 Payment Required` with a payment challenge, the agent pays on-chain, retries with proof, gets the resource. Clean rail — but settlement is a public SPL transfer, so every observer sees who paid whom and how much.

For agents paying across hundreds of merchants a day (data feeds, LLM inference, MCP servers, paid scrapers), that leaks **strategy** (competitors can map API consumption), **volume** (amounts are public), and **counterparties** (the agent↔merchant graph is on-chain).

**Obscura replaces the public SPL transfer with a confidential Umbra mixer transfer.** Same x402 surface, same integration ergonomics. But:

- The agent's wallet **is never on-chain** — payments come from its derived Umbra encrypted account (ETA).
- The amount **is encrypted** — the on-chain UTXO commitment hides it.
- Sender and receiver are separated by the **mixer commitment tree** — even an observer indexing Umbra accounts cannot pair them.
- Merchant earnings settle into **their own encrypted balance**.

### Trust model — custodial in v1

Obscura is a **custodial wallet** in v1. The operator holds one master seed (`UMBRA_AGENT_SEED_SECRET`) from which every agent and merchant Umbra keypair is derived, decrypts encrypted balances locally, and signs every payment. The operator therefore *can* see plaintext amounts and the full agent↔merchant graph.

**The privacy guarantee is against everyone else** — chain observers, Umbra itself, the relayer, the indexer, and other Obscura users — **not against the operator.**

v2 removes that. Umbra derives its master seed from a *wallet signature*, so going non-custodial is fundamentally a signer swap, and a merchant holding its own key can decrypt the note and verify a payment without trusting anyone. See [`V2-MIGRATION.md`](./V2-MIGRATION.md).

---

## Architecture overview

```
                         ┌─────────────────────────────────────┐
                         │            HUMANS                   │
                         │  agent-developer ──┐                │
                         │              merchant ──┐           │
                         └────────────────────┼────┼───────────┘
                                              ▼    ▼
   ┌─────────────────────────────────────────────────────────────────┐
   │  OBSCURA WEB APP (apps/web — Next.js 16)                        │
   │                                                                 │
   │   ─ /dashboard, /agents/*, /merchants/* (UI, SIWS wallet auth)  │
   │   ─ /api/agents, /api/merchants        (provisioning)           │
   │   ─ /api/webhooks/helius               (direct deposit detect)  │
   │   ─ /api/x402/sign          ◄── HOT PATH for confidential pay   │
   │   ─ /api/merchants/me/cashout          (two-step withdrawal)    │
   │   ─ /api/cron/claim-daemon             (claims merchant notes)  │
   │   ─ /api/cron/reconcile                (settles + repairs)      │
   │   ─ /api/cron/monitor                  (stuck-money alerts)     │
   │   ─ Drizzle + Postgres (transactions table = audit log)         │
   └─────────┬──────────────────┬──────────────────┬─────────────────┘
             ▼                  ▼                  ▼
   ┌─────────────────┐  ┌────────────────┐  ┌────────────────────────┐
   │  Solana         │  │ Umbra Indexer  │  │  Umbra Relayer         │
   │  (Helius RPC)   │  │  ─ scan notes  │  │   ─ pays claim gas +   │
   │   ─ ETA accts   │  │  ─ Merkle      │  │     signs, so the      │
   │   ─ mixer tree  │  │    proofs      │  │     merchant key never │
   │   ─ Arcium MPC  │  │                │  │     appears on-chain   │
   └─────────────────┘  └────────────────┘  └────────────────────────┘
```

**Scheduling:** a Railway cron service (`services/cron`) pings `/api/cron/*` on a 3-minute tick with a shared Bearer secret.

---

## The money flow, end to end

The vocabulary that makes the rest readable:

- **ETA** = Encrypted Token Account. Its *address* is an ordinary Solana pubkey; its *balance* is encrypted on-chain and readable only with the subject's key.
- **Every subject also has a normal ATA at that same pubkey.** This is the crux: **ATA = the public doormat, ETA = the private vault, same derived keypair.** Money always enters and leaves through the ATA; it is only private while it sits in the ETA.
- **Treasury** is *not* an Umbra participant. It is a **gas faucet** (and, on devnet only, a test-token faucet). It never holds a user's balance.
- **Indexer** = read side (scan the tree, fetch Merkle proofs). **Relayer** = write side (pays gas for and signs *claim* transactions). Neither can steal; a hostile relayer can only stall.

### Flow 1 — Deposit (public by design)

1. The user sends USDC to the agent's deposit address. It lands in the agent's **ATA** — visible on-chain.
2. The Helius webhook (`/api/webhooks/helius`) authenticates, rate-limits, **re-verifies the signature on-chain** (a leaked webhook token still cannot forge a Solana transaction), confirms the balance delta, claims the event in `webhook_log` (unique index = idempotency), and inserts a `pending` deposit row.
3. **It deliberately does not sweep.** ATA→ETA is a 30s–310s MPC operation and Helius drops any webhook not answered within 1s, then retries and disables the webhook.
4. `/api/cron/reconcile` owns the sweep (`initiateDepositSweeps`), gated on the real on-chain ATA balance and per-transaction locked.

Only the *resulting balance* is private; the deposit itself is public, which is fine — the funding source is public anyway.

### Flow 2 — Payment (the privacy-critical path)

`/api/x402/sign`, called by `@obscura-app/sdk` after a merchant returns 402:

1. Agent API key → agent + budget.
2. Decode and validate the challenge (canonical-decimal amount, mint must match, network must match the cluster).
3. Redis in-flight guard: fingerprint dedup + max 3 concurrent per agent.
4. **`payTo` must be an active registered merchant** — otherwise funds leave into a note nobody can claim.
5. Lazy monthly budget reset (atomic `UPDATE … WHERE due`, no cron).
6. Encrypted-balance pre-check (saves a ~20s prove when the agent is broke).
7. Reserve the idempotency key, then **one DB transaction**: atomic `debitCap` + insert the `pending` spend row.
8. **The mixer hop** — decrypt the sender balance locally, Groth16 prove, submit the queue transaction, await the Arcium MPC callback. ~10–25s.
9. Sign an ed25519 **attestation** and return the `umbra-mixer-v1` envelope.

**Settlement classification is the heart of it.** `finalized` → confirmed. `pruned` → nothing moved, refund the cap. Anything else → in flight; **never refund**, because the debit may still land.

**Why the merchant cannot verify on-chain:** because the mixer is doing its job. The queue transaction proves *something* happened, but the amount and recipient are sealed inside the commitment, so there is nothing on-chain to match against. The merchant therefore checks the queue transaction exists and did not error, guards against replay, and verifies **Obscura's signature over the fields the chain cannot show it**. In v1 the attestation *is* the payment proof — which is exactly what makes the design custodial.

### Flow 3 — Claim (how merchants actually get paid)

A note sitting in the mixer tree credits nobody. `/api/cron/claim-daemon` scans per merchant, skips notes already recorded in the claim ledger, and burns the rest **one at a time** (a batch fails wholesale if any nullifier is already spent, so isolating each note stops one spent note poisoning the others), submitted through the relayer so the merchant never appears as fee payer. A fairness cursor (`last_claim_swept_at`, NULLS FIRST) rotates merchants. It refuses to run without Redis, because the per-merchant lock would silently no-op.

### Flow 4 — Cash-out (two steps, and why)

Umbra's direct ETA→ATA withdrawer **can only ever pay the signer's own ATA** — the `destinationAddress` parameter is non-functional in SDK rc.6 and was removed in rc.9. So cash-out is:

- **Step A** — ETA → self-burnable note → scan → burn into the merchant's **own ATA**.
- **Step B** — ordinary SPL transfer from that ATA → the merchant's payout wallet.

Money is **safe in the own-ATA between the two**, so a step-B failure leaves the payout `pending` (not failed) and reconcile retries it. Two partial unique indexes guard it: same-key dedupe, and **at most one open payout per merchant**.

> Under v2 non-custody, step B disappears entirely — the signer's own ATA *is* the merchant's wallet ATA.

---

## Umbra integration

All `@umbra-privacy/sdk` calls live in **`apps/web/lib/umbra.ts`**, with two deliberate carve-outs: the claim daemon (kept self-contained) and the Helius webhook.

### Identity and key derivation

```ts
const DOMAIN_SEPARATOR_PREFIX = "umbra/v1/" as const;

function deriveSeed(subject: "agent" | "merchant", subjectId: string): Uint8Array {
  const mac = createHmac("sha256", env.UMBRA_AGENT_SEED_SECRET);
  mac.update(`${DOMAIN_SEPARATOR_PREFIX}${subject}-signing-key|`);
  mac.update(subjectId);
  return mac.digest(); // 32 bytes
}
```

**Why HMAC, not a plain hash?** Key/input separation makes "given subject+ID, produce seed" non-invertible without the master secret. An attacker with the whole database still cannot reconstruct a keypair.

**Why domain separation by subject type?** `agents.id` and `merchants.id` are UUIDs from independent generators; the prefix prevents a deliberate-collision attack from letting one party spend from another's balance.

> **INVARIANT:** Umbra derives all decryption keys from this signer's **ed25519 signature**. Signing must stay deterministic forever, or every encrypted balance is lost. This is also why the seed is effectively un-rotatable.

### Registration

Every subject registers in **two modes at once** — `confidential: true` (X25519 key for deposits and balance decryption) and `anonymous: true` (the user commitment the mixer needs). Both are required on sender *and* receiver; without `anonymous` the SDK throws Umbra error `18003`. The anonymous step needs a Groth16 proof (~30s cold, ~5s warm) and is idempotent on re-call.

Before registering, the subject is lazily funded with ~0.05 SOL from the treasury so it can pay for its own registration transactions. A reserve floor stops that faucet being an unbounded sybil drain.

### Path A vs Path B

| Path | What | Privacy | Verdict |
|---|---|---|---|
| **A** | Direct ETA→ETA transfer (`getTransferorFunction`) | Tier-2 — sender/recipient remain linkable | Rejected: linkable defeats the thesis |
| **B** | Sender → mixer commitment tree → recipient claims | **Tier-1** — unlinkable through the mixer | **Chosen** |

Path B costs ~10–25s per transfer (Groth16 + Arcium MPC) plus an async claim. Acceptable for x402 calls that already deliver multi-second work; unsuitable for sub-cent streaming.

> Note: the SDK *does* expose a high-level Path A helper. Path B is chosen on privacy grounds, not for lack of an alternative.

---

## The two SDKs

### `@obscura-app/sdk` — for agent developers

```ts
import { Obscura } from "@obscura-app/sdk";

const agent = new Obscura({
  apiKey: process.env.OBSCURA_KEY!,
  baseUrl: process.env.OBSCURA_BASE_URL!,
});

const res = await agent.fetch("https://news-api.com/headlines");
```

Wraps `fetch`. On 402 it reads `PAYMENT-REQUIRED`, posts to `/api/x402/sign` with a per-payment idempotency key, and retries with `PAYMENT-SIGNATURE`. Errors carry typed codes; terminal codes (`over_cap`, `conflict`, `signing_failed`, `timeout`, `network_error`, …) fail fast, because the in-flight request may already have moved money.

### `@obscura-app/merchant-sdk` — for API sellers

```ts
import express from "express";
import { obscura } from "@obscura-app/merchant-sdk";

const pay = obscura({
  merchantEtaAddress: process.env.MERCHANT_ETA_ADDRESS!,
  network: "solana-devnet",
});

const app = express();
app.get("/article/:id", pay.charge({ amount: "10000" }), (req, res) => {
  res.json({ article: "..." });
});
```

The SDK bakes Obscura's attestation public key and the devnet mint per network, so merchants supply only their own ETA address. It issues the 402, then verifies the envelope: field match, attestation signature, replay window, and the queue transaction on-chain. Verification failures answer **400** for a bad envelope and **503** for a transient one (RPC lag, replay store down) — never 402, which would wrongly tell the agent to pay again.

**No facilitator dependency.** By the time the agent presents the envelope, the queue transaction is already on chain; the merchant verifies prior settlement rather than broadcasting anything.

---

## Repo structure

```
obscura/
├── apps/
│   ├── web/                       ← Next.js 16 app (backend + UI + docs)
│   │   ├── app/api/
│   │   │   ├── x402/sign/         ← agent-pay HOT PATH
│   │   │   ├── agents/ merchants/ ← provisioning + self-service
│   │   │   ├── auth/siws/         ← Sign-In-With-Solana
│   │   │   ├── webhooks/helius/   ← direct-deposit detection
│   │   │   ├── admin/             ← uncertain-row resolution
│   │   │   └── cron/              ← claim-daemon · reconcile · monitor
│   │   ├── app/docs/              ← MDX docs served on docs.obscurapp.com
│   │   ├── lib/umbra.ts           ← all @umbra-privacy/sdk calls
│   │   └── tests/                 ← pure cores + pglite integration
│   ├── demo-merchant-news/        ← reference merchant (Express)
│   └── demo-agent/                ← reference agent (Node)
├── packages/
│   ├── sdk/                       ← @obscura-app/sdk
│   ├── merchant-sdk/              ← @obscura-app/merchant-sdk
│   ├── db/                        ← Drizzle schema + migrations
│   └── solana/                    ← web3.js helpers
├── services/cron/                 ← Railway cron trigger (3-min tick)
└── scripts/                       ← devnet helpers
```

---

## Running locally

### Prerequisites

- Node 22+ (`nvm use` reads `.nvmrc`), pnpm 10+
- Postgres (`DATABASE_URL`) — Supabase or any reachable instance
- A Helius API key (devnet RPC)
- Umbra indexer + relayer URLs (devnet)
- A funded Solana devnet keypair (the treasury)

### Setup

```bash
pnpm install
cp .env.example .env      # fill in the values; every var is documented inline
pnpm db:push              # apply the schema

pnpm dev:demo             # web on :3000, demo merchant on :3001
cd apps/demo-agent && pnpm start   # loops until Ctrl-C
```

Sign-in is **wallet-based (SIWS)** — there is no email/OAuth login. On devnet, creating an agent also drops test dUSDC into it (`AIRDROP_AMOUNT_USDC`, hard-blocked on mainnet in code) so you can exercise deposit → spend → cash-out without a faucet.

### The devnet asset

Devnet uses **dUSDC** (`4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7`), mainnet uses **USDC**. Both are **6-decimal**, so staging rehearses the exact production decimal math. A boot guard refuses to start if the network, cluster and mint disagree.

### Checks

```bash
pnpm check-types     # tsc across every package
pnpm lint            # eslint, web + both published SDKs
pnpm -r test         # 155 tests
pnpm build           # needs a full env — see .github/workflows/ci.yml
```

---

## Security model

### What we trust

- **The Obscura backend** — holds the master seed, signs every payment, writes the audit log.
- **Solana validators** and **Arcium MPC** — foundational to the mixer's correctness.
- **`UMBRA_AGENT_SEED_SECRET`** — the single apex secret. Lose it and every encrypted balance is unrecoverable.

### What we do NOT trust

- **The Umbra indexer** — used for scanning, but Merkle proofs are verified against on-chain state.
- **The Umbra relayer** — pays claim gas. Worst case it refuses and claims pile up. It cannot steal.
- **Helius RPC** — the merchant SDK independently re-verifies via its own RPC connection.
- **The agent** — holds only an API key, spends only from its own balance, cannot exceed its cap (atomic Postgres UPDATE).
- **The merchant** — can only verify payments to its own ETA. Cannot impersonate others.
- **The webhook sender** — every Helius event is re-verified on-chain before it credits anything.

### Boot guards

The app refuses to start on a mis-wired environment: mainnet with a devnet cluster or mint (and vice versa), production without Redis, production without an alert webhook, or `SKIP_ENV_VALIDATION` set in production.

### Treasury controls

Devnet runs a single keypair with a hard reserve floor. Mainnet splits into a Squads multi-sig cold treasury plus a small hot operator key.

---

## Known limitations

Current, verified limitations. The full ranked list with file:line references is in [`ENGINEERING-REVIEW.md`](./ENGINEERING-REVIEW.md).

- **Operator can see plaintext.** Custodial by construction; v2 moves to client-held keys.
- **Payment latency is 10–25s**, dominated by Groth16 + Arcium MPC. This is Umbra's floor, not ours.
- **No persistent scan cursor.** The claim daemon re-scans the tree each run and relies on a ledger table to avoid re-proving. The SDK ships a store that fixes this properly — see `V2-MIGRATION.md` §4 Stage 1.
- **Realtime is single-instance.** The SSE event broker is in-process; a second replica would split it.
- **Helius address registration is O(N) per signup** and not atomic, so it degrades as agent count grows.
- **Registration runs inline in the HTTP request** (~30s cold Groth16). No job queue yet.
- **`merchant_apis` is catalog metadata only** — it is not read by the charging path; price comes from `pay.charge({amount})` in the merchant's own code.
- **Mainnet attestation keyset does not exist yet** — `DEFAULT_MAINNET_ATTESTATION_PUBKEY` is empty in the published merchant SDK.

---

*Built with Umbra. Deployed on Solana. Designed for agents.*

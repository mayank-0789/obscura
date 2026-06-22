# Staging + Prod Setup — Plan & Runbook

> Goal: a **staging** environment (devnet, fake money) to rehearse against, and a
> **production** environment (mainnet, real money) we only ever reach *after* a
> staging smoke test passes. Same code artifact, promoted forward; the only thing
> that differs between them is environment variables.

## 1. Branching model (git → environment)

| Branch | Railway environment | Cluster | Money |
| --- | --- | --- | --- |
| `dev` | **dev/staging** | devnet | fake (dUSDC) |
| `staging` | **staging** | devnet | fake (dUSDC) |
| `main` | **production** | mainnet-beta | real (USDC) |

The redesign work lives on `redesign/phase-1` and merges into `dev`. Flow:

```
redesign/phase-1 → merge → dev → staging → (Railway auto-deploys to devnet)
                 → run E2E smoke test on staging (devnet, dUSDC)
                 → merge staging → main → (Railway auto-deploys to mainnet)
```

The `staging` branch is the gate: nothing reaches `main`/prod without passing
through devnet first. One-time bootstrap: `main` currently holds pre-beta code, so
the first `staging → main` merge brings all the redesign/beta work to prod.

## 2. Railway: one project, two environments

One Railway project with two **environments** (`staging`, `production`). Each holds
its own copy of every variable. Same services, same build — only variables differ.
Backing services (Supabase, Upstash, Helius, Umbra indexer/relayer) are external
SaaS, so each environment points at its **own separate instance** of each.

## 3. Environment variable matrix

Full inventory from `apps/web/lib/env.ts`. **Bold = money/identity — must be a
distinct value; a staging copy must never derive or touch prod funds.**

### Cluster / rails (differ by network)
| Var | staging (devnet) | production (mainnet) |
| --- | --- | --- |
| `UMBRA_NETWORK` | `devnet` | `mainnet` |
| `NEXT_PUBLIC_SOLANA_CLUSTER` | `devnet` | `mainnet-beta` |
| `HELIUS_RPC_URL` / `HELIUS_API_KEY` | devnet | mainnet |
| `UMBRA_RPC_SUBSCRIPTIONS_URL` | devnet WS | mainnet WS |
| `UMBRA_INDEXER_URL` / `UMBRA_RELAYER_URL` | devnet endpoints | mainnet endpoints |
| `STABLECOIN_MINT` | `4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7` (dUSDC) | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (USDC) |
| `STABLECOIN_DECIMALS` | `6` | `6` |

> Both mints are **6 decimals** (verified on-chain), so staging rehearses the exact
> prod decimal math. The mainnet flip is just swapping the mint address + cluster +
> treasury — no untested decimal logic. dUSDC is in Umbra rc.6's `DEVNET_MINTS`
> supported list.

### Money / identity — SEPARATE key set per context (never shared)
Three independent sets: **dev** (local), **staging**, **prod**. Generate one full set
with `pnpm --filter web exec tsx scripts/gen-env-secrets.ts <dev|staging|prod>`.

| Var | Note |
| --- | --- |
| **`TREASURY_SECRET_KEY` / `TREASURY_PUBLIC_KEY`** | distinct treasury per context; prod funded with real float **only at launch** |
| **`UMBRA_AGENT_SEED_SECRET`** | distinct master seed — it *deterministically derives every agent/merchant keypair*, so a shared seed makes a dev/staging agent the SAME on-chain identity as prod, and a dev leak hands over prod's keys |
| **`OBSCURA_ATTESTATION_SECRET`** | distinct signing key; publish the matching pubkey per context so a dev/staging attestation can't be replayed at a prod merchant |

### Backing services (separate instances)
| Var | staging | production |
| --- | --- | --- |
| `DATABASE_URL` | Supabase **staging** project | Supabase **prod** project |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | staging db | prod db |

> **No fiat / Dodo.** Funding is crypto-in only (the dev sends USDC to the agent's
> deposit address) and cash-out is crypto-out (merchant withdraws USDC to their own
> wallet). There are no `DODO_*` vars anymore.

### Webhooks (re-registered per env, pointing at that env's URL)
`HELIUS_API_KEY`, `HELIUS_WEBHOOK_ID`, `HELIUS_WEBHOOK_AUTH_TOKEN` — a separate
Helius enhanced webhook per env, each pointing at that env's
`/api/webhooks/helius` (`staging.obscurapp.com` vs `obscurapp.com`). The
`HELIUS_WEBHOOK_AUTH_TOKEN` is the Bearer the route verifies (timing-safe); the
route rejects all inbound if it's unset.

### Auth / URLs (per domain)
Sign-in is **SIWS (wallet)** — no Google/OAuth, no `AUTH_URL`.
- **`AUTH_SECRET`** (distinct per env) — HMAC key for the `obscura_session` cookie.
- `NEXT_PUBLIC_APP_URL` — `https://staging.obscurapp.com` vs `https://obscurapp.com`.

### Ops secrets (separate per env)
- `CRON_SECRET` — Bearer for `/api/cron/*` (reconcile, monitor, claim-daemon).
- `ADMIN_API_TOKEN` — Bearer for `/api/admin/*` (the `transactions` + `payouts`
  uncertain-resolution routes).
- `ALERT_WEBHOOK_URL` *(optional)* — Slack-style incoming webhook the monitor posts
  to when money is wedged (stuck/uncertain spends, deposits, or payouts). HTTPS only.

### Demo / test-harness — staging only, NOT prod
`DEMO_AGENT_API_KEY`, `DEMO_MERCHANT_URL`, plus the demo apps' own
`MERCHANT_ETA_ADDRESS`, `OBSCURA_ATTESTATION_PUBKEY`. The demo agent + merchant are
deployed as services in the **staging** environment so the E2E smoke test runs
against a real network-deployed merchant. Prod runs none of these.

### Railway-managed / must-not-set
`PORT`, `NODE_ENV` (Railway sets). **`SKIP_ENV_VALIDATION` must be unset in both** —
in prod it's not just advisory: the boot guard hard-fails if it's set (§4).

## 4. Boot-time consistency guard ✅ (built — `lib/env-consistency.ts`)

A cross-field check in `env.ts` so a mis-wired environment refuses to start:

- `UMBRA_NETWORK=mainnet` ⟹ `NEXT_PUBLIC_SOLANA_CLUSTER` must be `mainnet-beta` and
  `STABLECOIN_MINT` must be the mainnet USDC mint.
- `UMBRA_NETWORK=devnet` ⟹ cluster must be `devnet` and the mint must be a devnet mint.
- `NODE_ENV=production` ⟹ Upstash Redis must be set (the locks / in-flight /
  idempotency / replay guards degrade to per-process without it) — **hard fail**.
- `NODE_ENV=production` + `SKIP_ENV_VALIDATION` set ⟹ **hard fail at boot** (the
  escape hatch would otherwise disable zod validation *and* this guard).

The seatbelt against the scariest mistakes — prod booting on devnet config, staging
silently pointed at mainnet, or prod running without its locks. Pure function, built TDD.

## 5. Provisioning checklist (once, per environment)

- [ ] Supabase project (staging + prod) — run migrations on **staging first**
- [ ] Upstash Redis db (staging + prod) — REQUIRED in prod (boot guard enforces)
- [ ] Helius key + enhanced webhook (devnet + mainnet), each with an `authHeader`
      set to that env's `HELIUS_WEBHOOK_AUTH_TOKEN`, pointing at `/api/webhooks/helius`
- [ ] **One full secret set per context** (dev, staging, prod) via `gen-env-secrets.ts` — treasury keypair + master seed + attestation key, all distinct. Staging treasury funded with devnet SOL + dUSDC; prod funded with real float only at launch; publish each context's attestation pubkey
- [ ] `AUTH_SECRET`, `CRON_SECRET`, `ADMIN_API_TOKEN` per env (`openssl rand -base64 32`)
- [ ] Railway **cron-trigger service** per env → curls `/api/cron/{reconcile,monitor,claim-daemon}` with the `CRON_SECRET` Bearer on a schedule
- [ ] DNS: `staging.obscurapp.com` → staging env; `obscurapp.com` → prod env

## 6. Release / promote flow (every release)

1. Push to `staging` → Railway deploys to devnet
2. Run migrations on the **staging** Supabase first
3. Run the Playwright E2E demo payment (dUSDC, devnet) end to end
4. Green? Merge `staging → main` → Railway deploys to mainnet
5. Sub-cent **real-money** smoke test on mainnet
6. Open

CI (`.github/workflows/ci.yml`) runs typecheck + lint + tests on every push to
`dev`/`staging`/`main` and all PRs — that's the automated gate. The devnet E2E
smoke test on `staging` is the human gate on top of it before `main`.

## 7. Sequenced rollout (to stand this up)

1. ✅ Branches `dev` / `staging` / `main` (redesign merges via `redesign/phase-1 → dev`)
2. ✅ Boot-time consistency guard in `env.ts` (`lib/env-consistency.ts` + test)
3. ✅ `.env.example` current (SIWS, USDC, no Dodo/Google; all current vars)
4. Provision the staging backing services + Railway staging environment
5. Provision the Railway cron-trigger service per env
6. Deploy demos to staging; run the E2E smoke test on devnet dUSDC
7. (Separately, at launch) provision prod, fund treasury, flip `main`

## 8. Open / verify-on-devnet items

- Confirm a **dUSDC pool is initialized** on devnet and we can faucet/acquire dUSDC
  for the staging treasury (the supported-mints list implies the pool exists; the
  first staging deposit confirms it).
- Prod secrets live in Railway's encrypted variable store — consistent with the
  accepted "env-based secrets for beta; secret-manager is post-beta" decision.

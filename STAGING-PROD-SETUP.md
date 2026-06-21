# Staging + Prod Setup — Plan & Runbook

> Goal: a **staging** environment (devnet, fake money) to rehearse against, and a
> **production** environment (mainnet, real money) we only ever reach *after* a
> staging smoke test passes. Same code artifact, promoted forward; the only thing
> that differs between them is environment variables.

## 1. Branching model (git → environment)

| Branch | Railway environment | Cluster | Money |
| --- | --- | --- | --- |
| `staging` *(new, off `beta-launch`)* | **staging** | devnet | fake (dUSDC) |
| `main` | **production** | mainnet-beta | real (USDC) |

`beta-launch` stays the dev branch. Flow:

```
beta-launch → merge → staging → (Railway auto-deploys to devnet)
            → run E2E smoke test on staging
            → merge staging → main → (Railway auto-deploys to mainnet)
```

The `staging` branch is the gate: nothing reaches `main`/prod without passing
through devnet first. One-time bootstrap: `main` currently holds pre-beta code, so
the first `staging → main` merge brings all the beta work to prod.

## 2. Railway: one project, two environments

One Railway project with two **environments** (`staging`, `production`). Each holds
its own copy of every variable. Same services, same build — only variables differ.
Backing services (Supabase, Upstash, Helius, Dodo) are external SaaS, so each
environment points at its **own separate instance** of each.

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

### Fiat / Dodo (test vs live)
`DODO_ENVIRONMENT` (`test_mode` → `live_mode`), `DODO_PAYMENTS_API_KEY`,
`DODO_WEBHOOK_KEY`, `DODO_TOPUP_PRODUCT_ID` — all distinct test vs live values.
Each env's Dodo webhook points at that env's `/api/webhooks/dodo` URL.

### Webhooks (re-registered per env, pointing at that env's URL)
`HELIUS_WEBHOOK_ID`, `HELIUS_WEBHOOK_AUTH_TOKEN` — a separate Helius webhook per
env, each pointing at `staging.obscurapp.com` vs `obscurapp.com`.

### Auth / URLs (per domain)
`AUTH_SECRET` (distinct), `AUTH_URL` + `NEXT_PUBLIC_APP_URL`
(`https://staging.obscurapp.com` vs `https://obscurapp.com`),
`AUTH_GOOGLE_ID`/`_SECRET` (register both callback URLs, or use separate OAuth
clients per env).

### Ops secrets (separate)
`CRON_SECRET`, `ADMIN_API_TOKEN` — distinct per env.

### Demo / test-harness — staging only, NOT prod
`DEMO_AGENT_API_KEY`, `DEMO_MERCHANT_URL`, plus the demo apps' own
`MERCHANT_ETA_ADDRESS`, `OBSCURA_ATTESTATION_PUBKEY`. The demo agent + merchant are
deployed as services in the **staging** environment so the E2E smoke test runs
against a real network-deployed merchant. Prod runs none of these.

### Railway-managed / must-not-set
`PORT`, `NODE_ENV` (Railway sets). **`SKIP_ENV_VALIDATION` must be unset in both —
especially prod.**

## 4. Boot-time consistency guard (the one code change)

Add a cross-field check to `env.ts` so a mis-wired environment refuses to start:

- `UMBRA_NETWORK=mainnet` ⟹ `NEXT_PUBLIC_SOLANA_CLUSTER` must be `mainnet-beta`,
  `STABLECOIN_MINT` must be the mainnet USDC mint, and warn if
  `DODO_ENVIRONMENT≠live_mode`.
- `UMBRA_NETWORK=devnet` ⟹ cluster must be `devnet` and the mint must be a
  devnet mint.

This is the seatbelt against the scariest mistake — prod booting on devnet config,
or staging silently pointed at mainnet. Pure function, built TDD.

## 5. Provisioning checklist (once, per environment)

- [ ] Supabase project (staging + prod) — run migrations on **staging first**
- [ ] Upstash Redis db (staging + prod)
- [ ] Helius key + enhanced webhook (devnet + mainnet)
- [ ] Dodo test-mode + live-mode keys, products, webhooks
- [ ] **One full secret set per context** (dev, staging, prod) via `gen-env-secrets.ts` — treasury keypair + master seed + attestation key, all distinct. Staging treasury funded with devnet SOL + dUSDC; prod funded with real float only at launch; publish each context's attestation pubkey
- [ ] DNS: `staging.obscurapp.com` → staging env; `obscurapp.com` → prod env
- [ ] Google OAuth redirect URIs include both env callback URLs

## 6. Release / promote flow (every release)

1. Push to `staging` → Railway deploys to devnet
2. Run migrations on the **staging** Supabase first
3. Run the Playwright E2E demo payment (dUSDC, devnet) end to end
4. Green? Merge `staging → main` → Railway deploys to mainnet
5. Sub-cent **real-money** smoke test on mainnet
6. Open

No CI pipeline — you are the gate. (Automated CI gate is a later upgrade.)

## 7. Sequenced rollout (to stand this up)

1. Create `staging` branch off `beta-launch`
2. Add the boot-time consistency guard to `env.ts` (+ test)
3. Update `.env.example` (fix stale Neon→Supabase + WSOL→dUSDC notes; add the
   staging/prod guidance) so setup is reproducible
4. Provision the staging backing services + Railway staging environment
5. Deploy demos to staging; run the E2E smoke test on devnet dUSDC
6. (Separately, at launch) provision prod, fund treasury, flip `main`

## 8. Open / verify-on-devnet items

- Confirm a **dUSDC pool is initialized** on devnet and we can faucet/acquire dUSDC
  for the staging treasury (the supported-mints list implies the pool exists; the
  first staging deposit confirms it).
- Prod secrets live in Railway's encrypted variable store — consistent with the
  accepted "env-based secrets for beta; secret-manager is post-beta" decision.

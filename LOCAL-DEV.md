# Running Obscura locally

What you can and cannot exercise on a laptop, and how to set it up.

## What works locally

- The whole web app: marketing, docs, onboarding, dashboards, every API route.
- Auth end to end (SIWS session cookies), the reconcile and monitor crons, and
  all database behaviour against real PostgreSQL.
- The full test suite: unit, pglite integration, and Playwright end-to-end.

## Umbra devnet from a laptop — what is actually reachable

An earlier version of this file claimed Umbra's indexer and relayer were "not public".
**That was wrong.** Measured 2026-08-09:

| Service | Host | Status |
|---|---|---|
| **Devnet UTXO indexer** | `https://utxo-indexer.api-devnet.umbraprivacy.com` | **live**, `/health` → 200 |
| **Devnet relayer** | `https://relayer.api-devnet.umbraprivacy.com` | **live**, supports our exact mint |
| Mainnet UTXO indexer | `https://utxo-indexer.api.umbraprivacy.com` | live |
| Mainnet relayer | `https://relayer.api.umbraprivacy.com` | live (mainnet mints) |
| ZK artifact CDN | `https://zk.api.umbraprivacy.com/v5/manifest.json` | live, 200 (root 403 is just no listing) |
| Umbra devnet program | `DSuKkyqGVGgo4QtPABfxKJKygUDACbUhirnuv63mEpAJ` | deployed, executable |

**The devnet hosts use an `api-devnet` infix, not a `devnet.` prefix** — that is the whole
trick, and guessing subdomain shapes will not find them. They are in the staging env as
`UMBRA_INDEXER_URL` / `UMBRA_RELAYER_URL`; take them from there rather than re-deriving.

The devnet relayer's `/v1/relayer/info` advertises `4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7`
— our `STABLECOIN_MINT`. **Umbra's published docs claim "Devnet: wSOL only". That is stale;
do not trust it over the live relayer.** dUSDC works on devnet.

**The URLs baked into the SDK as defaults are dead** — `indexer.umbra.finance`,
`relayer.umbra.finance` and `nullifier-indexer.umbra.cash` are all NXDOMAIN. The live hosts
are the `*.api.umbraprivacy.com` ones named in the SDK README, so `UMBRA_INDEXER_URL` must
be set explicitly; leaving it unset does not silently fall back to anything that works.

Beware `*.api.umbraprivacy.com` is a **wildcard DNS record** — every subdomain resolves to
`54.89.80.13`, including nonsense ones. DNS resolution proves nothing; check that the host
actually serves a route.

`getUmbraClient({network:"devnet"})` builds with no indexer at all, and a balance query
works without one — but a note scan does not, so set `UMBRA_INDEXER_URL` regardless.

A cold scan is a full tree walk with no persisted cursor (6.4 s on devnet, 18.7 s against
the larger mainnet tree). That is why `withStore` — and IndexedDB in the browser — matter.

### Still blocked, and by what exactly

Nothing, given the staging env. The funded devnet treasury is
`3KaFrouG2vx7UbGVPCo2gas3ZHyD9iJ49W78W1CRo7Rj` (14.7 SOL, 1925 dUSDC) — do NOT generate a
fresh treasury and try to faucet it; the public devnet faucet is dry and the dUSDC mint
authority is not ours, so a new keypair is a dead end.

**Point `DATABASE_URL` at local Postgres, not staging's Supabase.** Everything else can use
the staging devnet values, so the chain behaviour is real while the database stays isolated.

Measured against the real devnet stack:

| Step | Time |
|---|---|
| encrypted balance query | 0.9 s |
| note scan (devnet indexer, cold) | 6.4 s |
| register agent | 17.2 s, 2 tx |
| register merchant | 15.0 s, 2 tx |

Run the whole money flow with `npx tsx scripts/devnet-probe.ts` (deposit → pay → claim →
withdraw), which needs `UMBRA_RPC_SUBSCRIPTIONS_URL` set as well as the vars above.

## Setup

### 1. PostgreSQL

```bash
brew install postgresql@16
export PATH="/opt/homebrew/opt/postgresql@16/bin:$PATH"

initdb -D /tmp/obscura-pg -U postgres --auth=trust
# NOTE: -k must be a SHORT path. Postgres caps the unix socket path at 103 bytes
# and a deep directory silently fails to start.
mkdir -p /tmp/obpg
pg_ctl -D /tmp/obscura-pg -o "-p 55433 -k /tmp/obpg" -l /tmp/obscura-pg.log start
createdb -h 127.0.0.1 -p 55433 -U postgres obscura
```

### 2. Environment

Create `apps/web/.env.local` (gitignored).

Two options. To exercise the **real money flow**, copy the staging devnet values
(`UMBRA_INDEXER_URL`, `UMBRA_RELAYER_URL`, `TREASURY_SECRET_KEY`, `HELIUS_RPC_URL`,
`UMBRA_AGENT_SEED_SECRET`) — but keep `DATABASE_URL` pointed at local Postgres so a local
run can never write to staging's database. To exercise only the app, the throwaway values
below are enough; the money paths simply will not run.

```bash
DATABASE_URL="postgres://postgres@127.0.0.1:55433/obscura"
AUTH_SECRET="<openssl rand -base64 48>"
HELIUS_RPC_URL="https://api.devnet.solana.com"
TREASURY_SECRET_KEY="[...64 numbers from solana-keygen...]"
TREASURY_PUBLIC_KEY="<base58>"
STABLECOIN_MINT="4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7"   # devnet dUSDC
STABLECOIN_DECIMALS="6"
AIRDROP_AMOUNT_USDC="0"
UMBRA_AGENT_SEED_SECRET="<openssl rand -base64 48>"
UMBRA_NETWORK="devnet"
OBSCURA_ATTESTATION_SECRET="<base64 of a 64-byte ed25519 secret>"
NEXT_PUBLIC_APP_URL="http://localhost:3000"
NEXT_PUBLIC_SOLANA_CLUSTER="devnet"
```

Redis is deliberately omitted: locks, rate limits and idempotency degrade to
per-process in development. The boot guard requires Redis only when
`NODE_ENV=production`.

### 3. Migrate and run

```bash
# `pnpm db:migrate` now works on a fresh database. It used to fail outright:
# drizzle runs every pending migration in ONE transaction and Postgres rejects an enum
# value used in the transaction that added it (fixed in 9ec24e9; guarded by
# packages/db/tests/migrations-bootstrap.test.ts). Applying the SQL directly still works:
for f in packages/db/migrations/*.sql; do
  sed 's|--> statement-breakpoint|;|g' "$f" \
    | psql -h 127.0.0.1 -p 55433 -U postgres -d obscura -v ON_ERROR_STOP=1 -q
done

pnpm --filter web dev     # http://localhost:3000
```

## Tests

```bash
pnpm -r test                        # unit + pglite integration
pnpm --filter web e2e               # Playwright (needs the app running)
pnpm --filter web exec playwright install chromium   # first run only
```

The Playwright suite mints a valid `obscura_session` cookie directly from
`AUTH_SECRET`, so authenticated routes are testable without driving a wallet.
Source the env first so it can read the secret:

```bash
cd apps/web && set -a && . ./.env.local && set +a && pnpm e2e
```

## Gotchas found the hard way

- **PGlite over a socket is not a substitute for Postgres.** It cannot serve
  concurrent connections, so any route using `Promise.all` over queries (e.g.
  `/api/cron/monitor`, which fires six counts) fails with `ECONNRESET`. That is
  the tool, not the app.
- **The unix socket path limit** above will silently prevent startup.
- **`next build` forces `NODE_ENV=production`**, and the env guard refuses
  `SKIP_ENV_VALIDATION` there — so a build always needs a full, valid env. See
  the Build step in `.github/workflows/ci.yml` for a working dummy set.

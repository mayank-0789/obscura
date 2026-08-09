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
| UTXO indexer | `https://utxo-indexer.api.umbraprivacy.com` | **live**, `/health` → `{"status":"ok"}` |
| Nullifier indexer | `https://nullifier-indexer.api.umbraprivacy.com` | **live**, `/health` → `ok` |
| ZK artifact CDN | `https://zk.api.umbraprivacy.com/v5/manifest.json` | **live**, 200 (root 403 is just no listing) |
| Relayer | `https://relayer.api.umbraprivacy.com/v1/relayer/info` | live, but serves **mainnet** mints |
| Solana devnet RPC | `https://api.devnet.solana.com` | live |
| Umbra devnet program | `DSuKkyqGVGgo4QtPABfxKJKygUDACbUhirnuv63mEpAJ` | deployed, executable |

**The URLs baked into the SDK as defaults are dead** — `indexer.umbra.finance`,
`relayer.umbra.finance` and `nullifier-indexer.umbra.cash` are all NXDOMAIN. The live hosts
are the `*.api.umbraprivacy.com` ones named in the SDK README, so `UMBRA_INDEXER_URL` must
be set explicitly; leaving it unset does not silently fall back to anything that works.

Beware `*.api.umbraprivacy.com` is a **wildcard DNS record** — every subdomain resolves to
`54.89.80.13`, including nonsense ones. DNS resolution proves nothing; check that the host
actually serves a route.

### Verified working locally against devnet

- `getUmbraClient({network:"devnet"})` — builds with no indexer at all
- **encrypted balance query** — 341 ms, no indexer required
- **note scan** (`getBurnableStealthPoolNoteScannerFunction`) — 18.7 s with the live
  indexer, from a cold start with no store attached. That number is why `withStore` and
  (in the browser) IndexedDB matter: it is a full tree walk every time otherwise.

### Still blocked, and by what exactly

- **Anything that spends gas** — the local treasury
  (`3MQ2HdaD6bBvn2VixgT4Wz6g97qsMVyFBtuDENvbQKA8`) has **0 SOL** and the public faucet is
  rate-limited/dry (`api.devnet.solana.com` airdrop fails, 6 attempts). Needs
  faucet.solana.com (browser + GitHub auth) or a Helius devnet key.
- **dUSDC** — mint `4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7` exists on devnet
  (6 decimals) but its mint authority is `5sJBKz2RKMXdxKyoYhKZYBKfqC8E96JXdo39aDCkTAJH`,
  which we do not hold — so we cannot mint test funds ourselves.
- **A devnet relayer** — the only live relayer advertises mainnet mints and
  `active_stealth_pool_indices: []`. No devnet relayer host was discoverable.

So read paths (balance, scan) are testable on a laptop today; write paths (register,
deposit, mixer hop, claim, withdraw) need devnet SOL plus a devnet relayer endpoint.
Those remain covered by mocked route-level tests (`apps/web/tests/integration/`).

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

Create `apps/web/.env.local` (gitignored). Everything here is throwaway — the
treasury is an unfunded devnet keypair, so nothing can touch real money.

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
# drizzle-kit migrate can stall against a fresh local server; applying the SQL
# directly is equivalent and faster.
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

# Umbra SDK v4 → v5 Migration Plan (Obscura)

**Status:** PLAN ONLY — no code changes yet. Authored 2026-06-16.
**Goal:** Restore the end-to-end paid-call demo by upgrading from `@umbra-privacy/sdk@4.0.0`
to `@umbra-privacy/sdk@5.0.0-rc.6`, which matches the currently-deployed devnet program.

---

## 1. Root cause (confirmed)

- The devnet Umbra program (`DSuKkyqGVGgo4QtPABfxKJKygUDACbUhirnuv63mEpAJ`, unchanged address)
  was upgraded **in place** from internal protocol **V13 → V18**.
- `@umbra-privacy/sdk@4.0.0` builds V13 instructions; the deployed V18 program does not
  recognize their discriminators → Anchor error **101 `InstructionFallbackNotFound`**.
- `@umbra-privacy/sdk@5.0.0-rc.6` (published 2026-06-09) speaks V18. It is the version the
  official docs (sdk.umbraprivacy.com) instruct to install for the live devnet program.

## 2. The de-risking finding

Per the official v4→v5 migration guide: **existing keys, ETA addresses, and encrypted
balances remain valid in v5 — NO re-registration or re-deposit required.** Account/state
formats were preserved across the V13→V18 upgrade; only the *instruction interface* changed.

**Implication:** the demo agent (`9b50d26f…`) keeps its current encrypted balance. We do NOT
need to wrap fresh treasury WSOL or re-fund. This is a code/deps migration, not a state rebuild.

## 3. Dependency changes (`apps/web/package.json` + root `package.json`)

| Action | Package | From | To |
|---|---|---|---|
| change | `@umbra-privacy/sdk` | `4.0.0` | `5.0.0-rc.6` (exact pin) |
| **remove** | `@umbra-privacy/web-zk-prover` | `2.0.1` | — (folded into `@umbra-privacy/sdk/zk-prover`) |
| **add** | `snarkjs` | — | required peer dep for Groth16 proving (pin exact) |
| verify | `@umbra-privacy/umbra-codama` / `arcium-codama` | 2.0.x | whatever `sdk@5.0.0-rc.6` resolves (let lockfile decide) |

- Root `package.json` `pnpm.peerDependencyRules.allowedVersions`
  (`@umbra-privacy/web-zk-prover>@umbra-privacy/sdk`) → **remove** (package is gone).
- Install with the lockfile committed afterward (no more delete-and-regenerate).

## 4. Import subpath restructure

v5 splits the single `@umbra-privacy/sdk` barrel into subpaths:

| Symbol | v4 import | v5 import |
|---|---|---|
| `getUmbraClient`, `getUmbraRelayer`, `createSignerFromPrivateKeyBytes` | `@umbra-privacy/sdk` | `@umbra-privacy/sdk` (unchanged) |
| `getUserRegistrationFunction` | `@umbra-privacy/sdk` | `@umbra-privacy/sdk/registration` |
| depositor + note creators | `@umbra-privacy/sdk` | `@umbra-privacy/sdk/deposit` |
| scanner + burners | `@umbra-privacy/sdk` | `@umbra-privacy/sdk/burn` |
| balance querier | `@umbra-privacy/sdk` | `@umbra-privacy/sdk/query` |
| all provers | `@umbra-privacy/web-zk-prover` | `@umbra-privacy/sdk/zk-prover` |
| `U64`, `assertU64`, `createU64` | `@umbra-privacy/sdk/types` | `@umbra-privacy/sdk/types` (verify) |
| interfaces/types | `@umbra-privacy/sdk/interfaces` | `@umbra-privacy/sdk/interfaces` (names changed — see §7) |

## 5. Function rename map (the core of the change)

| v4 function | v5 function |
|---|---|
| `getEncryptedBalanceToReceiverClaimableUtxoCreatorFunction` | `getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction` |
| `getPublicBalanceToEncryptedBalanceDirectDepositorFunction` | `getATAIntoETADirectDepositorFunction` |
| `getEncryptedBalanceQuerierFunction` | `getEncryptedBalanceQuerierFunction` (name unchanged, new subpath) |
| `getClaimableUtxoScannerFunction` | `getBurnableStealthPoolNoteScannerFunction` |
| `getReceiverClaimableUtxoToEncryptedBalanceClaimerFunction` | `getReceiverBurnableStealthPoolNoteIntoETABurnerFunction` |
| `getUserRegistrationFunction` | `getUserRegistrationFunction` (new subpath) |

### Prover renames (`@umbra-privacy/sdk/zk-prover`)
| v4 prover | v5 prover |
|---|---|
| `getUserRegistrationProver` | `getUserRegistrationProver` (verify — likely unchanged) |
| `getCreateReceiverClaimableUtxoFromEncryptedBalanceProver` | `getETAIntoStealthPoolNoteCreatorProver` |
| `getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver` | `getClaimReceiverClaimableUtxoIntoEncryptedBalanceProver` (retained v4 spelling) |

## 6. File-by-file changes

### A. `apps/web/lib/umbra.ts` (392 lines — core)
1. **Imports** (lines 15–40): split into the subpaths from §4; swap function names per §5;
   move prover imports from `web-zk-prover` → `@umbra-privacy/sdk/zk-prover`.
2. **`registerSubjectOnUmbra`** (144): `getUserRegistrationFunction` now from `/registration`;
   call shape `({ confidential, anonymous })` appears unchanged. Verify return = signatures[].
3. **`depositTreasuryToEncryptedAccount`** (208): swap to `getATAIntoETADirectDepositorFunction`.
   ⚠️ **OPEN Q (§8.1):** confirm a treasury signer can deposit into a *different* subject's ETA
   (v4 sig was `(destEta, mint, amount)`; v5 quickstart shows `(signer.address, mint, amount)`,
   which may be self-deposit only). Not on the demo critical path, but required for the Dodo
   top-up webhook to keep working.
4. **`getEncryptedBalance`** (237): name unchanged; only the import subpath (`/query`) changes.
5. **`createReceiverClaimableUtxo`** (276 — THE failing path): use
   `getETAIntoReceiverBurnableStealthPoolNoteCreatorFunction` + prover
   `getETAIntoStealthPoolNoteCreatorProver`. Call args `{ amount, destinationAddress, mint }`
   appear preserved. Verify return field names (`queueSignature`, `callbackSignature`,
   `callbackStatus`, `createProofAccountSignature`) — see §7.
6. **`scanReceiverClaimableUtxos`** (315): `getBurnableStealthPoolNoteScannerFunction` is now
   **zero-arg** (`scan()`), managing its cursor internally via `client.utxoDataStore`. Result
   keys change from `{ received, selfBurnable, nextScanStartIndex }` to
   `{ etaToStealthPoolReceiverBurnable, ataToStealthPoolReceiverBurnable,
   etaToStealthPoolSelfBurnable, ataToStealthPoolSelfBurnable, scannedTrees }`.
   → map `received` ⇒ `etaToStealthPoolReceiverBurnable`. The DB `nextScanStartIndex` cursor
   becomes vestigial (see §8.2).
7. **`claimReceiverClaimableUtxos`** (351): rename to burn semantics —
   `getReceiverBurnableStealthPoolNoteIntoETABurnerFunction`; relayer adapter keys rename
   `submitClaim → submitBurn`, `pollClaimStatus → pollBurnStatus` (the underlying
   `relayer.submitClaim` / `relayer.pollClaimStatus` methods keep their names — only the
   adapter object's keys change). Notes must be tagged `{ ...note, kind: "receiver-burnable" }`
   before passing to the burner. Return `{ batches: Map }` preserved.

### B. `apps/web/app/api/cron/claim-daemon/route.ts` (132 lines)
- Same scanner/burner/prover swaps as A.6–A.7.
- `scan(0n, 0n)` → `scan()`; read `etaToStealthPoolReceiverBurnable` instead of `received`.
- Tag notes with `kind` before `burn()`. Batch status check (`"completed"`) — verify enum holds.

### C. `apps/web/app/api/webhooks/dodo/route.ts`
- `assertU64` import from `@umbra-privacy/sdk/types` — verify still exported.
- Indirectly affected by the deposit-fn change (§6.A.3) if it calls the deposit helper.

## 7. Type/interface renames to expect (`@umbra-privacy/sdk/interfaces`)
v4 type names reference "Utxo"/"ClaimableUtxo"; v5 uses "StealthPoolNote"/"Burnable":
- `CreateUtxoFromEncryptedBalanceResult` → likely `…StealthPoolNote…Result`
- `ClaimUtxoIntoEncryptedBalanceResult` → likely `…BurnNote…Result`
- `ScannedUtxoData` → likely `…StealthPoolNote…` shape
- `IUmbraClient`, `IUmbraSigner`, `IUmbraRelayer`, `DepositResult` — verify retained.
→ Resolve exact names from the installed `dist/*.d.ts` during implementation (authoritative).

## 8. Open questions to confirm DURING implementation (not blockers)
1. **Cross-account deposit:** can the treasury deposit into another subject's ETA in v5?
   If not, the Dodo top-up flow needs rework (agent self-deposits, or a new helper). Demo
   does NOT depend on this (balances already exist).
2. **Scanner cursor:** v5's internal `client.utxoDataStore` in a stateless serverless daemon —
   default in-memory store rescans from 0 each tick. That matches today's "redundant prove is
   OK; relayer rejects double-spends" model, so likely fine. Confirm no store adapter is required
   for Node. The DB `nextScanStartIndex` column can be left unused (no schema change needed now).
3. **Exact return field names** on create/burn results (signatures used for Solscan links and
   the x402 payment envelope) — read from installed `.d.ts`.
4. **`snarkjs` version** compatible with `sdk@5.0.0-rc.6` (docs say required peer; pin what it wants).
5. **Build scripts:** `snarkjs`/`bigint-buffer` may need `pnpm approve-builds` (currently ignored).

## 9. Test plan (devnet, end-to-end)
1. `pnpm install` (with new pins) → `pnpm --filter web check-types` must pass (0 errors).
2. `pnpm dev:demo`; hit `http://localhost:3000/demo`, click `/headlines` (cheapest, 0.005).
   - Expect: `calling_merchant → payment_required → signing → settled → done`, Solscan link valid.
3. Verify on Solscan the queue + MPC callback txs landed.
4. Run the claim daemon path (merchant claim): `curl` the cron endpoint with `CRON_SECRET`,
   confirm the merchant's encrypted balance increases.
5. Full agent loop: `cd apps/demo-agent && pnpm start` → expect ~3 paid calls in ~80s.
6. Re-check `getEncryptedBalance` reads for agent + merchant on the dashboard.

## 10. Risk & rollback
- **Do this on an isolated branch** (e.g. `umbra-v5`), NOT main, so production stays on the
  currently-deployed code until v5 is verified on devnet. (User chose "plan only" for now; when
  executing, prefer branch isolation.)
- It is an **RC** (`5.0.0-rc.6`): API may shift before GA. Pin exact; re-verify on any bump.
- **Production note:** obscurapp.com is currently broken by the SAME cause. Shipping v5 there
  requires a redeploy. Sequence: verify on devnet locally → merge → redeploy → smoke-test prod.
- Rollback: `git checkout main` + restore `pnpm-lock.yaml`; v4 code + lockfile are untouched.
- Existing balances are safe regardless (no on-chain migration performed by us).

## 11. Effort estimate
- lib/umbra.ts rewrite: ~1–2h (mechanical renames + verify signatures from `.d.ts`).
- claim-daemon + webhook: ~0.5–1h.
- deps + type-check loop: ~0.5h.
- devnet e2e verification: ~0.5–1h (prove times ~5–30s/call).
- **Total ~3–4h**, dominated by signature verification and devnet round-trips.

## 12. Sources
- Install/version: https://sdk.umbraprivacy.com/sdk/installation (`@umbra-privacy/sdk@5.0.0-rc.6` + `snarkjs`)
- Quickstart flow: https://sdk.umbraprivacy.com/quickstart
- Migration mapping + backward-compat: https://sdk.umbraprivacy.com/migrations/v4-to-v5
- Docs index: https://sdk.umbraprivacy.com/llms.txt
- Devnet program ID confirmation: https://sdk.umbraprivacy.com/introduction
- Internal reference: `UMBRA-DEPS.md` §9 (upgrade guide, version pins)

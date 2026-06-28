# Obscura Frontend Revamp — End-to-End Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This is a large multi-surface plan — each Phase is itself a reviewable unit; run one Phase per worktree/branch and gate at the end of each.

**Goal:** Rebuild the entire Obscura web frontend — every screen, outer (marketing/docs/demo) and inner (authed agent + merchant app) — on a new neo-brutalism design system, with redesigned user flows and information architecture, and remove all hackathon/Frontier framing and all user-facing "Umbra" branding.

**Architecture:** Establish a single token-driven design system in Tailwind v4's `@theme` block plus a brand-new shared primitives layer (the app currently has none — every screen hardcodes inline hex). Then rebuild surfaces in dependency order: tokens/primitives → branding scrub → app shell + IA → flows → individual screens → docs/demo → cross-cutting QA. Keep all data-fetching hooks and API routes untouched; this is a presentation-and-flow rebuild, not a backend change.

**Tech Stack:** Next.js 16 (App Router), TypeScript, **Tailwind CSS v4** (tokens in `app/globals.css` `@theme` — there is NO `tailwind.config.js`), React Query v5, SIWS auth, `next/font`. No shadcn (not installed; we build our own primitives). lucide-react may be added for icons.

## Global Constraints

- **Theme = neo-brutalism.** Palette (exact hex): Paper `#F2F1E8`, White `#FFFFFF`, Ink `#0B0B0B`, Hazard `#FFD400`, Signal `#FF3B2F`, Confidential mint `#12E29B`, Muted `#6B6B61`. Borders `3px solid #0B0B0B` (thin variant `2px`). Hard offset shadow `7px 7px 0 #0B0B0B` (small `4px 4px 0`). Border-radius `0` everywhere. Flat fills only — no gradients, no soft/blurred shadows.
- **Typography:** load proper neo-brutalist faces via `next/font` (self-hosted, no CSP issue). Display = **Archivo Black** (weight 900, uppercase, tight tracking). Body = **Archivo**. Data/labels/code = **JetBrains Mono**. Drop the Geist fonts.
- **Code style:** NO comments in new/rewritten frontend code — clean, simple, self-documenting. Match existing structural patterns but do not add explanatory comments. No dead code.
- **Single light theme.** The app is currently dark-only; the new ground is light (Paper). Drop the `color-scheme: dark` assumption. Do NOT build a dark/light toggle in this revamp (parked).
- **Branding:** Remove ALL Frontier/hackathon framing. Remove ALL user-facing "Umbra" mentions (marketing, landing, AND docs prose) → replace with generic terms: "the mixer", "private/encrypted balances", "Obscura's confidential rail", "the privacy layer". **PARKED (do NOT touch):** the `umbra-mixer-v1` wire-protocol scheme string — it is verified across both SDKs + on-chain; renaming it is a separate code/protocol change the user will greenlight later. Docs reference it as an opaque scheme value, unbranded.
- **Do NOT change** any file under `app/api/`, `hooks/`, `lib/` (except `globals.css`, `layout.tsx`, `providers.tsx` for theme/font wiring). No backend, schema, or data-contract changes.
- **Accessibility (non-negotiable, every screen):** real `<button>`/`<a>` (never `<div onClick>`); visible focus ring (`focus-visible` outline in Signal); hit targets ≥44px; loading/empty/error states for every data view; `prefers-reduced-motion` respected; WCAG AA contrast; form fields have labels + correct `type` + `autocomplete`; copy is concise + active voice.
- **Verification:** every Phase ends by running the app (`/run` or `pnpm --filter web dev`) and visually confirming at 375px / 768px / 1280px, plus `pnpm --filter web typecheck` and `pnpm --filter web test` green. No Phase is "done" on assertion alone.
- **Commits:** frequent, conventional commits, NO Claude attribution (user rule). Branch per Phase off `dev`.

---

## Locked user journey & auth flow (authoritative — drives Phases 2/3/4)

- **Landing** = the approved neo-brutalism theme demo (editorial redaction-ledger). It is **ported as-is**, not re-UX'd. Only CTA change: the single action is **`Connect wallet`** (top bar + hero). When the visitor is already signed in, that button becomes **`Go to dashboard →`**.
- **One entry point everywhere: `Connect wallet`.** No email, no password, no separate "Sign in"; the wallet adapter handles wallet choice. Click → wallet connects → user signs a **SIWS message** (signature only, no gas).
- **Branch on the backend role lookup for that wallet:**
  - **No role yet (brand-new account)** → show the **role question exactly once — Agent OR Merchant only** (NO "both" option at pick time) → provision → route into that dashboard. "Both" is granted later via the upgrade path, exactly as the product does today.
  - **Has a role (returning user)** → route **straight to their dashboard. No role question, no popup, ever.** "Both" users land on their **last-used side** (remembered).
- **The role question is a one-time gate for new accounts only.** A returning user only ever sees a setup prompt via the explicit **"Add merchant"/"Add agent" upgrade** in the menu, which asks the role question *for the new side only*.
- This **supersedes the wireframe's tab-02 "sign-in modal"** (obsolete — there is no wallet-picker screen of our own).

---

## File Structure (what gets created / restructured)

**New shared layer (created in Phase 0):**
- `apps/web/components/ui/` gains a real primitives library: `button.tsx`, `card.tsx`, `input.tsx`, `field.tsx` (label+input+error), `badge.tsx` (status pill), `modal.tsx`, `confirm-dialog.tsx`, `data-table.tsx` (responsive table→cards), `pagination.tsx`, `skeleton.tsx`, `empty-state.tsx`, `error-state.tsx`, `copy-button.tsx`, `code-block.tsx`, `stamp.tsx`. Existing `sparkline.tsx`, `section-marker.tsx`, `stat-cell.tsx` are restyled in place.
- `apps/web/app/globals.css` — the `@theme` token block + base layer + motion keyframes (the single highest-leverage file).
- `brand.md` at repo root — documents the locked palette/type/voice.

**Restructured (rebuilt against primitives):** every file under `app/`, `components/dashboard/`, `components/merchants/`, `components/marketing/`, `components/agents/`, `components/onboarding/`, `components/docs/`, plus the two demo apps `apps/demo-agent`, `apps/demo-merchant-news`.

**Untouched:** `app/api/**`, `hooks/**`, `lib/**` (except the three theme-wiring files), `types/**`, `tests/**` (except added UI tests).

---

## Phase 0 — Design System Foundation

**Goal:** A token system + shared primitives library that every later phase consumes, so the redesign is consistent by construction instead of re-hardcoded per screen.

**Files:**
- Modify: `apps/web/app/globals.css` (the `@theme` block, lines ~3–21, and motion section ~61–176)
- Modify: `apps/web/app/layout.tsx` (fonts, metadata, drop dark-only)
- Create: `apps/web/components/ui/{button,card,input,field,badge,modal,confirm-dialog,data-table,pagination,skeleton,empty-state,error-state,copy-button,code-block,stamp}.tsx`
- Create: `brand.md` (repo root)
- Test: `apps/web/tests/ui/primitives.test.tsx`

**Tasks:**

- [ ] **0.1 — Replace the `@theme` token block** in `globals.css`. Tailwind v4 generates utilities from these. Use exactly:
  ```css
  @theme {
    --color-paper: #F2F1E8;
    --color-surface: #FFFFFF;
    --color-ink: #0B0B0B;
    --color-hazard: #FFD400;
    --color-signal: #FF3B2F;
    --color-confidential: #12E29B;
    --color-muted: #6B6B61;
    /* semantic aliases so component code reads intent, not raw color */
    --color-background: #F2F1E8;
    --color-foreground: #0B0B0B;
    --color-border: #0B0B0B;
    --color-accent: #FF3B2F;

    --shadow-brut: 7px 7px 0 #0B0B0B;
    --shadow-brut-sm: 4px 4px 0 #0B0B0B;
    --radius: 0px;

    --font-display: var(--font-archivo-black), "Arial Black", system-ui, sans-serif;
    --font-sans: var(--font-archivo), system-ui, sans-serif;
    --font-mono: var(--font-jetbrains-mono), ui-monospace, "SF Mono", Menlo, monospace;
  }
  ```
  Set `body { background: var(--color-paper); color: var(--color-ink); }`. Remove `color-scheme: dark`, the `.bg-noise` texture, and `.text-emerald-gradient`. Keep `prefers-reduced-motion` guards; recolor any keyframes that referenced the old `#e63946`/emerald.
- [ ] **0.2 — Define base brutalist utility classes** in `globals.css` `@layer components`: `.brut-border` (`border: 3px solid var(--color-ink)`), `.brut-shadow` / `.brut-shadow-sm`, `.brut-press` (the translate-on-hover/active interaction from the demo, wrapped in `prefers-reduced-motion: no-preference`). These back the primitives.
- [ ] **0.3 — Build `Button`** (`components/ui/button.tsx`): variants `haz | signal | ink | surface | ghost`, sizes `sm | md`, props `as` (renders `<a>` or `<button>`), required visible focus ring (`focus-visible:outline-3 focus-visible:outline-signal`), min-height 44px, the press interaction. Real element always.
- [ ] **0.4 — Build `Card`, `Badge`, `Stamp`** — `Card` = surface + brut-border + brut-shadow; `Badge` = status pill mapping `active|paused|cancelled|pending|confirmed|failed|uncertain` to fills (confirmed→confidential, pending→hazard, failed→signal, uncertain→hazard+stripe, active→confidential, paused→muted). `Stamp` = the rotated bordered label from the demo.
- [ ] **0.5 — Build `Input` + `Field`** — `Field` wraps `<label htmlFor>` + `Input` + inline error text + helper text; brut-border; correct focus ring; supports `type`, `autocomplete`, `inputMode`, error string. This fixes the "no inline validation" problem app-wide.
- [ ] **0.6 — Build `Modal` + `ConfirmDialog`** — focus-trapped, Escape-to-close, backdrop click close, scroll-lock, visible close button on ALL viewports (fixes desktop-no-close-button bug), `prefers-reduced-motion`. `ConfirmDialog` is a typed wrapper (title, body, destructive flag, confirm/cancel labels) to replace every `window.confirm()`.
- [ ] **0.7 — Build `DataTable` + `Pagination`** — `DataTable` renders a bordered table on ≥768px and a **stacked card list** on mobile (fixes the column-reorder problem on every table screen); takes `columns`, `rows`, `renderCard`. `Pagination` = Prev / page-of-N / Next with a "first page" jump, hides correctly when empty (fixes the dead-pager bug).
- [ ] **0.8 — Build state primitives** — `Skeleton` (one shimmer style used everywhere — fixes inconsistent loaders), `EmptyState` (icon + headline + CTA), `ErrorState` (message + retry action), `CopyButton` (copies + toast feedback — fixes silent copy), `CodeBlock` (mono, ink ground, hazard/mint syntax accents, horizontal scroll).
- [ ] **0.9 — Wire fonts** in `layout.tsx` via `next/font/google`: `Archivo_Black` → `--font-archivo-black`, `Archivo` → `--font-archivo`, `JetBrains_Mono` → `--font-jetbrains-mono`; apply the variables on `<html>`; remove the Geist imports. Update `<title>`/`<meta description>` to remove any Frontier framing. Set the new favicon/icon (`app/icon.svg`) to a brutalist mark.
- [ ] **0.10 — Write `brand.md`** documenting the locked palette, type roles, shadow/border rules, and voice (so `frontend-design-guidelines` treats it as source of truth on future work).
- [ ] **0.11 — Primitive tests** (`tests/ui/primitives.test.tsx`): render `Button as="a"` → asserts `<a>` with focus styles; `Badge status="confirmed"` → confidential class; `ConfirmDialog` → Escape fires onCancel; `DataTable` → renders cards below md. Run `pnpm --filter web test` green.
- [ ] **0.12 — Commit** per primitive group; Phase gate: Storybook-less visual check by mounting a scratch `/style` route (temporary) showing every primitive in every state, screenshot at 3 widths, then delete the route.

**Acceptance:** tokens generate utilities; every primitive renders in all states; typecheck + tests green; no `#e63946`/emerald/zinc references remain in `globals.css`.

---

## Phase 1 — Branding Scrub (Frontier + Umbra)

**Goal:** Zero user-facing Frontier/hackathon framing and zero user-facing "Umbra" mentions, protocol string excepted. Low-risk, copy-only; land early so later phases build on clean copy.

**Files (exact, from the wiring scan):**
- Modify: `app/page.tsx:68` (hero eyebrow), `:585` (footer), `:89` `:304` `:394` `:440` `:444` (Umbra prose)
- Modify: `app/layout.tsx:19` (meta description Umbra mention)
- Modify: `app/demo/page.tsx:32` `:84`, `app/demo/demo-client.tsx:243`
- Modify: `app/(merchant)/merchants/page.tsx:90` `:185` `:318` `:661` `:810`
- Modify: `app/docs/layout.tsx:69` (footer)
- Modify: `app/docs/page.tsx:73`
- Modify: `app/docs/merchants/flow/page.mdx:96-97` ("hackathon scope" → remove)
- Modify (Umbra prose, keep `umbra-mixer-v1` literal): `app/docs/agents/{advanced,quickstart,errors,reference,flow}/page.mdx`, `app/docs/merchants/{receipts,install,deploy,quickstart,errors,pricing}/page.mdx`
- Test: `apps/web/tests/branding.test.ts`

**Tasks:**

- [ ] **1.1 — Write a failing guard test** (`tests/branding.test.ts`): walk `app/` + `components/`, read all `.tsx/.ts/.mdx`, assert NONE contain (case-insensitive) `frontier`, `hackathon`, or `umbra` **except** the allowed literal `umbra-mixer-v1` and any `import ... @umbra-privacy/*` lines and identifiers `umbraStatus`/`etaAddress` in non-copy code. Run → it FAILS listing today's hits.
- [ ] **1.2 — Remove Frontier/hackathon framing:** delete the `Frontier 2026 · Umbra Privacy track` eyebrow (replace with a product eyebrow, e.g. `Confidential payments · live on devnet`); replace all four `built with umbra · solana frontier 2026` footers with `obscurapp.com · built on Solana`; delete the "hackathon scope / post-hackathon" sentence in `docs/merchants/flow`.
- [ ] **1.3 — Scrub Umbra from prose:** marketing/landing/merchant-landing → "Umbra mixer commitment tree" → "the mixer commitment tree"; "encrypted Umbra balance" → "encrypted balance"; "custodied Umbra balance/ETA" → "custodied encrypted balance"; stack item `["umbra","encrypted balances + mixer"]` → fold into an Obscura-owned line (e.g. `["mixer","encrypted balances + commitments"]`) or drop the row. Docs prose: same generic substitutions, but leave the `umbra-mixer-v1` code/scheme tokens and `@umbra-privacy/*` imports verbatim.
- [ ] **1.4 — Fix stale version copy** while here: FAQ "custodial in v1" / "v2 migrates" → "custodial in beta" / "a later version" (matches current positioning).
- [ ] **1.5 — Run the guard test → PASS.** Typecheck. Commit.

**Acceptance:** `tests/branding.test.ts` green; manual read of landing + merchant landing + one docs page confirms natural copy (no awkward holes where "Umbra" was).

---

## Phase 2 — Outer: Marketing & Landing

**Goal:** Port the approved neo-brutalism landing into the real app and rebuild the merchant landing to match.

**Files:** Modify `app/page.tsx`, `app/(merchant)/merchants/page.tsx`; rebuild `components/marketing/{cta-link,nav,footer,logo}.tsx` and `components/marketing/landing/*`; restyle `components/ui/{sparkline,section-marker,stat-cell}.tsx`.

**Tasks:**
- [ ] **2.1 — Port the demo landing** (the approved artifact) into `app/page.tsx` using the new primitives + tokens: TopBar, Hero with the interactive **PUBLIC x402 ↔ OBSCURA redaction ledger** (port the toggle + redaction-bar interaction; respect reduced-motion), Numbers, Two SDKs, Stack, FAQ, CTA, Footer. Replace inline hex with token utilities. Keep the real figures/copy (post-Phase-1 scrubbed). **Single CTA = `Connect wallet`**, which renders as **`Go to dashboard →`** when a session exists (read session state in the TopBar). No "Sign in" / wallet-picker UI of our own.
- [ ] **2.2 — Build the redaction ledger as a real component** `components/marketing/redaction-ledger.tsx` (client component) so it can be reused on the merchant landing.
- [ ] **2.3 — Rebuild merchant landing** `merchants/page.tsx` in the new theme: earnings pitch, steps, economics, FAQ — using `Card`/`Button`/`DataTable`. Migrate its copy (already scrubbed in Phase 1).
- [ ] **2.4 — Restyle `Sparkline`** for the new palette (ink stroke, hazard/mint area fill, emphasized endpoint dot) — used across marketing + dashboards.
- [ ] **2.5 — Shared marketing `Nav`/`Footer`** components actually used (today `page.tsx` inlines them); wire `nav.tsx`/`footer.tsx` and consume on both landing pages.
- [ ] **2.6 — Verify** at 3 widths; the redaction toggle works via keyboard; CTAs route correctly. Commit.

**Acceptance:** both landing pages fully neo-brutalist, no inline hex, redaction hero interactive + accessible.

---

## Phase 3 — App Shell & Information Architecture

**Goal:** Rebuild the chrome that wraps every inner screen and fix the IA/role-model problems. This unblocks all inner-screen phases.

**Files:** `components/dashboard/{app-shell,dashboard-shell,dashboard-top-bar,agents-sidebar,role-switcher,command-palette,kbd}.tsx`; `components/merchants/{merchant-app-shell,merchant-sidebar}.tsx`; new `app/(user)/layout.tsx`, `app/(merchant)/layout.tsx`.

**IA decisions to implement:**
- **Unified shell:** extract one `AppShell` primitive (sidebar + topbar + content, mobile drawer) shared by both agent and merchant sides, parameterized by nav config — removes the two divergent shells and their drift.
- **Persistent role indicator:** the top bar always shows the current side (Agent / Merchant) as a labeled, bordered segment, not just the easily-missed switcher (fixes "no role indicator" + "switcher scrolls off"). Role switch shows a loading state on the destination.
- **Mobile nav:** convert the drawer to also expose a bottom-tab bar on `<768px` for the top 3–4 destinations (fixes the tablet in-between + drawer-only navigation).
- **⌘K command palette:** keep, restyle, and extend to docs (Phase 8 wires docs entries).

**Tasks:**
- [ ] **3.1 — Build the shared `AppShell`** (move to `components/ui/app-shell.tsx`) taking `nav: NavGroup[]`, `topBar` slots, `footerSlot`; brut sidebar, sticky topbar, mobile drawer + backdrop, focus management on open/close.
- [ ] **3.2 — Build `nav` configs** for agent and merchant in their layouts; convert `(user)` and `(merchant)` route groups to real `layout.tsx` files that mount `AppShell` (today there are none — shells are mounted per-shell-component).
- [ ] **3.3 — Rebuild `dashboard-top-bar`** with the persistent role chip, identity, ⌘K, sign-out; `role-switcher` restyled as a segmented brut control with destination loading state.
- [ ] **3.4 — Rebuild `agents-sidebar` / `merchant-sidebar`** on the new nav; add status dots on rows; remove the dead "Coming soon" item (or gate behind a real `disabled` Badge).
- [ ] **3.5 — Add mobile bottom-tab bar** component, shown `<768px`.
- [ ] **3.6 — Verify** role switching both directions, keyboard nav (Tab/J/K/⌘K), drawer + bottom-tab on mobile. Commit.

**Acceptance:** one shell powers both sides; current role always visible; mobile nav works; no legacy shell colors remain.

---

## Phase 4 — Auth Entry & One-Time Onboarding

**Goal:** Implement the locked auth flow — single `Connect wallet` entry, role question once for new accounts, returning users routed straight to their dashboard with no prompt.

**Files:** `app/onboarding/page.tsx`, `onboarding-shell.tsx`, `components/onboarding/role-card.tsx`; the `Connect wallet` control (`components/auth/sign-in-button.tsx` / `wallet-button.tsx`) and the topbar that consumes it; the route-guard logic that decides onboarding-vs-dashboard (`onboarding-shell.tsx` + the session hook in `lib/session.ts` — read-only, no API change).

**Tasks:**
- [ ] **4.1 — Single `Connect wallet` control:** restyle the auth button; on click → wallet connect → SIWS sign (existing `useSiwsLogin`). On the landing/topbar, render `Go to dashboard →` instead when a session already exists. No wallet-picker UI of our own (adapter handles it).
- [ ] **4.2 — Route guard (the core of this phase):** after sign-in, branch on the backend role lookup. **No role → `/onboarding`** (role question). **Has role → `router.replace` straight to their dashboard** (agent → `/dashboard`, merchant → `/merchants/dashboard`, both → last-used side from `LAST_ROLE_KEY`). A returning user must NEVER see `/onboarding`; if they hit it directly with a role already set, redirect them out silently.
- [ ] **4.3 — Two `RoleCard`s — Agent OR Merchant only** (NO "both" card) in the new theme. Selecting a card provisions that single role and routes directly into its dashboard (one tap; reversible via the upgrade path). "Both" is never offered at first pick — it is acquired later via the upgrade path (4.5), as today.
- [ ] **4.4 — Last-role memory:** set `LAST_ROLE_KEY` on entry so a user who later holds both sides (via upgrade) returns to their last-used side; one-time toast after upgrade: "Switch sides anytime from the top bar."
- [ ] **4.5 — Upgrade path:** the menu's "Add merchant" / "Add agent" action routes to the role question **for the missing side only** (`?upgrade=<role>`), provisions it, returns to the relevant dashboard. This is the only setup prompt a returning user can reach.
- [ ] **4.6 — States:** real loading/empty/error via primitives; remove the dummy aria-hidden skeleton dead-end.
- [ ] **4.7 — Verify:** (a) brand-new wallet → role question → each of 3 paths lands correctly; (b) returning agent/merchant/both → straight to dashboard, NO role question; (c) signed-in visit to landing shows `Go to dashboard`; (d) upgrade path adds the second role. Commit.

**Acceptance:** new accounts see the role question exactly once; returning users are never prompted; landing reflects session state; upgrade path works; no dead-end skeleton.

---

## Phase 5 — Agent (Inner) Screens + Flow Fixes

**Goal:** Rebuild the agent dashboard, detail, full-page, and spends screens in the new theme AND fix the broken/incomplete agent flows.

**Files:** `app/(user)/dashboard/page.tsx`, `components/dashboard/{agent-detail-panel,empty-detail-panel,recent-spends-list,create-agent-modal,reveal-api-key-card}.tsx`, `app/(user)/agents/[id]/page.tsx`, `components/agents/agent-detail.tsx`, `app/(user)/agents/[id]/spends/{page,agent-spends-shell}.tsx`.

**Critical flow fixes (from audit):**
- [ ] **5.1 — Build the agent funding UI** (the known stub, the #1 usability blocker): a `DepositAddressCard` showing the agent's deposit address as copyable text + QR (generate QR client-side, no external call), with "send USDC on Solana to this address" guidance and a live "balance updates automatically after deposit" hint wired to the existing balance query. Replaces the removed Dodo fund action. *(Backend deposit-sweep already exists; this is UI over the existing address + balance hook.)*
- [ ] **5.2 — API-key recovery affordance:** `reveal-api-key-card` keeps "shown once" but adds explicit "store this now" guidance + a "lost it? rotate key" path (link to a rotate action if the keys API supports DELETE+create; if not, a clear "revoke & create new" flow using existing key endpoints). No plaintext re-display.
- [ ] **5.3 — Cap is read-only (backend-confirmed).** The backend enforces the monthly cap (`budgets.capUsdg`, atomic `debitCap`) but has NO mutation route — `capUsdg` is written once at creation and `/api/agents/[id]` is GET-only. So display the cap clearly as read-only; do NOT add an "Edit cap" control. (If editable caps are wanted later, that's a separate backend change — out of scope here.)
- [ ] **5.4 — Rebuild tables** with `DataTable` (mobile cards, no column reorder); spends pager via `Pagination` with first-page jump + total count if the API returns one.
- [ ] **5.5 — Consistent states:** sidebar balance shows `Skeleton` while loading (not stale value); status dot on sidebar rows reflects paused/cancelled (not just a bottom banner); `EmptyState`/`ErrorState` everywhere.
- [ ] **5.6 — Create-agent modal** in new theme: preset buttons with a "recommended" hint, inline numeric validation via `Field`, a one-line "what happens at the cap" with docs link.
- [ ] **5.7 — Preserve agent selection** across the full-page ↔ dashboard ↔ spends nav (carry `?agent=id`); copy-address uses `CopyButton` with toast.
- [ ] **5.8 — Verify** the full agent lifecycle on devnet UI: create → reveal key → see deposit address → (deposit) → balance updates → spends list. Commit.

**Acceptance:** agent can be funded from the UI; no ephemeral-key dead-end; tables usable on mobile; lifecycle has no missing states.

---

## Phase 6 — Merchant (Inner) Screens + Flow Fixes

**Goal:** Rebuild all merchant screens, kill the legacy zinc/emerald theme, replace fake data and unsafe destructive actions.

**Files:** `merchant-dashboard-shell`, `merchant-payments-shell`, `merchant-apis-shell`, `merchant-cashout-shell`, `merchant-settings-shell` + `components/merchants/{merchant-stats-strip,recent-payments-list,payout-wallet-card,cashout-panel,payout-destination-card,payout-history-list,api-edit-modal,reveal-merchant-key-card,quickstart-snippet-card,missing-merchant-state}.tsx`.

**Tasks:**
- [ ] **6.1 — Migrate the 5 legacy screens** (`payments`, `apis`, `settings` shells especially) off `zinc-*`/`emerald-*` Tailwind classes to tokens + primitives. This is both the reskin and the consistency fix flagged in the audit.
- [ ] **6.2 — Real sparkline data:** replace `merchant-stats-strip` `PLACEHOLDER_*` arrays. Either (a) derive a real time-series from the existing transactions query (group by day, client-side) — preferred, no backend change — or (b) if the payload truly lacks timestamps to bucket, remove the sparklines rather than show fake trends. Pick (a) if `transactions` rows carry `createdAt` (they do).
- [ ] **6.3 — Confirmation modals:** replace every `window.confirm()` (delete API, revoke key) and the no-confirm cash-out / payout-wallet-save with `ConfirmDialog`; destructive variant for delete/revoke.
- [ ] **6.4 — Payout-wallet UX:** validate the Solana address client-side on input (base58 + length) with inline error via `Field`; show an upfront locked/warning banner on the cashout panel when no payout wallet is set (not only on interaction); confirm address on save.
- [ ] **6.5 — API management:** add an inline status **toggle** (active/paused) instead of edit-only; clarify "display-only price" with a `Badge`/callout so merchants don't think Obscura enforces it; show which registered API a payment maps to where possible.
- [ ] **6.6 — Cash-out clarity:** explain the whole-USDC constraint inline; add tooltips/links for the `uncertain` ("under review") status; surface a retry affordance for `failed` payouts (re-attempt via existing cashout endpoint).
- [ ] **6.7 — Dashboard IA:** add a primary CTA to register the first API and move the quickstart snippet above the fold for new merchants (empty-state-driven); show payout provisioning state prominently.
- [ ] **6.8 — `missing-merchant-state`** gets a clear explanation + a back/home escape in addition to "register as merchant".
- [ ] **6.9 — Verify** merchant lifecycle: onboard → register API → (receive payment) → dashboard stats real → set payout wallet → cash out → history. Commit.

**Acceptance:** zero zinc/emerald left; no fake sparklines; no `window.confirm`; payout flow validated end-to-end on devnet UI.

---

## Phase 7 — Demo & Demo Apps

**Goal:** Rebuild the public live demo and the two example apps in-theme, with a clear next-step CTA.

**Files:** `app/demo/page.tsx`, `app/demo/demo-client.tsx`; `apps/demo-agent/*`, `apps/demo-merchant-news/*` (any UI/landing they expose).

**Tasks:**
- [ ] **7.1 — Rebuild `/demo`** in the new theme: the 3 trigger buttons as brut `Button`s with clear disabled state, the live log console as an ink `CodeBlock`-style panel, the recent-runs side panel with an explanation of what it shows (and what the anonymized IDs mean).
- [ ] **7.2 — Humanize the log copy** (developer phases → a short human label per step) while keeping the technical detail available.
- [ ] **7.3 — Add a post-run CTA** ("Ship your own agent →" / "Read the docs →") — currently a dead-end after a run.
- [ ] **7.4 — SSE resilience:** show a clear "stream interrupted — retry" `ErrorState` with a reconnect button; "demo offline" banner links to enable instructions.
- [ ] **7.5 — Reskin the two demo apps' UI** to match (they're referenced in marketing; keep them coherent). Scrub any Umbra/Frontier copy there too (extend Phase-1 guard to `apps/demo-*`).
- [ ] **7.6 — Verify** a full demo run + the CTA + reconnect path. Commit.

**Acceptance:** demo is in-theme, explains itself, never dead-ends; demo apps coherent and scrubbed.

---

## Phase 8 — Docs

**Goal:** Reskin the full docs tree and improve docs IA (search, TOC), with scrubbed copy.

**Files:** `app/docs/layout.tsx`, `components/docs/{docs-sidebar,doc-article,doc-table,code-block,callout}.tsx`, the MDX tree (styling/components only — prose scrubbed in Phase 1).

**Tasks:**
- [ ] **8.1 — Reskin docs chrome** (`layout`, `docs-sidebar`, `doc-article`, `callout`, `code-block`, `doc-table`) to the new theme; brut sidebar with active indicator; mobile nav remembers open state.
- [ ] **8.2 — Docs search:** wire ⌘K (reuse the command palette) to jump across docs pages (static index of titles/sections — no backend).
- [ ] **8.3 — In-page TOC** for long MDX pages (auto from headings) with scroll-spy (reduced-motion safe).
- [ ] **8.4 — Resolve "soon" stubs:** either ship the page or label it with an honest `Badge` (no vague "soon").
- [ ] **8.5 — Verify** docs render, code blocks scroll horizontally (no body overflow), search + TOC work, mobile nav. Commit.

**Acceptance:** docs fully in-theme; searchable; long pages navigable; no Umbra/Frontier prose (Phase-1 guard still green).

---

## Phase 9 — Cross-Cutting Polish & QA

**Goal:** Unify the remaining cross-cutting concerns and do a full-app verification pass.

**Tasks:**
- [ ] **9.1 — State audit:** grep every data view; confirm all use the shared `Skeleton`/`EmptyState`/`ErrorState` — no bespoke loaders left.
- [ ] **9.2 — Responsive pass:** every screen at 375/768/1280; confirm no horizontal body scroll, all tables use `DataTable` cards on mobile, modals have close buttons everywhere.
- [ ] **9.3 — A11y pass:** keyboard-traverse every flow (Tab order, Enter/Space, Escape); visible focus rings; `aria-label` on icon buttons; AA contrast check on Paper/Ink/Hazard/Signal/Mint combos (Hazard text on Paper FAILS AA — enforce Hazard only as a *fill behind ink*, never as text color; add a lint note in `brand.md`).
- [ ] **9.4 — Reduced-motion:** confirm the redaction toggle, press interactions, page reveals all no-op under `prefers-reduced-motion: reduce`.
- [ ] **9.5 — Dead-code sweep:** remove unused old marketing/landing subcomponents, the temporary `/style` route, the `.bg-noise`/emerald-gradient remnants.
- [ ] **9.6 — Full green:** `pnpm --filter web typecheck`, `pnpm --filter web test`, build (`pnpm --filter web build`) all pass. Final commit + PR `dev`.

**Acceptance:** typecheck + tests + build green; manual QA checklist (the frontend-design-guidelines final checklist) signed off across all surfaces.

---

## Parked / Out of scope (explicit)
- Renaming the `umbra-mixer-v1` wire-protocol scheme (cross-SDK + on-chain + republish) — user greenlights later.
- Dark/light theme toggle (single light theme for now).
- Any backend/API/schema/hook changes; the cron-wiring + infra provisioning (separate track).
- New backend routes (e.g. a cap-PATCH route) — if a fix needs one, mark BLOCKED, don't invent it.

## Execution model & branching
- **Branch:** all work on `redesign/frontend` off `dev`.
- **Autonomous fan-out:** execute phases without per-phase user gating. Fan out parallel subagents for independent work (per-primitive, per-screen), and run a dedicated **code-quality review agent** over each phase's output before moving on (checks: token usage not hardcoded hex, a11y non-negotiables, no comments, simple/clean code, no dead code, typecheck/test green).
- **Order:** Phase 0 → 1 (independent, alongside 0) → 3 (shell, blocks inner) → 2 (outer, parallel to 3) → 4 → 5 → 6 → 7 → 8 → 9.

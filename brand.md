# Obscura Brand

Neo-brutalism — "redacted classified ledger." Hard ink borders, hard offset shadows, zero radius, flat fills, no gradients, no soft/blurred shadows. Single light theme.

## Palette (exact hex)

| Token | Hex | Use |
| --- | --- | --- |
| Paper | `#F2F1E8` | Page background |
| Surface | `#FFFFFF` | Card / panel fills |
| Ink | `#0B0B0B` | Text, borders, shadows |
| Hazard | `#FFD400` | Highlight fills, pending status — **fill behind ink only, never as text color** (fails AA on Paper) |
| Signal | `#FF3B2F` | Primary accent, destructive, focus ring, errors |
| Confidential | `#12E29B` | Confirmed / active / private-balance status |
| Muted | `#6B6B61` | Secondary text |

Tailwind v4 tokens live in `apps/web/app/globals.css` `@theme` (no `tailwind.config.js`). Semantic aliases: `background`→Paper, `foreground`/`border`→Ink, `accent`→Signal.

## Borders & shadows

- Border: `3px solid Ink` (`.brut-border`); thin variant `2px` (`.brut-border-thin`).
- Shadow: `7px 7px 0 Ink` (`.brut-shadow`); small `4px 4px 0 Ink` (`.brut-shadow-sm`). No blur, ever.
- Radius: `0` everywhere.
- Press interaction: `.brut-press` (translate + shadow shift on hover/active), guarded by `prefers-reduced-motion`.

## Typography

- Display: **Archivo Black** (`--font-display`) — uppercase, tight tracking, headings/labels.
- Body: **Archivo** (`--font-sans`).
- Data / labels / code: **JetBrains Mono** (`--font-mono`).

Loaded via `next/font/google` in `app/layout.tsx` (self-hosted, CSP-safe). No Geist.

## Voice

Concise, active, technical-but-plain. Lowercase or sentence-case body; uppercase for display/labels. No hype. Describe privacy factually ("the amount and the agent↔merchant link stay private"), never overstate anonymity.

## Accessibility rules

- Real `<button>`/`<a>` only; visible Signal focus ring; hit targets ≥44px.
- WCAG AA contrast. **Hazard is a fill behind Ink, never a text color on Paper.**
- Every data view has loading / empty / error states. Respect `prefers-reduced-motion`.

## Primitives

`apps/web/components/ui/` — `button`, `card`, `badge`, `stamp`, `input`, `field`, `modal`, `confirm-dialog`, `data-table`, `pagination`, `skeleton`, `empty-state`, `error-state`, `copy-button`, `code-block`. Consume these instead of hardcoding hex.

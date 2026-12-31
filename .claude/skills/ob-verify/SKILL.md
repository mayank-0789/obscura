---
name: ob-verify
description: Prove the vault journey and privacy checks twice on the exact task commit.
---

**Not usable yet.** The journey here belongs to an app that doesn't exist. Until it drives `apps/app`, prove a change this way and record each step with `tools/workflow/bin/wf`:

1. Run the new tests on the base commit and see them fail for the intended reason.
2. Run all tests from a clean clone of HEAD, twice.
3. Drive the running app (`pnpm run app`). After wallet or room changes use the real extensions.

The rest describes the runner for when it's switched on.

From a clean task root with Playwright, Chromium and a populated offline pnpm store, run the committed journey on both versions.

```sh
v=.claude/skills/ob-verify/run.sh
"$v" baseline OB-123 lock apps/vault/dist
tools/workflow/bin/wf pass OB-123 1 -- "$v" verify OB-123 lock apps/vault/dist
```

The runner exports the merge base with origin/main (local main if offline without that ref) or task HEAD. Use the same repo-relative app path twice. Static files come from the export. For dist, pnpm installs frozen dependencies offline without install scripts and builds the project and its workspace dependencies. Cache dependencies first. The bundled fixture cannot earn proof.

Use the same headers.json for hosting and tests. Follow fixture/headers.json for common headers, worker CSP under /nimbus/ and document CSP elsewhere. Header drift fails. Lane A uses a loopback server and a fresh simulated Wallet Standard signer. It cannot send transactions.

- PASS (0) requires two healthy verification runs against a matching baseline. Baseline recording alone earns no pass.
- REGRESSION (1) means stable failure. Only a missing journey may fail on the baseline. Safety failures block recording.
- FLAKY (3) means the runs disagree. NO BASELINE (4) requires a matching task, merge base, app and journey.
- Setup or capture failure (2) and exploratory work (5) provide no proof. See [exceptions](../../../tools/workflow/rules.md).

Review both bundles under `$(git rev-parse --git-common-dir)/ob-workflow/tasks/OB-123/verify/`. Inspect screenshots before sharing. Text scans cannot read pixels or QR codes.

Add `journeys/<name>.mjs` exporting `async function run(page, ctx)`. Start at the generated fragment, use visible controls and `ctx.seed`, assert results and call `await ctx.screenshot()` for intermediate proof. Finish locked. The runner captures the final view.

Isolation, CSP, Trusted Types, page errors and third-party traffic are checked. Console output, cookies, Web Storage, Cache Storage, origin-private files, window names, history state, WebRTC, WebTransport and service workers fail. The runner scans requests, IndexedDB, locked DOM and evidence for planted secrets and eight-byte fragments. Test real extensions and hosting separately. Lane B is unavailable. See [mainnet](../../../tools/workflow/playbooks/mainnet.md).

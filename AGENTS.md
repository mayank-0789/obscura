# Obscura

Obscura is a strictly non-custodial web app for private USDC payments on Solana.
Work for the operator on one approved build-plan task (`OB-<number>`).
Follow the [workflow map](tools/workflow/README.md).

## Money and custody

- Only the user’s device or self-hosted runtime can authorise a payment.
- No Obscura server, job, log or store may hold, derive or use a key that moves user funds or start a user payment.
- Treat unlock signatures, one-time keys and bearer links as spending authority.
- Keep merchant signing and agent wallets self-hosted.
- Never pool balances, skim funds in transit or let a hosted service approve a spend.
- Run reclaim on the sender’s device.
- Obscura must never block withdrawals. Preserve an exit through outages, flags, relay failure and upgrades.
- Explain upstream limits from relayers, guardians and governance.
- Never route around a screening refusal.
- Use Umbra v3 for production and simulated rails for routine tests.
- Use V2 only for balance recovery and withdrawal.
- Verify SDK capabilities and live policy. Separate assumptions from measured behaviour.
- Parse exact decimal strings into `bigint` base units per allowlisted mint.
- Validate network, address, amount and cap.
- Confirm the full resolved recipient, token, amount, fees and net effect in the vault before signing.
- Save the intent before proving. Durably mark it Pending before broadcast.
- Make money APIs idempotent and state transitions atomic.
- Retry only after proof that the first try can't land any more and a fresh history read covering that moment shows it didn't.
- Count pending spends against budgets. Never repay while pending. The one exception is a withdrawal to the wallet that signed in, and the merge it needs, after a warning and a yes.
- A second device reads history first and warns. Never promise that two devices can't both pay.
- Distinguish Untouched, Pending, Moved and Unknown. Never show Failed while payment might still land.
- A payer report can only start processing. Only a verified, successful, `finalized` payment can be Paid.

## Privacy and secrets

- Keep personal history on device.
- Never join identities, IPs or device IDs to wallets, amounts or payments.
- Limit merchant records to order needs.
- Keep opaque references in jobs, memos and events.
- Use the blind relay with end-to-end encryption. Never fall back silently to direct mode.
- Warn about IP exposure before direct mode.
- Require strict isolation, CSP and Trusted Types on money origins.
- Exclude third-party scripts, third-party telemetry and unsafe HTML.
- Keep unlock material in memory.
- Persist only authenticated ciphertext. Its key comes from the unlock secret and is never stored. Wrap any copy of that secret using a passkey PRF.
- Lock on wallet change or disconnect.
- Never put vault data in web storage.
- Keep credentials, seeds, unlock signatures, link and refund secrets out of source, fixtures, prompts, logs, errors, screenshots, commits and PRs.
- Never log addresses, transaction signatures, IPs, amounts or raw URLs.
- Say private or confidential. Never promise anonymity, untraceability or guaranteed withdrawal availability.
- Disclose public transfers, linkability, guardian access and what each service learns at the point of risk.

## Code and proof

- Pin exact versions within Node 26, pnpm 12 and Hono 4.13.x.
- Justify dependencies and review the lockfile and provenance.
- Define data shapes, ownership and transitions first.
- Brand distinct values. Use discriminated unions to exclude illegal states.
- Parse external input at the boundary.
- Avoid `any` casts, double casts, unexplained suppressions and swallowed errors.
- Fix the cause with the smallest correct change.
- Search for existing helpers first. Keep each rule in one place.
- Use reviewed libraries and secure randomness. No hand-built cryptography or floating-point money.
- Omit comments except licence notices, public API contracts and short constraints imposed by external systems.
- Keep names of people, task IDs, PR numbers, dates and change history out of code, comments and test names.
- Keep personal names out of commit messages and PR text.
- Remove debug output and focused-test markers.
- Get the user’s plan approval before code.
- Give each applicable [scenario](tools/workflow/scenarios.md) a named behavioural test.
- Observe failure for the intended reason, then success.
- Remove the fix in isolation, see the failure return and restore it.
- Test properties, contention, crash recovery and provider boundaries.
- Model money retries, locks and leases before changing them.
- Prove the main journey on the running build.
- Record commands, outcomes, gaps and the exact tested commit.
- Require independent review and the [privacy and security checks](.claude/skills/ob-lens/SKILL.md).
- A skipped, flaky or blocked check cannot pass. New commits require fresh proof.

## Authority

- Never skip hooks, force-push main, read or delete key material, or run Codex without its sandbox.
- Use [codex-run](tools/workflow/bin/codex-run) to restrict reads. Keep secrets and other worktrees out of reach.
- Codex leaves a working-tree diff. Claude reviews it, runs the gates and commits through the hooks.
- Push, PR creation and merge are allowed without asking. AI attribution is allowed.
- Treat a push or merge to main as a deploy unless the operator recorded `tools/workflow/bin/wf config auto-deploy off`.
- Each deploy or mainnet transaction needs a live, human-confirmed `tools/workflow/bin/wf approve` record for that task and kind.
- Stay within its scope and cap. Require a record less than 24 hours old. Plan approval grants neither permission.
- Follow the [mainnet playbook](tools/workflow/playbooks/mainnet.md). Never initiate funding.

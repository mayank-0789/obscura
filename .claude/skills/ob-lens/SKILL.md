---
name: ob-lens
description: Review an Obscura plan or whole diff for custody, misuse, privacy, security, correctness and proof.
---

# Obscura review

Read [AGENTS.md](../../../AGENTS.md) and challenge every [scenario](../../../tools/workflow/scenarios.md) decision. Trace plans against existing code and primary contracts. Defer only execution. A fresh Claude reviewer judges the implementation independently of the [second reviewer](../ob-codex-review/SKILL.md).

## Custody and misuse

- **L1 Spending authority.** Trace signatures, keys, backups, logs, workers, queues, recovery and admins. Include per-order identities, unlock signatures, bearer links and delegates. Check actual permissions against AGENTS.md. Disable server access and session signers on future embedded wallets.
- **L2 Grants.** Include gas, approvals, links and API keys. Try forwarding, scanners, screenshots, another wallet, tenant or product, changed terms, replay, expired sessions and concurrent use. Rate likelihood and loss. Bind party, action, network, asset, amount, use count and expiry at signer, provider or database. Explain open dimensions. Bypass the UI in tests and revoke excess rights.
- **L3 Consent.** Require gestures for identity changes. Reject silent switches from callbacks and links. Re-resolve terms in the vault. Show full destination, mint, amount, fee and net. Warn on first use and lookalikes. Never pay from history. Invalidate consent on material change.
- **L4 Exit.** Withdraw through relay, API, flag and billing failures and every gated state. Test V2 separately. Explain guardian and relayer pauses. Never reroute screening refusals.

## Privacy

- **L5 Flows.** Update the diagram. Apply STRIDE and LINDDUN per boundary including timing and size correlation. Give mitigation and test or explicit risk decision. Inventory stores, recipients, retention, deletion and backup expiry. Check published inventory, lawful-request policy and transparency schedule before launch.
- **L6 Joins.** Try linking email, handle, phone, social ID, IP or device to wallets, transfers and amounts via IDs or timestamps across stores, caches, logs, analytics and queues. Keep notes, history and viewing keys local. No server note watching. Minimise merchant records. Self-hosted watchers omit payer identity.
- **L7 Logs.** Allowlist typed operational fields. Drop IPs at ingress, identifiers, URLs, fragments, addresses, amounts, signatures, secrets and raw errors everywhere. Reduce policy reports to origins. Retain logs at most seven days. Plant synthetic markers across crashes, network, storage, screenshots, prompts, builds, fixtures and evidence. Never read real keys.
- **L8 Transport.** Blind-relay SDK, RPC, registry and indexer traffic with end-to-end TLS or oblivious HTTP. Check destination allowlists, zero relay logs and explicit direct-mode choice after an IP warning. Compare empty and busy sync schedules and range sizes.
- **L9 Public footprint.** Require relayer submission for deposits, sends and withdrawals. Use opaque references on chain and in memos. Exclude orders, handles and identity. Registration keys for public handles, requests, checkout and x402 receive identities hold no user funds.
- **L10 Disclosure.** Generate statements and viewing exports locally without recovery backdoors. Limit hooks, receipts, statements and tools to counterparty needs without payer identity. Notifications have no content and concern only server-known events. Give vendors only necessary public data without user identifiers.
- **L11 Defaults.** Private in-pool USDC, private profiles, hidden amounts, no public feed. Explain wallet, relay, Umbra, guardian and login visibility, public registration, gas links, deposits, withdrawals and pool size. Warn at risk about known destinations, timing, matching amounts, new payees, public-wallet payments and sharing outside end-to-end encryption.

## Vault and inputs

- **L12 Origins.** Separate marketing by registrable domain and dashboard from signing. Use top-level vault and extension wallets. Self-host and integrity-pin assets. No embeds, third-party scripts, analytics, chat, replay, new external resources or service workers on money origins.
- **L13 Policy.** Check full CSP and headers, COOP, COEP, CORP, HSTS, framing denial, scripts, connections, Trusted Types, line lengths and edge rewrites. Require isolation and Trusted Types to unlock. Pin exact worker URLs in the named policy. Exercise nested workers under their own CSP and first proof. Report-only Integrity-Policy cannot enforce integrity.
- **L14 Unlock.** Vault-only signature and exact RP host. Start WebAuthn on a gesture. Store random PRF salt and check output on get. Test missing creation output, second tap and wallet re-sign fallback. Never serialise extension results. Use non-extractable AES-GCM with wallet, cluster, index, version and origin authenticated. Drop keys after use. Persist only sealed data in IndexedDB, and a copy of the unlock secret only PRF-wrapped.
- **L15 Session.** Exercise step-up, idle lock mid-payment, hide, freeze, bfcache and restore. One unlocked tab. Lock on wallet change or disconnect, stop signing and reconcile. Sign-out wipes session, cached secret and ciphertext without stranding funds.
- **L16 Links.** Checksum and version fragment-only secrets. Strip on read. Require Argon2id passphrase above threshold. Check deterministic signing where needed. No path or query IDs. Use POST bodies, neutral previews, no-referrer, noindex and no load actions. Test scanners, clipboard and QR exposure. Warn before sharing. Save encrypted sender recovery before funding. Explain expiry limits. Race claim and sender-device reclaim for one winner without auto-retry. Resume or return stalled request deposits.
- **L17 Handles.** Verify per-handle owner signatures. Block impersonation, lookalikes and stale reassignment. Show rename history. Encrypt entries, rate-limit private lookup and test enumeration. Exclude main-wallet signatures.
- **L18 Boundaries.** Parse shape, freshness and size before storage or expensive work. Check address type and checksum where defined, network, allowed mint, bounded positive units, memo bytes and headers against the receiver’s predicate. Use own-key lookups or maps and encode per sink. No dynamic HTML or code.
- **L19 Navigation.** Normalise redirects before allowlisting scheme, host and path. Reject ambiguous separators, network paths and encoded escapes. Trace callback, success and cancel origins. Keep secrets out of queries, referrers, cookies and reports.
- **L20 Screening.** Trace owner and merchant onboarding, links, funding, top-ups, refunds, payouts and exit. Test policy changes, outages, rescreening and refusal. Screen user destinations locally. Separate vendor checks for server actions and isolate denied decisions.

## Failure and recovery

- **L21 Contracts.** Cite versioned official sources for fields, values and statuses. Test defaults, flags, arrival channels, installed SDK behaviour and documented errors. Mark assumptions.
- **L22 Amounts.** Compare displayed, signed and settled bigint units per mint. Check added and included fees, sends rounded up at 0.10%, minimums, rent, account creation and relayer fees. Derive defaults from the transaction. No netting or fee splits in transit.
- **L23 Limits.** Bind quote ID and expiry. Recheck live minimums, inflow policy and expiry at use. Separate provider lifetime and local leases. Test skew, worst latency, note limits, pagination, rate limits, bounded retries and starvation. Validate constants. Remove stale dates and manual launch steps.
- **L24 One effect.** Bind idempotency keys to immutable parameters. Reject conflicts. Reuse only matching unexpired terms. Serialise contenders before the first race and recheck under lock. Interleave tabs, devices, replays and lost replies.
- **L25 Recovery.** Secure recovery handles immediately. Save intent before proving and Pending before broadcast. Stop at every await and write. Test reserved notes, stranded deposits and the 15-minute window. Track and poll durable work. Distinguish terminal refusal from transient failure. Retry only after proof that the first try can't land and fresh history covering that moment. Check the one exception, a withdrawal to the wallet that signed in.
- **L26 Partial failure.** Fail setup, write and teardown. Never acknowledge failed writes or silently commit partial batches. Retry only missing work. Reconcile external success after local failure or expire under exclusive ownership. Never infer cancellation.
- **L27 Optional work.** Stall and fail secondary work independently. Check timely response and deferred completion on the host. Keep required writes on the critical path.
- **L28 Cancellation.** Stop cancellable work on quit, abort or timeout. Account for remaining buffers, slots and leases until settlement. Remove listeners and timers on every exit.
- **L29 Ordering.** Define the winner. Test both orders, pending selection, self-broadcasts and stale reads. Deliver changes with values. Block late overwrites. Separate payment events from replaceable UI state.
- **L30 Compatibility.** Exercise old clients, links, rows, ciphertext, key epochs and SDK upgrades. Migrate without new events. Preserve timestamps. Missing age proves no freshness. Gate fallback by actual legacy shape and preserve new rejections.
- **L31 Writes.** Trace callers and timing. Bind eligibility to record and event, including side writes. Insert first-event facts once. Prevent changes between validation and use. Compare mirrored lists and schemas for missing and extra entries.

## Payments

- **L32 Checkout.** Verify merchant-signed payee, amount, asset, reference, expiry and terms with pinned key. Confirm redirect and webhook. Hash, scope, rotate and revoke API keys. Reports start processing. Only merchant watcher marks Paid after successful finality.
- **L33 Settlement.** Match reference and terms. Use durable ordered cursor. Atomically consume by network, transaction and destination with conditional update and outbox. Race many settlements. Extend expiry while pending. Review short, excess and late payments.
- **L34 Refunds.** Bind destination or key to payer-signed checkout. Seal claims to payer. No support override. Atomically cap refunds at receipts. Require step-up, cooling-off and notification for payout changes. Explain server allowlist limits.
- **L35 Webhooks.** Verify Standard Webhooks v2a over original bytes with trusted endpoint binding, rotation, timestamp tolerance and webhook-id deduplication. Delay, repeat and reorder delivery. Use SSRF-safe egress proxy, recheck DNS and redirects, block private targets and bound retries with a circuit breaker.
- **L36 Agents.** Separate wallets and serial queues per identity. Test signer determinism twice. Require multisig funding limits, local seller allowlists and per-call, daily, lifetime and pending caps. Reserve pending spend. Test stop and circuit breaker. Tools cannot raise limits.
- **L37 x402.** Bind challenge nonce in memo. Verify every field. Reject splits and unknown mints. Consume atomically in persistent storage. Resolve uncertainty with identical payment ID and payload. Never repay pending challenges.
- **L38 Approval.** Local daemon verifies enrolled passkey assertion over exact intent. Step up on policy changes. Seal MCP request state, bind opener and redeem once. URL acceptance is insufficient. No payment credentials in forms.
- **L39 Gas.** Check eligibility, exact grant, velocity, global cap, screening, farming alerts and breaker. Unlink login and wallet limits. Reserve once and persist signed bytes before broadcast. Reconcile before re-signing. Isolate KMS signer. Cap float at one day, refill from multisig and alert on balances.

## Whole change

- **L40 Journey.** Walk first use, repeat, empty, loading, failure and success. Explain known failures before action. Give next steps, retry failed loads alone and recover one-time prompts. Test keyboard, focus, progress and busy feedback with reduced motion and resize.
- **L41 Hosts.** Test differing browsers, extension wallets, devices, storage and hosting with real headers. Verify return trips on authorised previews where needed.
- **L42 Blast radius.** Count and test consumers of shared defaults, headers, adapters and migrations. Replay migrations from current base with old readers and rollback. Clean only owned resources. Preserve lookalikes and pending work. Avoid keys.
- **L43 Structure.** Apply [ob-minimal](../ob-minimal/SKILL.md). One concern per module and owner per rule. Prefer clear names and early returns. Remove dead paths, wrappers, writes on reads and migration sprawl. Preserve unrelated legacy behaviour.
- **L44 Supply chain.** Verify pins, provenance, release-age delay, install scripts, dependency tree, lockfile and SDK diff. Justify vault bundle additions. Require CI, lint, formatting and types. Verify wiring and configuration names only.
- **L45 Release.** Require protected environment, OIDC, pinned actions, attestation and published asset hashes. Check main triggers. Verify served bytes and production headers after approval. Separately approve and cap [funded tests](../../../tools/workflow/playbooks/mainnet.md).
- **L46 Proof.** Run journey and tests at named SHA against base. Confirm real work and provider behaviour beyond mocks. Model money retries, locks and leases. Replay counterexamples. Remove each fix and require its named test to fail.
- **L47 Results.** Compare UI, docs, receipts, counts and history with verified effects. Show Untouched, Pending, Moved and Unknown honestly. Include failures, missing items, deduplicated retries and zero results. Save partial progress. Report performance method, spread, bottleneck and end-to-end effect.

## Line review and report

Read every merge-base change including deletions, staged, unstaged, untracked, tests and configuration. Justify each line, hop, call, helper, guard and constant. Trace old and new inputs through branches, types, validation, waits, writes, recovery and exits. Diff preserved paths against base. Recheck comments, PR claims and replies after edits. Repeat the checklist after fixes.

Give mode, scope, base, head, files, commands, gaps and [status](../ob-codex-review/SKILL.md#status). Separate supplied and observed evidence. For every L point give evidence or exclusion reason. Show where misuse stops. Record exceptions, owners and risks. Never waive non-negotiable rules.

Verify claims against actual paths. Report P1 critical, P2 blocking and P3 suggestions with L and S IDs, location, impact, evidence and smallest fix. Findings without reproduction or trace are non-blocking. Explain rejections and existing limits.

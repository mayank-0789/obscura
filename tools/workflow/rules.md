# What protects each boundary

- **Keys** stay outside every checkout. Claude’s operating-system sandbox denies credential files and variables. Read rules cover Claude’s file tools. [codex-run](bin/codex-run) denies both agent homes, task state and protected paths to workers. Run the [installation checks](../../INSTALL.md).
- **Test money** can be signed for only by the self-hosted [test runner](playbooks/mainnet.md). It must check approval, scope, pending spend and caps itself before every signature. The fresh wallet holds only what the user sent. Lane B is unavailable until that runner exists.
- **Checks** run in Git hooks and repeat in CI. On main enable **Require a pull request before merging**, **Require status checks to pass before merging** with `workflow` and `product` required, **Require branches to be up to date before merging** and **Do not allow bypassing**. Disable force pushes and deletions. Require review of workflow changes.
- **Deploys** need a protected hosting environment with the operator as required reviewer. Set this up before the product goes live. Until the operator confirms auto-deploy is disabled and records `tools/workflow/bin/wf config auto-deploy off`, every push or merge to main counts as a deploy. Restore with `tools/workflow/bin/wf config auto-deploy on`. Check preview triggers separately.

Approval files are records. Anything running as the user can edit them. Require a human-confirmed `tools/workflow/bin/wf approve T deploy|mainnet "scope and cap"` per action. Match task, worktree, branch, head, kind, scope and remaining cap. Renew on any change or at 24 hours. A mainnet program deployment requires both kinds. The push hook rejects deletion or non-fast-forward updates to main and, while auto-deploy is on, requires the approved task’s READY head as the actual tip.

The [guard](bin/guard.py) asks before recognised deploy and mainnet commands and says when no live approval is recorded. It also asks about risky text in Bash and GitHub merge calls, including approvals, waivers, protected paths and cleanup that deletes ignored files. Mentions can prompt. Scripts and generated commands can evade it. A prompt never grants permission to skip hooks, force-push main, handle keys, bypass isolation or exceed approval. Check the registered PR and remote head immediately before merging.

## Git checks

The hooks chain previous hooks first. Pre-commit checks the resulting index. Commit-msg and pre-push scan messages. Pre-push checks each outgoing commit beyond origin/main and the remote tip. The operator runs the Codex sandbox probe locally. PR CI runs the remaining suites via `tools/workflow/bin/wf test` and [diff-check](bin/diff-check.py) across the cumulative change and every PR commit.

Gitleaks checks whole changed blobs, messages, workflow records and worker text. A missing scanner or scan error blocks the operation. Never exempt a secret. For a reviewed false positive, use a rule-specific `[[rules.allowlists]]` entry in [gitleaks.toml](gitleaks.toml) with `condition = "AND"`, an anchored repo-relative path and an exact anchored pattern. Avoid global path exclusions, line numbers and inline comments.

Code checks inspect added lines in context, including merge resolutions. Blocks cover instruction overrides, debug output, focused tests, suppressions, dates, IDs, unsafe casts, floating-point money, insecure randomness, sensitive logging, Web Storage, HTML sinks, third-party scripts and unexpected vault connections. Review dynamic URLs separately. [Hosts](hosts.txt) are placeholders. Warnings cover headers, migrations, rail interfaces, vault dependencies and long comments.

## Commit proof

Only gates named in [gates.txt](gates.txt) are switched on. Add one name per line as tools arrive. A missing enabled tool fails. A rerun clears that tier’s proof and waivers before starting. Test commands need a Vitest, node:test or unittest summary with a passing test and no failures. Both tiers must finish on clean task HEAD.

| Tier | Gates |
|---|---|
| inner | Mandatory `diff-check` and `secret scan`, pnpm `lint`, `typecheck` and `changed tests` via `test:changed` or Vitest |
| outer | `ob-verify` on apps/vault/dist, `mutation tests` via `test:mutation` for payment [surfaces](surfaces.txt), `dependency audit` on pnpm lockfile changes |

A failed gate needs a fix or an explicit human exception, e.g. `tools/workflow/bin/wf waive T ob-verify "first vault has no baseline on main"`. Explain intentional header changes and supply independent proof. Waivers cover one failure in one run on one commit. Secret scan cannot be waived. READY lists manual observations and waivers. It needs one sign-off from Codex and one from a fresh reviewer that name the exact commit. That stops a forgotten review, not a false one. Reviewers must judge the evidence and enforce the non-negotiable rules.

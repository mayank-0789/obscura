---
name: ob-codex-build
description: Agree on done, delegate one approved condition, inspect the diff and prove the result.
---

## Prepare the brief

Check `tools/workflow/bin/wf show T` and plan approval. Write a plain text brief in the task folder. Begin with `Read AGENTS.md and tools/workflow/worker.md before anything else.`

- State task, user goal, preserved behaviour, worktree, branch, base, starting SHA and owned files.
- Define types, owners, transitions, invariants, trust boundaries and observable done predicate.
- Include applicable S rows, named tests, expected failures and effects, gates, fix removal and model checks.
- Require a report per [worker.md](../../../tools/workflow/worker.md). Exclude keys, payment authority, publishing and scope changes.
- Supply code traces, public provider evidence, interfaces and synthetic fixtures. Repeat `--input FILE` per read-only text file. No confidential conversations or raw logs.

## Agree on done

Run `tools/workflow/bin/codex-run review "$task" "$brief"`. Compare the independent conditions and checks with `tools/workflow/bin/wf done`. Resolve and log differences. Reopen changed plans for review and approval.

Run `tools/workflow/bin/codex-run build "$task" "$brief"` with the same inputs. Claude reads every edit and untracked file, rejects scope changes and follows the [map](../../../tools/workflow/README.md) through gates, commit and proof.

The [launcher](../../../tools/workflow/bin/codex-run) checks inputs and records brief hash, starting SHA, model, status, event log, final message and diff stat privately under `runs/`. Give confirmed defects, current SHA and original brief to a fresh worker. Never resume the author as reviewer or weaken the [profile](../../../INSTALL.md).

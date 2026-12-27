# Resolve review findings

1. Run `tools/workflow/bin/wf pr N`. Check open threads, CI, target branch and the remote head. Read every new hunk, including changes pushed by others. Preserve their edits.
2. Trace each claim in the current code. Reproduce it with a command, library call or running journey. Separate regressions from existing limits. Explain rejected findings with observed evidence.
3. For review-only work, report findings and gaps. For an approved change, send confirmed findings and the original brief to a [fresh Codex run](../../../.claude/skills/ob-codex-build/SKILL.md). Reopen planning for changed scope.
4. Give each fix a failing test. Recheck waits, side effects, stale constants and new failure paths. Repeat [inner checks, proof and both whole-change reviews](../README.md). Refresh evidence and readiness.
5. Draft replies against the final diff. State what was verified and what remains. Check live PR state again. Log missed cases with `tools/workflow/bin/wf log T "MISSED <scenario, failure and why it escaped>"` for the [meta pass](meta.md).

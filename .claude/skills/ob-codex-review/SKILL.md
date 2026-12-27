---
name: ob-codex-review
description: Run a fresh read-only Codex review before plan approval or as independent second reviewer.
---

## Scope and input

Claude records `git rev-parse HEAD`, `git merge-base HEAD origin/main` and `git status --short`. Supply the whole merge-base diff including staged, unstaged and relevant untracked files. Workers cannot read Git metadata. Dirty work earns no proof.

Use the [brief](../ob-codex-build/SKILL.md#prepare-the-brief) with review mode, full [lens](../ob-lens/SKILL.md) inline, saved scenario table, tests, diff checks, provider evidence, mutations, running proof and gaps. For plans give proposal, code, assumptions and primary sources. Challenge each exclusion and trace every included case through its test. Ask for one result per L point.

Run `tools/workflow/bin/codex-run review "$task" "$packet"` in a fresh session. The [schema](../../../tools/workflow/bin/review.schema.json) requires summary, conditions with checks and findings with severity, file:line, scenario, reproduction, trace and fix. Leave missing evidence empty. Findings without command or trace are non-blocking.

Claude verifies claims, records rejections with evidence and routes confirmed issues to a [fresh build](../ob-codex-build/SKILL.md). Repeat both reviews after fixes. Review-only work ends with findings.

## Status

Report mode, scope, SHA, runs, observed versus supplied evidence, verified findings, fixes, rejections and gaps. Keep this verdict separate from `tools/workflow/bin/wf ready` and the primary review.

- READY requires complete evidence and reviews without blockers. A plan still needs user approval.
- NOT READY means a confirmed blocker remains.
- BLOCKED means verification cannot run. Name the missing prerequisite.
- INCOMPLETE means work remains.

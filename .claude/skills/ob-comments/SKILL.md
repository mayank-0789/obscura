---
name: ob-comments
description: Review changed comments independently during outer review and after fixes.
---

Read comments in the [cumulative diff](../ob-codex-review/SKILL.md#scope-and-input), new files and surrounding code. Stay read-only. Omit private data.

- Keep licence notices, public API contracts and necessary external constraints. Explain constraints and suppressions in one or two lines.
- Cut narration, history, stale explanations, names, IDs, dates and PR references. Track follow-ups in the build plan. Prefer a type, test or check to explaining a workaround.

Give location, recommendation and reason for each comment. Say when none changed. Claude verifies each finding, sends accepted edits to the implementer and rereads after fixes.

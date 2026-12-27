@AGENTS.md
@tools/workflow/README.md

# Claude’s role

Coordinate one task. Read the whole diff and verify the result yourself.
Delegate production edits and fixes through [ob-codex-build](.claude/skills/ob-codex-build/SKILL.md).
You may write tests or fixtures only after recording that choice in `tools/workflow/bin/wf log`.

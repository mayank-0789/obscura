# Refactor without changing behaviour

1. Name the structural goal and list observable contracts. Record baseline tests, outputs and safe UI evidence.
2. Find every consumer, including old clients and stored records. [Plan](plan.md) the move and removal together.
3. Ask [Codex](../../../.claude/skills/ob-codex-build/SKILL.md) to migrate callers and remove superseded code. Keep compatibility only for a verified need.
4. Replay the same inputs and compare results, side effects, network exposure and failure behaviour. Investigate any difference. A deliberate behaviour change needs a revised plan.
5. Check each consumer and continue to [proof and review](../README.md).

# Fix a bug

1. State the symptom and expected result. Reproduce it on the base with the real path, a command or an existing test. Save scrubbed evidence. If it cannot be reproduced, report the attempts and narrow the uncertainty first.
2. Trace callers, state and history. Eliminate competing causes with a failing case. After two failed fixes, test their shared assumption before trying again.
3. [Plan](plan.md) the smallest correction. Include interrupted operations and old records where relevant.
4. Have [Codex](../../../.claude/skills/ob-codex-build/SKILL.md) run the regression test before the fix. Confirm the intended failure. Run it after the fix. Remove only the fix in isolation, observe the failure again and restore the change.
5. Repeat the original reproduction on the actual build. Show the defect is gone and adjacent behaviour is intact. Continue through [verification and review](../README.md).

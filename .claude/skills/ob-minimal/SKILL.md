---
name: ob-minimal
description: Find the smallest correct change during planning, after each build or fix and before shipping.
---

State the invariant and required behaviour in one sentence. Search existing helpers, callers and history before cutting a guard. Check whether configuration or a single expression suffices.

- In plans challenge speculative sections, interfaces and dependencies. In the [whole diff](../ob-codex-review/SKILL.md#scope-and-input) include tests and untracked files. Ask what fails without each hunk.
- Remove pass-throughs, unrelated churn, dead branches and debug output. Leave unrelated old paths alone. Count waits, fetches and writes. Resolve each cause once at its owner. Reuse trusted libraries. Justify dependencies against existing packages, lockfile and bundle cost.
- Preserve safety checks, recovery, tests and gates. Require atomic settlement even with disabled buttons. Keep the blind relay to protect IPs.

Give MINIMAL, TRIMMED or NEEDS REWORK for scope. List cuts by location, reasons to retain complexity and remaining risks. Only the [assigned implementer](../ob-codex-build/SKILL.md) applies accepted cuts and reproves the result.

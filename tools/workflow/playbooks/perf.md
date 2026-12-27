# Verify a performance claim

Measure where users wait. Set a baseline, probe and failure threshold before changing code. Check seven things.

1. Identify the limiting resource.
2. Match production settings, data size and cache state.
3. Compare the result to CPU, bandwidth and device limits.
4. Check output correctness and report failures separately.
5. Alternate baseline and candidate runs. Report count, median and range.
6. Measure the full user journey.
7. Include deferred work in the timed interval.

Missing evidence leaves the claim open. Follow [planning](plan.md) and [build](../../../.claude/skills/ob-codex-build/SKILL.md). Repeat on the candidate commit.

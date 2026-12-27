# Improve the workflow

After review findings or during a periodic check, read the task’s MISSED entries and refresh review evidence with `tools/workflow/bin/wf harvest`. Keep raw review data private. Verify each pattern against current code before changing a rule.

- For a repeatable mechanical mistake, add a narrow check with one failing and one passing synthetic fixture. Test representative clean changes for false blocks. Make the error point to the fix.
- For a judgement error, add a sanitised case and behavioural test to the relevant [scenario](../scenarios.md). Sharpen the [lens](../../../.claude/skills/ob-lens/SKILL.md) only where a reviewer lacked a decision rule.
- For a proof gap, rerun the affected journey and refresh stale probes or baselines against current main. Remove redundant checks only when the surviving control still catches the failure.

Use the normal [plan](plan.md) and [build](../../../.claude/skills/ob-codex-build/SKILL.md) gates for changes. Run `tools/workflow/bin/wf test` and repeat the missed case. Keep only public references in [findings](../research/findings.md). Never publish raw logs, names or identifiers.

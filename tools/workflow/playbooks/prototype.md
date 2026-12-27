# Prototype an uncertain choice

Use this when a small experiment can settle a design question, such as whether the first vault proof works with the proposed document and worker policies.

1. Name the uncertainty, alternatives, pass predicate and smallest real surface that can disprove the idea. Get [plan approval](plan.md) for the experiment before writing code.
2. Brief [Codex](../../../.claude/skills/ob-codex-build/SKILL.md) in an isolated disposable worktree. Use synthetic data, the actual browser policy and a simulated rail. No real wallets, deploys or production changes.
3. Hold inputs constant. Test the expected success and a negative control. Capture commands, versions, observations and limits. Compare each option against the same predicate.
4. Report the result and recommendation. Record the decision and evidence with `tools/workflow/bin/wf log`. Leave prototype code out of the product branch. Implement the chosen design under the approved product plan.

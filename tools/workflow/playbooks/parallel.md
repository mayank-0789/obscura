# Independent work

Split only work with disjoint ownership or independent read-only checks. Keep coupled changes together. Use separate branches and worktrees for writers. One coordinator owns each task log and integrates results. Never share a funded wallet, signing session or mutable test database between workers.

Start each standalone brief with `Read AGENTS.md and tools/workflow/worker.md before anything else.`
Include goal, allowed files, branch, expected SHA, evidence, gates and report format. Apply the [worker rules](../worker.md) and [Codex isolation](../../../.claude/skills/ob-codex-build/SKILL.md).

For [outer review](../README.md) give the same cumulative change to a fresh Claude primary reviewer and fresh read-only Codex second reviewer. Run scope and comment passes independently. For money, keys or vault work, a separate verifier repeats the safety check on that SHA. Use isolated copies for checks that generate files. No reviewer edits the product.

Read every report and verify its SHA, method and evidence. Reproduce significant findings. A missing result or wrong head leaves a gap. Review all accepted edits together and rerun proof on the integrated head.

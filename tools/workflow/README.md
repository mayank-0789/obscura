# Obscura workflow map

[Install](../../INSTALL.md) first. Read [AGENTS.md](../../AGENTS.md) and [rules](rules.md). Run commands at the task root. T is the approved build-plan ID. N is a condition or PR number.

0. **Start** with [ob-task](../../.claude/skills/ob-task/SKILL.md). Register one worktree off main. Resume with `tools/workflow/bin/wf show T` and a smoke check. Give workers the [brief](worker.md).
1. **Restate** the user-visible result and what must survive. Add `tools/workflow/bin/wf done T "<pass/fail check>"` for each outcome.
2. **Plan** using the [plan playbook](playbooks/plan.md). Save the complete [scenario table](scenarios.md) from `tools/workflow/bin/wf plan T`.
   - Run [ob-minimal](../../.claude/skills/ob-minimal/SKILL.md), [ob-lens](../../.claude/skills/ob-lens/SKILL.md) and [Codex plan review](../../.claude/skills/ob-codex-review/SKILL.md).
   - Resolve findings. Wait for user approval before code. Record it with `tools/workflow/bin/wf log T "decision"`. Check money models with [ob-formal](../../.claude/skills/ob-formal/SKILL.md).
3. **Agree on done and build** with [ob-codex-build](../../.claude/skills/ob-codex-build/SKILL.md). Reconcile Codex’s proposed checks with `tools/workflow/bin/wf done` before delegating one condition. Claude reads every changed and new line.
4. **Check and commit.** Claude runs `tools/workflow/bin/gates inner`, scenario and property tests, formatting and dependency checks. Remove the fix, observe failure, restore it and rerun. Run `tools/workflow/bin/wf test` for workflow changes. Commit through the hooks and repeat inner checks on clean HEAD.
5. **Prove** the main journey on the running app. [ob-verify](../../.claude/skills/ob-verify/SKILL.md) isn't usable yet and says what to do instead. Keep sanitised evidence. Report every failure and NOT RUN.
6. **Checkpoint** with the user while redirection is cheap. Give changes, results and uncertainties.
7. **Review** the cumulative diff [independently](playbooks/parallel.md). Run `tools/workflow/bin/gates outer` on clean HEAD.
   - A fresh Claude reviewer using ob-lens is primary. A fresh read-only Codex reviewer is second. Run ob-minimal and [ob-comments](../../.claude/skills/ob-comments/SKILL.md) in parallel.
   - Money, key and vault work requires a fresh verifier on the same commit. Exercise every affected consumer.
   - Reproduce findings. Log rejected claims with evidence. Send confirmed defects and the original brief to a fresh build. Repeat checks, proof and review on each new head.
8. **Ship** from the reviewed commit.
   - Run `tools/workflow/bin/wf pass T N -- command args` and `tools/workflow/bin/wf proof T S1 -- command args` for each condition and applicable row. Use `tools/workflow/bin/wf fail T N "why"` to revoke a condition or substitute a scenario ID for N. Only human observations use `--manual "what I saw"` instead of a command.
   - Sign off both reviews of the final commit with `tools/workflow/bin/wf pass T codex --manual "PASS on <commit>, ..."` and the same for `fresh`. READY refuses a commit without both.
   - Require review clearance and `tools/workflow/bin/wf ready T`. Check the exact draft with `tools/workflow/bin/wf pr - < body.md` before publishing. Push the topic branch, open against main and run `tools/workflow/bin/wf pr-set T N`. Require `tools/workflow/bin/wf pr N --task T` to report CLEAR.
   - Match remote HEAD to reviewed HEAD. Treat merging to main as deploying by default. Check [approvals](rules.md) before merging and confirm the live result.
9. **After review** follow [review](playbooks/review.md) for new commits, failing checks and open threads.
10. **Improve** with [meta](playbooks/meta.md), `tools/workflow/bin/wf harvest` and [public references](research/findings.md).

PRs use `type(scope): subject` and fewer than 40 lines. Keep Why, What changed, Scope, Tradeoffs, Blast Radius and Verification in order. Omit empty sections. Include tested commit, results and limits. Exclude private data and raw logs.

Choose [bug](playbooks/bug.md), [feature](playbooks/feature.md), [refactor](playbooks/refactor.md), [investigation](playbooks/investigation.md) or [review](playbooks/review.md). See also [prototype](playbooks/prototype.md), [performance](playbooks/perf.md) and [mainnet](playbooks/mainnet.md).

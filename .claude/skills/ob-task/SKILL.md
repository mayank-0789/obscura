---
name: ob-task
description: Start, resume or pause one approved build-plan task.
---

Read the [map](../../../tools/workflow/README.md). Set `task` to the actual ID. Check dependencies and run `tools/workflow/bin/wf show "$task"`. Create state only if the task does not exist. Worktrees live under the clone’s ignored `.worktrees/`. Use `fix/` for bugs and choose the matching playbook type.

```sh
git fetch origin main || exit 1
git worktree add --no-track -b "feat/$task" ".worktrees/$task" origin/main || exit 1
cd ".worktrees/$task" || exit 1
tools/workflow/bin/wf new "$task" --type feature --branch "feat/$task" --worktree .
```

Check hooks, branch and head. Follow [planning](../../../tools/workflow/playbooks/plan.md). Record decisions in `tools/workflow/bin/wf log`. Only the operator’s one-time `tools/workflow/bin/wf hooks-install` writes Git config.

Resume from `tools/workflow/bin/wf show "$task"`, `git status --short` and `$(git rev-parse --git-common-dir)/ob-workflow/tasks/OB-###/`. Check the live PR, preserve edits, report surprises and smoke-test recent behaviour. Continue the first unmet condition. Refresh evidence and approvals for changed commits.

On pause finish the safe step and use `tools/workflow/bin/wf log T "PAUSE <head, completed checks, files, gaps, next action>"`. Flag pending funds and recovery without identifiers. Pause grants no cancellation or authority.

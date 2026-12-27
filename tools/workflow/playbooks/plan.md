# Plan before code

1. Read the approved build-plan entry. State the user journey, scope, exclusions and behaviour that must survive. For multiple units list dependencies, landing order, files and one owner per state transition. Address the riskiest uncertainty first. A [prototype](prototype.md) needs its own approved scope.
2. Trace the current path. Define the data shape, trust boundaries, errors, recovery and caller contracts. Name the smallest solution. Record alternatives, primary sources and assumptions in `tools/workflow/bin/wf log`.
3. Add observable conditions with `tools/workflow/bin/wf done T "<outcome>"`. Include tests, running-build proof, safety checks and a measured baseline and failure threshold for any performance claim.
4. Decide each [scenario](../scenarios.md). For a simulated payment retry
   - `tools/workflow/bin/wf scenario T S1 yes "lost reply can trigger repayment" --test "retry reconciles the pending intent"`
   - `tools/workflow/bin/wf scenario T S14 no "all transfers use the simulated rail"`

   Only a copy or style change with no behavioural impact can use `tools/workflow/bin/wf new` with `--size small "<why>"` to skip the table. Declare affected [surfaces](../surfaces.txt) with `--touches money,vault`. They require the full table. Only docs, copy and style are exempt. Small tasks still need done conditions, reviews and user approval.
5. For changes to money retries, locks or leases, use [ob-formal](../../../.claude/skills/ob-formal/SKILL.md) to plan a small TLA+ model. After plan approval, check it before implementation. Cover crash, retry and competing actors. Verify no second payment, Paid only after finality, refunds within receipts and claim exclusive of reclaim where applicable. Record the checked bounds and turn counterexamples into tests.
6. Run `tools/workflow/bin/wf plan T` on the clean starting commit. Require COMPLETE. Save the table with the plan in task state. Follow [step 2 of the map](../README.md) for all three reviews. Resolve findings and present the revised plan, risks and proof to the user. Wait for explicit approval before code. Record the decision with `tools/workflow/bin/wf log`.

A scope change reopens planning. After changes start, use `tools/workflow/bin/wf plan T --amend "<reason>"`. Explain the difference, refresh the decisions, repeat review and get approval again.

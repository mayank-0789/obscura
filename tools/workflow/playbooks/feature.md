# Add a feature

1. Walk the journey from first entry to the next useful action, including empty, busy, failed and repeat states. Identify the affected users and what must stay unchanged.
2. Trace existing helpers. Define data ownership, public interfaces, trust boundaries and transitions first. Check the official contract for each external field, default and response. Document unknowns.
3. [Plan](plan.md) misuse, privacy and recovery tests before happy paths. Give each done condition a visible result.
4. [Build](../../../.claude/skills/ob-codex-build/SKILL.md) one condition at a time. Verify the new path and preserved behaviour with real headers, supported wallets and the relevant hosts. Check refusal, pending and recovery where value moves.
5. Finish [inner checks, proof and independent review](../README.md) on the cumulative change.

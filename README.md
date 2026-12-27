# Obscura

A non-custodial app for private USDC payments on Solana, for people, shops and AI agents. Your keys stay on your device. Obscura never holds your money.

**Status:** early rebuild. There is no usable app here yet, and nothing here should handle real money. The first version, built for the Colosseum Solana Frontier hackathon in 2026, was custodial. It remains in this repository's history at commit `2d7ee20`.

## How it is built

Claude Code plans, reviews and verifies each change. Codex writes the code for one approved unit at a time. Fresh reviewers check the whole change at a specific commit.

1. [Install](INSTALL.md) the workflow in a clone. Give Claude a build-plan ID such as `OB-123` to [start or resume](.claude/skills/ob-task/SKILL.md).
2. Review the plan and [scenarios](tools/workflow/scenarios.md) before code. Follow the [workflow map](tools/workflow/README.md) through shipping.

See [shared instructions](AGENTS.md), [enforcement](tools/workflow/rules.md), [public references](tools/workflow/research/findings.md) and [credits](NOTICE.md).

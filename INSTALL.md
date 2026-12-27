# Install in an Obscura clone

Use macOS or Linux, Git, Bash, Python 3.11.4+, GitHub CLI, Node 26, Playwright 1.63.0 with matching Chromium and Codex CLI 0.180.0. Make Playwright resolvable by Node. Export `PLAYWRIGHT_BROWSERS_PATH` for a shared cache.

## Protect the host

Claude Code needs 2.1.295+ for exec hooks with `onFailure: "block"` and **2.1.341+** for sandbox credentials. Linux needs bubblewrap and socat. Inspect [settings](.claude/settings.json), [guard](tools/workflow/bin/guard.py) and local MCP servers before trust. Hooks and local MCP servers run outside Bash isolation.

The operator merges this into **~/.claude/settings.json** on the Claude host. Exclude only the launcher below. Codex needs its own sandbox. Deny every additional backup, credential and variable by actual path or name. Include explicit paths for every keypair on systems without sandbox glob support. Never store secrets inside the clone. Keep `.worktrees/` inside it.

```json
{"sandbox": {
    "enabled": true, "allowUnsandboxedCommands": false, "failIfUnavailable": true,
    "excludedCommands": ["tools/workflow/bin/codex-run *"],
    "credentials": {
      "files": [
        {"path":"~/.codex-obscura","mode":"deny"}, {"path":"~/.test-wallet-keys","mode":"deny"},
        {"path":"~/.test-wallet-keys-backup","mode":"deny"}, {"path":"~/.config/solana","mode":"deny"},
        {"path":"~/**/*-keypair.json","mode":"deny"}, {"path":"~/.ob-sandbox-test","mode":"deny"}
      ],
      "envVars": [
        {"name":"GITHUB_TOKEN","mode":"deny"}, {"name":"GH_TOKEN","mode":"deny"},
        {"name":"AWS_SECRET_ACCESS_KEY","mode":"deny"}, {"name":"AWS_SESSION_TOKEN","mode":"deny"},
        {"name":"CLOUDSDK_AUTH_ACCESS_TOKEN","mode":"deny"}, {"name":"ANTHROPIC_API_KEY","mode":"deny"},
        {"name":"OPENAI_API_KEY","mode":"deny"}, {"name":"PRIVATE_KEY","mode":"deny"},
        {"name":"SOLANA_PRIVATE_KEY","mode":"deny"}, {"name":"WALLET_SEED","mode":"deny"},
        {"name":"SEED_PHRASE","mode":"deny"}, {"name":"UMBRA_API_KEY","mode":"deny"}
      ]
    }
}}
```

## Operator setup

Inspect [hooks](tools/workflow/githooks/) and the previous hooks path. Run from an ordinary terminal. The hard link distinguishes hidden from missing. Never probe real credentials.

```sh
mkdir -m 700 "$HOME/.ob-sandbox-test" &&
  printf 'marker\n' > "$HOME/.ob-sandbox-test/marker" &&
  ln "$HOME/.ob-sandbox-test/marker" "$HOME/.ob-sandbox-control"
tools/workflow/bin/wf tools-install
tools/workflow/bin/wf hooks-install
git config --get core.hooksPath
mkdir -m 700 "$HOME/.codex-obscura"
CODEX_HOME=~/.codex-obscura codex login
tools/workflow/bin/wf test
tools/workflow/bin/codex-run probe --live
```

Expect `tools/workflow/githooks` in each checkout. Enable [main protection](tools/workflow/rules.md). Check Claude’s `/sandbox`, hook and skills. Run `tools/workflow/bin/wf doctor` through Claude’s Bash tool in each environment. Stop on readable or inconclusive results. Verify actual denies too.

The installer verifies the Gitleaks 8.30.1 archive against the pinned SHA-256 and installs it under the shared Git directory. Fetch origin/main before launching workers. Review the launcher, local imports, profile, schema and scan rules before trusting this checkout. If they differ, only the operator may set `OB_CODEX_RUN_TRUST` to the reported hash in their own shell after reviewing those exact files. The comparison can catch accidental edits. An editable launcher cannot enforce its own integrity.

Use only [codex-run](tools/workflow/bin/codex-run) for workers. Keep the dedicated home free of config.toml. To relocate it set `OB_CODEX_HOME`, adjust sandbox paths and use that home at login. Never copy auth files. Each run installs a fresh temporary [profile](tools/workflow/bin/obscura.config.toml). Install reviewed tools beforehand. Linux resolves deny globs at process start.

`tools/workflow/bin/wf test` includes a model-free sandbox probe. A nested sandbox failure is NOT RUN. Resolve failures before delegation. The separate operator live probe spends one small model run per mode. It checks command output and file effects. Repeat after changes to CLI version, profile or tool prefixes. Supply a trusted jar for [TLC](.claude/skills/ob-formal/SKILL.md).

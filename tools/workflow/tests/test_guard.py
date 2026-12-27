import json, sys, time, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixtures import BIN, BRANCH, ROOT, TASK, TOKEN, Repo, put, run

class Guard(Repo):
    def want(self, decision, *commands, pr=None):
        for index, command in enumerate(commands):
            with self.subTest(case=index):
                data = json.dumps({"cwd": str(self.repo), "tool_input": {"command": command}})
                r = run(self.repo, sys.executable, "-I", BIN / "guard.py", stdin=data,
                        PR=json.dumps(pr or {}), **self.env)
                actual = "allow"
                if r.stdout:
                    details = json.loads(r.stdout)["hookSpecificOutput"]
                    self.assertEqual(details["hookEventName"], "PreToolUse")
                    self.assertTrue(details["permissionDecisionReason"])
                    if command.startswith(("git worktree remove", "git clean")):
                        self.assertIn("ignored files", details["permissionDecisionReason"].lower())
                    actual = details["permissionDecision"]
                self.assertEqual(actual, decision, r.stdout)

    def test_settings(self):
        data = json.loads((ROOT.parents[1] / ".claude/settings.json").read_text())
        hook = data["hooks"]["PreToolUse"][0]
        for tool in ("Bash", "mcp__github__merge_pull_request", "mcp__plugin_github_github__merge_pull_request"):
            self.assertRegex(tool, hook["matcher"])
        action = hook["hooks"][0]
        self.assertEqual(action["command"], "python3")
        self.assertEqual(action["args"], ["-I", "${CLAUDE_PROJECT_DIR}/tools/workflow/bin/guard.py"])
        self.assertEqual(action["onFailure"], "block")
        for name in ("secrets/", "wallet-keys", ".env", "keypair.json", ".config/solana"):
            self.assertTrue(any(name in d for d in data["permissions"]["deny"]))

        args = [arg.replace("${CLAUDE_PROJECT_DIR}", str(self.scratch)) for arg in action["args"]]
        for crash in (False, True):
            if crash: put(Path(args[-1]), "raise RuntimeError()")
            result = run(self.repo, action["command"], *args, stdin="{}", check=False)
            self.assertNotEqual(result.returncode, 0)
        result = run(self.repo, sys.executable, "-I", BIN / "guard.py", stdin="{")
        self.assertEqual(json.loads(result.stdout)["hookSpecificOutput"]["permissionDecision"], "ask")

    def test_raw_risks(self):
        self.want("ask", "fly deploy>/dev/null", ">out solana transfer A 1", "flyctl deploy 2>&1 | tee log",
                  "npx wrangler@latest deploy", "pnpm exec wrangler pages deploy dist", "npx vercel@latest --prod",
                  "vercel .", "vercel", "railway up", "railway redeploy", "F=fly; $F deploy", "bash -c 'fly deploy'",
                  'S=transfer; solana "$S" A 1', "solana -um withdraw-stake X Y 1", "spl-token approve A 1 B",
                  "solana program deploy", "anchor upgrade", "anchor deploy", "spl-token burn", "npx solana transfer", "sudo spl-token transfer",
                  "solana balance && solana transfer", "echo ok | spl-token approve",
                  "node scripts/mainnet-send.mjs", "terraform -chdir=infra apply", "terraform destroy", "gh workflow run prod",
                  "npm run deploy", "pnpm --filter app deploy:prod", "yarn deploy")
        self.want("ask", "git commit -anFfile", "git commit -m x -n", "OB_CODEX_RUN_TRUST=x", "solana sign-offline",
                  *("gh " + command + " " + TOKEN for command in ("pr create -b", "issue comment -b", "api /comments -f body=")),
                  "git push origin HEAD:main --no-verify>out", "git commit --no-v -m hi", "git push --no-verify>/dev/null",
                  "git config --local core.hooksPath /tmp", "python3.13 tools/workflow/bin/wf approve OB-1 mainnet x",
                  "tools/workflow/bin/wf config auto-deploy off>/dev/null", ">out wf approve OB-1 deploy x",
                  "wf waive OB-1 ob-verify reason", "gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc",
                  "gh api --method PUT repos/o/r/pulls/3/merge", "gh api repos/o/r/issues -f title=hi",
                  "gh api graphql -f query='mutation { x }'", "git push -f origin main", "git push origin +HEAD:main",
                  "git push --force-with-lease origin main", "git push origin :main", "git update-ref refs/heads/main abc", "git push -d origin main",
                  "codex exec", "codex --yolo", "codex --dangerously-bypass-approvals-and-sandbox",
                  "codex -s danger-full-access", "git clean -fdx", "git clean -Xf", "git worktree remove dir",
                  "git worktree remove --force dir", "cat .env>/dev/null", "git show HEAD:.env", "cat x/.env.local",
                  "rm -rf ~/.test-wallet-keys-backup", "cat ~/.config/solana/id.json", "cat a-keypair.json",
                  "cat secrets/x", "cd .test-wallet-keys && ls")
        self.want("allow", "pnpm add @solana/web3.js", "anchor test", "rg 'solana' docs", "git diff -- '*.ts'", "git add -- 'src/*'", "pnpm --filter './apps/*' test",
                  "rg -n -g '*.ts' wallet-keys docs", "pnpm test 2>&1 | tail -20", "git status>/dev/null",
                  "node -e 'console.log(1)'", "git log --oneline | head", "git commit -m 'Generated by Codex'",
                  "git push -u origin feat/send", "gh pr create --base main --fill", "gh pr review --approve",
                  "gh api repos/o/r/pulls", "gh api -X POST repos/o/r/issues/1/comments -f body=hi",
                  "git clean -fd", "cat .env.example", "cat docs/secrets-policy.md", "codex-run build OB-1 brief",
                  "fly status", "wrangler pages list", "terraform plan", "wf plan OB-123",
                  "solana balance", "solana address", "spl-token account", "solana config get", "anchor --version",
                  "solana confirm", "solana transfer A 1 --url devnet", "spl-token -u testnet transfer")

    def test_merge_requires_registered_ready_pr_and_live_head(self):
        self.new()
        from state import approved
        self.want("deny", "gh pr merge 1", "git push origin HEAD:main")
        self.wf("approve", TASK, "deploy", "one release")
        self.want("allow", "fly deploy")
        self.want("ask", "solana transfer")
        self.wf("approve", TASK, "mainnet", "single transfer")
        self.want("allow", "solana transfer")
        original = self.data()
        self.assertFalse(approved(self.repo, "deploy", pr=1))
        original.update(pr=1, ready=self.base)
        put(self.task, json.dumps(original))
        pr = dict(headRefName=BRANCH, headRefOid=self.base, baseRefName="main")
        self.want("allow", "gh pr merge 1 --squash", "git push origin HEAD:main", pr=pr)
        self.want("deny", "gh pr merge 1", pr=pr | {"headRefOid":"different"})
        self.want("deny", "gh pr merge 2", "gh pr merge", "git push origin other:main")
        for change in ({"task":"OB-9"}, {"kind":"mainnet"}, {"at": time.time()-86400}, {"at": time.time()+3600},
                       {"scope":" "}, {"at":"invalid"}, {"head":"old"}, {"branch":"fix/else"}):
            grant = original["approvals"]["deploy"] | change
            put(self.task, json.dumps(original | {"approvals":{"deploy":grant}}))
            self.assertFalse(approved(self.repo, "deploy", pr=1))
        self.wf("config", "auto-deploy", "off")
        self.want("allow", "git push origin main", "gh pr merge 1", pr=pr)
        self.want("ask", "git push --force origin main", "gh pr merge 2")
        data = dict(tool_name="mcp__github__merge_pull_request", tool_input={"pullNumber":2}, cwd=str(self.repo))
        self.assertIn("ask", run(self.repo, sys.executable, "-I", BIN / "guard.py", stdin=json.dumps(data)).stdout)

if __name__ == "__main__": unittest.main()

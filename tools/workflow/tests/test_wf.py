import json, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixtures import BIN, BRANCH, TASK, TOKEN, Repo, put, run, snapshot

class Tasks(Repo):
    def test_install(self):
        import io, runpy, unittest.mock as mock
        setup = runpy.run_path(str(BIN / "wf"))["cmd_tools_install"]
        with mock.patch("urllib.request.urlopen", return_value=io.BytesIO(b"wrong")) as fetch:
            self.assertRaisesRegex(SystemExit, "checksum", setup, [])
            self.assertIn("/v8.30.1/gitleaks_8.30.1_", fetch.call_args.args[0])
        docs = (BIN.parents[2] / "INSTALL.md").read_text()
        sandbox = json.loads(docs.split("```json")[1].split("```")[0])["sandbox"]
        self.assertEqual(sandbox["excludedCommands"], ["tools/workflow/bin/codex-run *"])
        self.assertNotIn("allowWrite", docs)
        self.assertIn({"path":"~/.codex-obscura","mode":"deny"}, sandbox["credentials"]["files"])
        self.assertLess(docs.index('mkdir -m 700 "$HOME/.codex-obscura"'), docs.index("codex login"))
        self.assertNotIn("`wf ", (BIN.parents[2] / ".claude/skills/ob-task/SKILL.md").read_text())

    def test_new(self):
        for bad in ("../tmp", "XX-1", "OB-"):
            self.new(task=bad, code=1)
        self.assertIn("does not exist", self.wf("show", TASK, code=1))
        self.new(branch="send", code=1)
        self.new("--base", "unknown", code=2)
        for reason in ([], ["  "]): self.new("--size", "small", *reason, code=1)
        self.new()
        self.new(code=1)
        self.wf("done", TASK, " ", code=1)
        self.wf("pass", TASK, "0", "ok", code=1)
        for row in (("S1", "yse", "race"), ("S77", "no", "unknown"), ("S1", "no", "")):
            self.wf("scenario", TASK, *row, code=1)
        self.wf("log", TASK, "reviewed")
        self.assertIn("reviewed", self.wf("show", TASK))
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_small_surfaces(self):
        for touch in ("money", "keys", "vault", "headers", "relay", "links", "x402"):
            self.assertIn("full scenario", self.new("--size", "small", "copy", "--touches", "docs," + touch.upper(), code=1))
        self.new("--touches=docs", "--touches=relay", "--size", "small", "just text", code=1)
        self.new("--touches", "docs,copy", "--size", "small", "copy")
        self.wf("done", TASK, "copy fits")
        self.wf("scenario", TASK, "S6", "yes", "narrow screens", "--test", "viewport")
        self.wf("plan", TASK)
        self.wf("pass", TASK, "1", "--manual", "copy checked")
        self.both()
        self.wf("ready", TASK, code=1)
        self.wf("proof", TASK, "S6", "--manual", "viewport test passed")
        output = self.wf("ready", TASK)
        self.assertRegex(output, r"(?s)copy checked.*viewport test passed")

    def test_shared_state(self):
        wt = self.scratch / "second"
        self.git("worktree", "add", "-q", "-b", "fix/retry", wt)
        config = (self.repo / ".git/config").read_bytes()
        self.new(wt=wt, branch="fix/retry")
        matrix = wt / "tools/workflow/scenarios.md"
        put(matrix, matrix.read_text() + "| S37 | another | ask |\n")
        self.assertIn("S37 undecided", self.wf("plan", TASK, code=1))
        self.wf("scenario", TASK, "S37", "yes", "added", "--test", "another")
        self.assertEqual(config, (self.repo / ".git/config").read_bytes())
        self.wf("log", TASK, "reproduced", cwd=wt)
        self.assertIn("reproduced", self.wf("show", TASK))
        self.assertTrue(self.task.is_file())
        self.assertFalse((wt / "ob-workflow").exists())
        self.wf("config", "auto-deploy", "off", cwd=wt)
        self.assertEqual((self.state / "auto-deploy").read_text().strip(), "off")
        self.wf("config", "auto-deploy", "maybe", code=1)
        self.git("-C", wt, "add", matrix)
        snapshot(wt)
        self.wf("approve", TASK, "deploy", "one rollout", cwd=wt)
        self.assertEqual(self.data()["approvals"]["deploy"]["scope"], "one rollout")
        self.assertIn("deploy approval [live]", self.wf("show", TASK))
        for grant in (("mainnet", " "), ("deploy", TOKEN), ("keys", "never")):
            self.wf("approve", TASK, *grant, code=1)

    def test_scenario_lifecycle(self):
        self.new("--touches", "money")
        self.wf("done", TASK, "retry once")
        self.assertIn("S14 undecided", self.wf("plan", TASK, code=1))
        for s in self.data()["scenarios"]:
            self.wf("scenario", TASK, s, "no", "unaffected")
        self.wf("scenario", TASK, "S1", "yes", "retry")
        self.assertIn("names no test", self.wf("plan", TASK, code=1))
        self.wf("scenario", TASK, "S1", "yes", "retry", "--test", "retry.spec.ts > submits once")
        self.stage("app.ts", "export const changed = true\n")
        self.assertIn("PLAN REFUSED", self.wf("plan", TASK, code=1))
        self.git("restore", "--staged", "--worktree", "app.ts")
        self.wf("plan", TASK)
        self.stage("app.ts", "export const changed = true\n")
        self.wf("pass", TASK, "1", "--", "true", code=1)
        head = snapshot(self.repo)
        self.wf("pass", TASK, "1", "FAIL lint", code=1)
        self.wf("pass", TASK, "1", "--", "sh", "-c", "echo broken; exit 9", code=9)
        self.assertEqual(self.data()["done_means"][0]["exit"], 9)
        self.wf("pass", TASK, "1", "--", "echo", "verified")
        self.assertIn("verified", self.data()["done_means"][0]["evidence"])
        self.both()
        self.wf("ready", TASK, code=1)
        self.wf("proof", TASK, "S1", "invalid", code=1)
        self.wf("proof", TASK, "S2", "--", "true", code=1)
        self.wf("proof", TASK, "S1", "--", "false", code=1)
        self.assertIn("FAILED", self.wf("ready", TASK, code=1))
        self.wf("proof", TASK, "S1", "--", "true")
        self.assertIn("READY on commit", self.wf("ready", TASK))
        self.assertEqual(self.data()["ready"], head)
        self.wf("fail", TASK, "S1", "observed retry")
        self.assertFalse(self.data()["ready"])
        self.assertIn("S1 FAILED", self.wf("ready", TASK, code=1))
        self.wf("proof", TASK, "S1", "--", "true")
        self.wf("scenario", TASK, "S2", "no", "unchanged")
        self.assertFalse(self.data()["ready"])
        self.wf("ready", TASK, code=1)
        self.wf("plan", TASK, "--amend", "clarify pending")
        self.wf("ready", TASK)
        put(self.repo / "proof.log", "output")
        self.wf("ready", TASK, code=1)
        (self.repo / "proof.log").unlink()
        self.git("checkout", "-q", "-b", "feat/other")
        self.wf("ready", TASK, code=1)
        self.git("checkout", "-q", BRANCH)
        self.stage("app.ts", "Number(amount)")
        snapshot(self.repo)
        self.assertIn("STALE", self.wf("show", TASK))
        self.assertIn("another commit", self.wf("ready", TASK, code=1))
        self.assertIn("float-money", self.gates("inner", 1))

    def test_failed_and_revoked_done(self):
        self.small()
        self.both()
        for args, code in [(("--", "false"), 1), (("regression",), 0)]:
            self.wf("pass", TASK, "1", "--", "true")
            self.wf("ready", TASK)
            self.wf("pass" if code else "fail", TASK, "1", *args, code=code)
            self.assertIn("done 1 FAILED", self.wf("ready", TASK, code=1))
        log = self.task.with_name("progress.md")
        self.wf("pass", TASK, "1", "--", "true")
        log.unlink()
        log.mkdir()
        self.assertNotIn("one rollout", self.wf("approve", TASK, "deploy", "one rollout", code=1))
        self.assertFalse(self.data()["approvals"])
        self.assertNotIn("READY on", self.wf("ready", TASK, code=1))
        self.assertFalse(self.data()["ready"])

    def test_two_reviews_of_the_exact_commit(self):
        self.small()
        self.gates("inner")
        self.gates("outer")
        self.wf("pass", TASK, "1", "--", "true")
        self.wf("log", TASK, "reviewed twice")
        blocked = self.wf("ready", TASK, code=1)
        for reviewer in ("codex", "fresh"): self.assertIn(f"review {reviewer} FAILED or missing", blocked)
        old = self.git("rev-parse", "HEAD")
        wrong = old[:7] + ("0" if old[7] != "0" else "1") + old[8:]
        for verdict in ("PASS", "ISSUES on " + old, "no PASS on " + old, "PASS on " + wrong, "PASS on " + old[:6],
                        "PASSED on " + old, "PASS on another commit than " + old):
            self.assertIn("PASS on " + old[:7], self.wf("pass", TASK, "codex", "--manual", verdict, code=1), verdict)
        self.wf("pass", TASK, "codex", "--", "echo", old, code=1)
        self.wf("pass", TASK, "someone", "--manual", "PASS on " + old, code=1)
        self.wf("pass", TASK, "codex", "--manual", "PASS on " + old)
        self.assertIn("review fresh FAILED or missing", self.wf("ready", TASK, code=1))
        self.wf("pass", TASK, "fresh", "--manual", "PASS on " + old[:7] + ", two open points are in the list")
        self.assertRegex(self.wf("ready", TASK), r"(?s)MANUAL review codex.*MANUAL review fresh.*READY on commit")
        self.wf("fail", TASK, "fresh", "missed the retry")
        self.assertIn("review fresh FAILED", self.wf("ready", TASK, code=1))
        self.wf("pass", TASK, "fresh", "--manual", "PASS on " + old)
        self.stage("app.ts", "export const later = true\n")
        head = snapshot(self.repo)
        self.gates("inner")
        self.gates("outer")
        self.wf("pass", TASK, "1", "--", "true")
        self.assertRegex(self.wf("show", TASK), r"(?s)review codex STALE.*review fresh STALE")
        blocked = self.wf("ready", TASK, code=1)
        for reviewer in ("codex", "fresh"):
            self.assertIn(f"review {reviewer} passed on another commit", blocked)
            self.wf("pass", TASK, reviewer, "--manual", "PASS on " + old, code=1)
            self.wf("pass", TASK, reviewer, "--manual", "PASS on " + head)
        self.wf("ready", TASK)

    def test_runner_proof(self):
        self.small()
        for line in ("Ran 1 test in 0s\nOK (skipped=1)", "# tests 1\n# pass 0\n# skipped 1",
                     "ok 1 - sample.test.cjs\n# pass 1", "✔ sample.test.cjs (10ms)\nℹ pass 1",
                     " Tests  2 skipped (2)", " Tests  1 failed | 1 passed (2)"):
            self.assertIn("tests", self.wf("pass", TASK, "1", "--", "echo", line, code=1))
            self.assertFalse(self.data()["done_means"][0]["passes"])
        for line in ("Ran 2 tests in 0s\nOK (skipped=1)", "ℹ pass 1\nℹ fail 0", " Tests  1 passed (1)"):
            self.wf("pass", TASK, "1", "--", "echo", line)

    def test_records_refuse_secrets(self):
        self.small()
        for cmd in (["log"], ["fail","1"], ["pass","1","--manual"], ["done"], ["approve","deploy"]):
            self.assertNotIn(TOKEN, self.wf(cmd[0], TASK, *cmd[1:], TOKEN, code=1))
        self.assertNotIn(TOKEN, self.wf("pass", TASK, "1", "--", "sh", "-c", 'echo "ugk""_$(printf %028d 0)"', code=1))
        self.assertNotIn(TOKEN, self.wf("show", TASK))
        for name in ("progress.md", "task.json"):
            self.assertNotIn("ugk" + "_", self.task.with_name(name).read_text())

    def test_changed_paths_require_full_plan(self):
        self.new("--touches", "monney", code=1)
        self.small("test")
        self.stage("packages/money/refund.ts", "export const refund = 1")
        self.stage("apps/vault/unlock.ts", "unlock()")
        snapshot(self.repo)
        self.both()
        self.wf("pass", TASK, "1", "--", "true")
        other = self.scratch / "other"
        self.git("worktree", "add", "--detach", "-q", other)
        put(other / "tools/workflow/surfaces.txt", "")
        self.assertIn("complete the scenario table", run(other, "tools/workflow/bin/wf", "ready", TASK, check=False).stderr)
        self.assertIn("undecided", self.wf("plan", TASK, "--amend", "scope", code=1))

    def test_suite_output(self):
        put(self.tools / "tests/test_a.sh", "echo quiet")
        put(self.tools / "tests/test_b.sh", "echo diagnostic; exit 1")
        put(self.tools / "bin/codex-run", "#!/bin/sh\nexit 77")
        self.assertEqual(self.wf("test", code=1).splitlines(), [
            "PASS test_a.sh", "FAIL test_b.sh", "NOT RUN codex-run probe", "test_b.sh diagnostic",
            "tools/workflow/bin/wf test: 1 passed, 1 failed, 1 NOT RUN"])

        (self.tools / "tests/test_b.sh").unlink()
        ci = dict(GITHUB_ACTIONS="true", OB_OPERATOR_RUN="codex-run probe")
        self.assertIn("operator-run", self.wf("test", **ci))
        put(self.tools / "tests/test_a.sh", "exit 77")
        self.assertIn("NOT RUN test_a", self.wf("test", code=1, **ci))

    def test_harvest(self):
        row = json.dumps({"path":"send.ts", "state":"reviewed", "html_url":"https://example.test/review",
                          "body":"omit private prose"})
        self.wf("harvest", LIST="1", ROWS=row)
        records = self.state / "reviews.jsonl"
        saved = records.read_text()
        self.assertEqual(len(saved.splitlines()), 3)
        self.assertNotIn("private", saved)
        for listing in ("1", ""): self.wf("harvest", LIST=listing, ROWS="{", code=1)
        self.assertEqual(records.read_text(), saved)

class PullRequests(Repo):
    def pr(self, *args, code=0, command="pr", threads=None, **updates):
        data = dict(number=1, title="send", state="OPEN", isDraft=False, mergedAt=None, baseRefName="main",
                    headRefName=BRANCH, headRefOid=self.base, mergeable="MERGEABLE", reviewDecision="APPROVED",
                    statusCheckRollup=[{"name":"tests","status":"COMPLETED","conclusion":"SUCCESS"}],
                    body="Generated by Codex", mergeStateStatus="CLEAN")
        data.update(updates)
        argv = ["1", *args] if command == "pr" else [TASK, "1"]
        return self.wf(command, *argv, code=code, PR=json.dumps(data), THREADS=json.dumps(threads or []))

    def test_gates(self):
        self.pr()
        for update in ({"state":"CLOSED"}, {"isDraft":True}, {"mergeStateStatus":"BLOCKED"},
                       {"reviewDecision":"CHANGES_REQUESTED"}, {"mergeable":"CONFLICTING"}, {"title":TOKEN},
                       {"statusCheckRollup":[{"state":"SKIPPED"}]}, {"statusCheckRollup":[{"state":"FAILURE"}]}):
            self.pr(code=1, **update)
        self.pr(code=1, threads=[{"isResolved":False, "isOutdated":False, "comments":{"nodes":[{"path":"app.ts"}]}}])
        for check, status in [({"state":"FAILURE"}, 1), ({"status":"QUEUED"}, 3)]:
            result = self.pr(code=status, state="MERGED", mergedAt="now", statusCheckRollup=[check])
            self.assertNotIn("CLEAR", result)
        checks = [{"name":"lint","conclusion":"FAILURE"}, {"context":"build","state":"ERROR"}]
        self.assertRegex(self.pr(code=1, statusCheckRollup=checks), "lint.*build")
        self.pr(code=1, body=TOKEN)
        for body, code in [(TOKEN, 1), ("Summary", 0)]:
            self.assertEqual(run(self.repo, BIN / "wf", "pr", "-", stdin=body, check=False).returncode, code)
        self.pr(code=2, statusCheckRollup=[{"status":"COMPLETED"}])
        for update in ({"mergeStateStatus":"UNSTABLE"}, {"reviewDecision":"REVIEW_REQUIRED"},
                       {"statusCheckRollup":[]}, {"mergeable":None}, {"statusCheckRollup":[{"status":"QUEUED"}]}):
            self.pr(code=3, **update)

    def test_pr_bound_to_ready(self):
        self.small()
        self.pr(command="pr-set", code=1)
        self.wf("pass", TASK, "1", "--", "true")
        self.both()
        self.wf("ready", TASK)
        self.pr(command="pr-set", code=1, baseRefName="other")
        self.pr(command="pr-set")
        self.pr("--task", TASK)
        self.pr("--task="+TASK)
        for args in [("--task", ""), ("--taks", TASK)]: self.pr(*args, code=1)
        self.pr("--task", TASK, headRefName="other", code=1)
        self.pr("--task", TASK, state="MERGED", mergedAt="now", headRefName="other", code=1)
        self.wf("pr", "2", "--task", TASK, code=1)
        review = snapshot(self.repo, ref="refs/heads/review", GIT_AUTHOR_EMAIL="review@example.test")
        self.pr("--task", TASK, headRefOid=review, code=1)
        self.wf("fail", TASK, "1", "regression")
        self.pr("--task", TASK, code=1)
        self.pr(command="pr-set", code=1)

if __name__ == "__main__": unittest.main()

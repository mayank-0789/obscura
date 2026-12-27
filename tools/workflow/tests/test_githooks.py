from pathlib import Path
import os, sys, unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixtures import ARRAY, BRANCH, ROOT, TASK, TOKEN, Repo, git, put, run, snapshot

class Hooks(Repo):
    def setUp(self):
        super().setUp()
        self.dest = self.scratch / "local.git"
        git(self.scratch, "init", "--bare", "-q", self.dest)
        self.git("remote", "add", "local", str(self.dest))
        self.git("config", "core.hooksPath", ".project hooks")
        self.wf("hooks-install")
        self.wf("hooks-install")

    def hook(self, name, *args, repo=None, ok=True, stdin="", **env):
        result = run(repo or self.repo, "tools/workflow/githooks/" + name, *args, check=False, stdin=stdin, **env)
        return self.verdict(result, ok)

    def push(self, *args, ok=True):
        result = run(self.repo, "git", "push", "-q", "local", *args, check=False)
        return self.verdict(result, ok)

    def verdict(self, result, ok):
        self.assertEqual(result.returncode == 0, ok, result.stderr)
        if not ok: self.assertRegex(result.stderr, r"workflow|BLOCK|previous")
        self.assertNotIn(TOKEN, result.stderr)
        return result.stderr

    def test_index_not_working_copy(self):
        self.stage("app.ts", "Number(amount)")
        put(self.repo / "app.ts", "BigInt(amount)")
        self.assertIn("float-money", self.hook("pre-commit", ok=False))
        self.git("add", "app.ts")
        put(self.repo / "app.ts", "console.log(1)")
        self.hook("pre-commit")
        index = str(self.scratch / "alternate")
        self.git("read-tree", "HEAD", GIT_INDEX_FILE=index)
        self.git("add", "app.ts", GIT_INDEX_FILE=index)
        self.assertIn("debug-leftover", self.hook("pre-commit", ok=False, GIT_INDEX_FILE=index))

    def test_raw_blobs_in_all_checks(self):
        self.stage(".gitattributes", "*.data -diff")
        for i, prefix in enumerate(("", "binary\0", "text\r")):
            self.stage(f"sample{i}.data", prefix + TOKEN)
            self.assertIn("secret-literal", self.hook("pre-commit", ok=False))
            self.assertIn("FAIL secret scan", self.gates("inner", 1))
            snapshot(self.repo, ref="refs/heads/outgoing")
            self.assertIn("secret-literal", self.push("outgoing:review", ok=False))
            self.git("rm", "-qf", f"sample{i}.data")

    def test_reviewed_exception(self):
        real = mock.patch.dict(os.environ, OB_TEST_GITLEAKS=os.environ["OB_REAL_GITLEAKS"])
        real.start()
        self.addCleanup(real.stop)
        self.stage("app.ts", TOKEN)
        self.hook("pre-commit", ok=False)
        rule = '\n[[rules.allowlists]]\ncondition = "AND"\npaths = ["^app[.]ts$"]\nregexes = ["^ugk_x{28}$"]'
        self.stage("tools/workflow/gitleaks.toml", (ROOT / "gitleaks.toml").read_text() + rule)
        self.stage("app.ts", "\n" + TOKEN)
        self.hook("pre-commit")
        for path, text in [("app.ts", TOKEN+"x"), ("other.ts", TOKEN)]:
            self.stage(path, text)
            self.hook("pre-commit", ok=False)
            self.stage("app.ts", TOKEN)

    def test_protected_paths_and_scanner_failure(self):
        for path in (".env", "secrets/a", "test-keypair.json"):
            self.stage(path, "marker")
            self.assertIn("secret-path", self.hook("pre-commit", ok=False))
            self.git("rm", "-qf", path)
        self.stage("file", "safe")
        for exe in ("absent", "false"): self.hook("pre-commit", ok=False, OB_TEST_GITLEAKS=exe)

    def test_empty_remote(self):
        self.git("update-ref", "-d", "refs/remotes/origin/main")
        self.push(BRANCH)
        snapshot(self.repo, TOKEN)
        snapshot(self.repo)
        self.assertIn("commit message", self.push("HEAD:other", ok=False))

    def test_message(self):
        msg = self.scratch / "message"
        for secret in (TOKEN, ARRAY):
            put(msg, "fix send\n\n" + secret)
            self.assertEqual(run(self.repo, self.tools / "githooks/commit-msg", msg, check=False).returncode, 1)
        put(msg, "fix send\n\nGenerated with Claude Code\nCo-Authored-By: Codex")
        self.hook("commit-msg", msg)
        self.push(snapshot(self.repo, msg.read_text()) + ":refs/heads/review")

    def test_check_exact_pushed_history(self):
        self.stage("app.ts", "console.log(1)")
        ref = "refs/heads/other"
        snapshot(self.repo, ref=ref)
        self.git("restore", "--staged", "--worktree", "app.ts")
        self.assertIn("debug-leftover", self.push("other:next", ok=False))
        snapshot(self.repo, TOKEN, ref=ref, GIT_AUTHOR_EMAIL="review@example.test")
        self.assertIn("keypair", self.push("other:next", ok=False))
        self.stage("app.ts", "BigInt(amount)")
        snapshot(self.repo)
        self.push(BRANCH)
        self.push("--delete", BRANCH)
        self.stage("app.ts", "console.log(1)")
        snapshot(self.repo)
        self.stage("app.ts", "BigInt(amount)")
        snapshot(self.repo)
        self.push(BRANCH, ok=False)

    def test_ci_checks_intermediate_secrets(self):
        workflow = (ROOT.parents[1] / ".github/workflows/workflow.yml").read_text()
        for action in ("checkout", "setup-node"):
            self.assertRegex(workflow, "actions/" + action + "@[a-f0-9]{40} ")
        self.assertIn("fetch-depth: 0", workflow)
        for line in ("- run: tools/workflow/bin/wf test", "tools/workflow/bin/wf tools-install", "OB_OPERATOR_RUN: codex-run probe"):
            self.assertIn(line, workflow)
        script = workflow.split("run: |")[-1].split("- run: tools/workflow/bin/wf test")[0]
        self.stage("file.data", TOKEN)
        snapshot(self.repo)
        self.stage("file.data", "safe")
        snapshot(self.repo)
        r = run(self.repo, "bash", "-e", "-c", script, BASE=self.base, check=False)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("secret-literal", r.stdout)

    def test_main(self):
        self.small("test")
        self.stage("app.ts", "BigInt(amount)")
        tip = snapshot(self.repo)
        self.assertIn("approval", self.push("HEAD:main", ok=False))
        self.wf("approve", TASK, "deploy", "one release")
        self.push("HEAD:main", ok=False)
        self.wf("pass", TASK, "1", "--", "true")
        self.both()
        self.wf("ready", TASK)
        snapshot(self.repo, ref="refs/heads/other")
        self.push("other:main", ok=False)
        self.push("HEAD:main")
        snapshot(self.repo)
        self.push("HEAD:main", ok=False)
        self.assertIn("overwrite", self.hook("pre-push", ok=False, stdin=f"HEAD {self.base} refs/heads/main {tip}\n"))
        self.hook("pre-push", ok=False, stdin=f"(delete) {'0'*len(tip)} refs/heads/main {tip}\n")

    def test_chain_and_worktree(self):
        self.assertEqual(self.git("config", "--get", "core.hooksPath"), "tools/workflow/githooks")
        self.assertEqual(self.git("config", "--get", "wf.prevHooksPath"), ".project hooks")
        wt = self.scratch / "linked checkout"
        self.git("worktree", "add", "-q", "-b", "feat/linked", wt)
        for d, label in [(wt / ".project hooks", "previous"), (self.repo / ".git/hooks", "default")]:
            for name in ("pre-commit", "commit-msg", "pre-push"):
                hook = d / name
                put(hook, "#!/bin/sh\necho " + label + ' "$@" >> trace\n' +
                    ("cat >> trace\n" if name == "pre-push" else ""))
                hook.chmod(0o755)
        put(wt / "app.ts", "console.log(1)")
        git(wt, "add", "app.ts")
        self.hook("pre-commit", repo=wt, ok=False)
        put(wt / "msg", "fix")
        self.hook("commit-msg", "msg", repo=wt)
        line = f"HEAD {self.base} refs/heads/linked {'0'*len(self.base)}\n"
        self.hook("pre-push", "local", "here", repo=wt, stdin=line)
        self.assertEqual((wt / "trace").read_text(),
                         "previous\ndefault\nprevious msg\ndefault msg\nprevious local here\n" + line +
                         "default local here\n" + line)
        put(wt / ".project hooks/commit-msg", "#!/bin/sh\necho previous >&2\nexit 1\n")
        self.hook("commit-msg", "msg", repo=wt, ok=False)
        self.assertFalse((self.repo / "trace").exists())

    def test_previous_hook_runs_first(self):
        old = self.repo / ".project hooks/pre-commit"
        put(old, "#!/bin/sh\necho 'console.debug(true)' > app.ts\ngit add app.ts\n")
        old.chmod(0o755)
        self.assertIn("debug-leftover", self.hook("pre-commit", ok=False))

    def test_merge_resolution(self):
        self.stage("app.ts", "export const b = 1\n")
        side = snapshot(self.repo, ref="refs/heads/side")
        self.stage("app.ts", "export const a = 1\n")
        snapshot(self.repo)
        put(self.repo / ".git/MERGE_HEAD", side + "\n")
        self.stage("app.ts", "export const c = 1 // OB-123\n")
        self.hook("pre-commit", ok=False)
        self.stage("app.ts", "export const c = 1\n")
        self.hook("pre-commit")

if __name__ == "__main__": unittest.main()

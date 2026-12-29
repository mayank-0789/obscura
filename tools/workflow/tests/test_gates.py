import json, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixtures import TASK, TOKEN, Repo, put, run, snapshot
import state

class Gates(Repo):
    def setUp(self):
        super().setUp()
        self.small()

    def enable(self, *gates):
        self.stage("tools/workflow/gates.txt", "\n".join(["diff-check", "secret scan", *gates]))
        snapshot(self.repo)

    def test_missing_and_dirty_rerun(self):
        self.wf("pass", TASK, "1", "--", "true")
        self.assertIn("gates inner", self.wf("ready", TASK, code=1))
        self.assertIn("lint not switched on yet", self.gates("inner"))
        self.assertIn("gates outer", self.wf("ready", TASK, code=1))
        self.both()
        self.wf("ready", TASK)
        put(self.repo / "example", TOKEN)
        self.assertIn("FAIL secret scan", self.gates("inner", 1))
        self.assertFalse(self.data()["ready"])
        (self.repo / "example").unlink()
        self.wf("ready", TASK, code=1)
        self.gates("inner")
        self.wf("ready", TASK)
        put(self.repo / "package.json", "{")
        self.gates("inner", 1)
        (self.repo / "package.json").unlink()
        self.assertFalse(self.task.with_name("inner.json").exists())
        self.wf("ready", TASK, code=1)

    def test_wrong_head_and_missing_gate(self):
        self.wf("pass", TASK, "1", "--", "true")
        self.both()
        file = self.task.with_name("inner.json")
        data = json.loads(file.read_text())
        for change, why in [({"head":"old"}, "this commit"), ({"passed":["diff-check"]}, "secret scan missing")]:
            put(file, json.dumps(data | change))
            self.assertIn(why, self.wf("ready", TASK, code=1))
        put(file, json.dumps(data | {"failed":["secret scan"]}))
        self.assertIn("invalid approval or waiver", self.wf("waive", TASK, "secret scan", "test", code=1))
        self.wf("ready", TASK, code=1)

    def test_registered_policy_and_waivers(self):
        wt = self.scratch / "second"
        self.git("worktree", "add", "-q", "-b", "fix/other", wt)
        self.enable("ob-verify")
        self.wf("pass", TASK, "1", "--", "true")
        self.gates("inner")
        self.assertIn("FAIL ob-verify", self.gates("outer", 1))
        self.reviewed()
        self.wf("ready", TASK, code=1)
        self.assertIn("ob-verify failed", run(wt, "tools/workflow/bin/wf", "ready", TASK, check=False).stderr)
        self.wf("waive", TASK, "unknown", "test", code=1)
        self.wf("waive", TASK, "ob-verify", "first vault baseline")
        self.assertIn("WAIVED ob-verify first vault baseline", self.wf("ready", TASK))
        result = self.task.with_name("outer.json")
        put(result, json.dumps(json.loads(result.read_text()) | {"run":"different"}))
        self.wf("ready", TASK, code=1)
        for interrupted in (False, True):
            self.wf("waive", TASK, "ob-verify", "new result")
            if interrupted: put(self.repo / "package.json", "{")
            self.gates("outer", 1)
            self.assertFalse(self.data()["waivers"])
            self.wf("ready", TASK, code=1)

    def test_configured_and_conditional(self):
        pnpm = self.fake.with_name("pnpm")
        put(pnpm, '#!/bin/sh\necho "$@" >> ../calls\ncase "$2" in lint) exit 1;; test:*) echo "No test files found";; esac\n')
        pnpm.chmod(0o755)
        scripts = dict.fromkeys(("lint", "typecheck", "test:changed", "test:mutation"), "fixture")
        self.stage("package.json", json.dumps(dict(scripts=scripts)))
        self.stage("pnpm-lock.yaml", "packages: {}")
        for path in ("apps/pay", "packages/refunds", "packages/rail-adapter", "packages/money", "apps/vault", "packages/x402"):
            self.assertTrue(state.surfaces([path + "/src/a.ts"]), path)
        for path in ("apps/app", "packages/look", "packages/safe-page"):
            self.assertIn("vault", state.surfaces([path + "/src/a.ts"]), path)
        for path in ("sendPayment.ts", "refundFlow.ts", "PayButton.tsx", "send.ts", "send-now.ts"):
            self.assertIn("money", state.surfaces([path]))
        self.enable("lint", "typecheck", "changed tests", "mutation tests", "dependency audit")
        output = self.gates("inner", 1)
        self.assertIn("FAIL lint", output)
        self.assertIn("FAIL changed tests", output)
        self.stage("apps/pay/src/a.ts", "export const retries = 2")
        self.assertIn("FAIL mutation tests", self.gates("outer", 1))
        calls = (self.scratch / "calls").read_text()
        for command in ("run lint", "run typecheck", "run test:changed", "run test:mutation", "audit"):
            self.assertIn(command, calls)

    def test_outer_verifier_cannot_disappear(self):
        runner = self.repo / ".claude/skills/ob-verify/run.sh"
        put(runner, '#!/bin/sh\ntest "$*" = "verify OB-123 lock apps/vault/dist" && test -d apps/vault/dist\n')
        runner.chmod(0o755)
        self.git("add", runner)
        dist = self.repo / "apps/vault/dist"
        dist.mkdir(parents=True)
        self.enable("ob-verify", "mutation tests")
        self.assertIn("PASS ob-verify", self.gates("outer"))
        dist.rmdir()
        self.assertIn("FAIL ob-verify", self.gates("outer", 1))
        self.assertIn("ob-verify failed", self.wf("ready", TASK, code=1))

    def test_doctor_does_not_pass_with_readable_or_missing_marker(self):
        self.assertIn("unproved", self.wf("doctor", code=1, HOME=str(self.scratch)))
        put(self.scratch / ".ob-sandbox-test/marker", "harmless")
        self.assertIn("readable", self.wf("doctor", code=1, HOME=str(self.scratch)))

if __name__ == "__main__": unittest.main()

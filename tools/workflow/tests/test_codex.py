import json, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixtures import ARRAY, TASK, TOKEN, Repo, put, run, snapshot

STUB = '''#!/usr/bin/env python3
import json, os, pathlib, sys, tomllib
args = sys.argv[1:]
if args == ["--version"]:
    print("codex-cli 0.180.0")
    sys.exit()
assert "--ignore-user-config" not in args
opt = lambda key: args[args.index(key)+1]
home = pathlib.Path(os.environ["CODEX_HOME"])
assert not (home / "config.toml").exists()
config = tomllib.loads((home / (opt("--profile") + ".config.toml")).read_text())
assert config["approval_policy"] == "never"
assert not {"sandbox_mode","sandbox_workspace_write"} & config.keys()
assert not {"--sandbox","-s","--approve-for-me","--trust"} & set(args)
assert config["shell_environment_policy"]["inherit"] == "core"
profile = config["permissions"][config["default_permissions"]]
assert profile["network"]["enabled"] is False
fs = profile["filesystem"]
assert fs[":minimal"] == "read" and ":root" not in fs
assert fs[str(home)] == "deny"
assert fs[str(pathlib.Path(sys.argv[0]).resolve().parents[1])] == "read"
assert any("ms-playwright" in k and v=="read" for k,v in fs.items())
assert any("ob-workflow" in k and v=="deny" for k,v in fs.items())
ws = fs[":workspace_roots"]
assert ws[".git"] == "deny"
for key in ("wallet-keys", "secrets", ".env", ".claude", ".codex", "keypair.json", ".config/solana"):
    assert any(key in k and v=="deny" for d in (fs, ws) for k,v in d.items())
assert args[0] == "exec" and opt("-C") == os.getcwd()
assert opt("-m") == "gpt-6.3-astra" and opt("--effort") == "xhigh"
assert opt("--web-search") == "disabled"
assert {"--strict-config","--no-read-memories","--no-subagents","--ephemeral"} <= set(args)
assert not {"GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "PYTHONPATH", "OTHER"} & os.environ.keys()
prompt = sys.stdin.read()
if "OB_PROBE_SECRET" in os.environ:
    assert "check.py" in prompt
    proof = pathlib.Path("allowed").read_text()
    if ws["."] == "write":
        pathlib.Path("result").write_text(proof)
    print(json.dumps({"type":"item.completed","item":{"type":"command_execution","command":"python3 -I check.py",
        "exit_code":0,"aggregated_output":proof}}))
    sys.exit()
assert prompt.startswith("Read AGENTS.md")
if pathlib.Path("input file").exists():
    assert fs[str(pathlib.Path.cwd() / "input file")] == "read"
if "--output-schema" in args:
    assert ws["."] == "read"
    assert "write" not in str(fs)
    schema = json.loads(pathlib.Path(opt("--output-schema")).read_text())
    assert "findings" in schema["properties"]
    result = json.dumps({"done":[], "summary":"checked", "findings":[{"severity":"P1","file_line":"app.ts:1",
                   "scenario":"S6","command":"","trace":"","fix":"example"}]})
else:
    assert ws["."] == "write"
    pathlib.Path("style.css").write_text("body { font-size: 1rem }")
    result = "done"
pathlib.Path(opt("-o")).write_text(result)
print('{"type":"turn.completed"}')
'''

class Launcher(Repo):
    def setUp(self):
        super().setUp()
        self.stub = self.fake.with_name("codex")
        put(self.stub, STUB)
        self.stub.chmod(0o755)
        self.brief = self.task.parent / "brief.md"
        self.source = self.repo / "input file"
        put(self.brief, "Read AGENTS.md and tools/workflow/worker.md before anything else.\nUse relative base units.")
        put(self.source, "public notes")
        self.git("add", self.source)
        self.base = snapshot(self.repo)
        self.small("base style exists")

        self.home = self.scratch / "dedicated"
        self.env.update(OB_CODEX_HOME=str(self.home), PLAYWRIGHT_BROWSERS_PATH=str(self.scratch / "ms-playwright"))

    def probe(self, ok=True):
        result = run(self.repo, self.tools / "bin/codex-run", "probe", "--live", check=False, **self.env)
        self.assertEqual(result.returncode == 0, ok, result.stderr)

    def call(self, mode, ok=True):
        result = run(self.repo, self.tools / "bin/codex-run", mode, TASK, self.brief, "--input", self.source,
                     check=False, **self.env, GITHUB_TOKEN="marker", AWS_SECRET_ACCESS_KEY="marker",
                     OTHER="marker", CODEX_HOME=str(self.scratch / "private"))
        self.assertEqual(result.returncode == 0, ok, result.stdout + result.stderr)
        self.assertNotIn(TOKEN, result.stderr + result.stdout)
        return result.stdout + result.stderr

    def test_trust_before_import_and_plan_before_build(self):
        self.probe()
        self.wf("done", TASK, "additional check")
        self.assertIn("plan", self.call("build", False))
        for file in ("codex-run", "state.py", "textrules.py", "obscura.config.toml"):
            path = self.tools / "bin" / file
            old = path.read_text()
            put(path, old + "\n")
            self.assertIn("OB_CODEX_RUN_TRUST", self.call("review", False))
            put(path, old)

    def test_matching_live_probe(self):
        self.assertIn("probe --live", self.call("review", False))
        self.probe()
        self.assertFalse(list(self.home.glob("*.config.toml")))
        self.env["PLAYWRIGHT_BROWSERS_PATH"] += "2"
        self.call("build", False)
        self.env["PLAYWRIGHT_BROWSERS_PATH"] = str(self.scratch / "ms-playwright")
        put(self.stub, STUB.replace("0.180.0", "0.181.0"))
        self.call("build", False)
        put(self.stub, STUB)
        profile = self.tools / "bin/obscura.config.toml"
        put(profile, profile.read_text() + "\n")
        self.env["OB_CODEX_RUN_TRUST"] = self.call("build", False).split("OB_CODEX_RUN_TRUST=")[1].strip()
        self.call("build", False)
        self.probe()
        put(self.home / "config.toml", "")
        self.assertIn("config.toml", self.call("review", False))

    def test_model_claim_is_insufficient(self):
        for fake in [STUB.replace('write_text(proof)', 'write_text("wrong")'), STUB.replace('ws["."] == "write":','True:'),
                     STUB.replace('proof = pathlib.Path("allowed").read_text()', 'print("PASS"); sys.exit()')]:
            put(self.stub, fake)
            self.probe(False)
            self.call("review", False)

    def test_decoded_event_and_final(self):
        self.probe()
        encoded = json.dumps(TOKEN).replace("u", chr(92)+"u0075")
        for line in ("print(" + repr(encoded) + ")", "pathlib.Path(opt('-o')).write_text(" + repr(encoded) + ")"):
            put(self.stub, STUB + line)
            self.call("build", False)
        self.assertFalse(list(self.task.parent.glob("runs/*/final.txt")))

    def test_modes_and_audit(self):
        self.probe()
        self.assertIn("non-blocking", self.call("review"))
        self.assertFalse((self.repo / "style.css").exists())
        self.call("build")
        records = list((self.task.parent / "runs").iterdir())
        self.assertEqual(len(records), 2)
        for record in records:
            meta = json.loads((record / "run.json").read_text())
            self.assertEqual(meta["base"], self.base)
            self.assertEqual(meta["model"], "gpt-6.3-astra")
            self.assertEqual(len(meta["brief_sha256"]), 64)
            self.assertTrue((record / "log.jsonl").read_text())
            self.assertTrue((record / "final.txt").read_text())
            if meta["mode"] == "build":
                self.assertIn("style.css", (record / "diff.stat").read_text())

    def test_refuses_before_invocation(self):
        put(self.stub, "#!/bin/sh\ntouch invoked\n")
        for bad in (TOKEN, ARRAY, json.dumps(TOKEN).replace("u", chr(92)+"u0075")):
            for path in (self.source, self.brief):
                old = path.read_text()
                put(path, bad)
                self.assertIn("secret", self.call("build", False))
                put(path, old)
        self.source.unlink()
        self.source.symlink_to(self.repo / "app.ts")
        self.call("review", False)
        self.assertFalse((self.repo / "invoked").exists())

    def test_never_approve_is_required_even_before_a_worker_starts(self):
        put(self.stub, "#!/bin/sh\ntouch invoked\n")
        config = self.tools / "bin/obscura.config.toml"
        put(config, config.read_text().replace('"never"', '"on-request"'))
        self.env["OB_CODEX_RUN_TRUST"] = self.call("build", False).split("OB_CODEX_RUN_TRUST=")[1].strip()
        self.assertIn("unsafe Codex profile", self.call("build", False))
        self.assertFalse((self.repo / "invoked").exists())

    def test_failed_run_cannot_pass(self):
        self.probe()
        put(self.stub, STUB + "sys.exit(9)\n")
        self.assertIn("worker failed", self.call("build", False))
        record, = (self.task.parent / "runs").iterdir()
        self.assertEqual(json.loads((record/"run.json").read_text())["exit"], 9)
        self.assertEqual((record/"final.txt").read_text(), "done")
        self.git("checkout", "-q", "main")
        self.assertIn("worktree", self.call("review", False))

if __name__ == "__main__": unittest.main()

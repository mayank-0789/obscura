"""Offline Git fixtures. Build synthetic objects with plumbing, never commit in the checkout."""
import json, os, shutil, subprocess, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BIN = ROOT / "bin"
sys.path.insert(0, str(BIN))
TOKEN = "ugk" + "_" + "x" * 28
ARRAY = json.dumps(list(range(64)))
TASK = "OB-123"
BRANCH = "feat/send"

def put(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value)

def run(cwd, *command, stdin="", check=True, **env):
    return subprocess.run(command, cwd=cwd, input=stdin, capture_output=True, text=True,
                          env={**os.environ, **env}, check=check)

def git(cwd, *args, **kwargs):
    return run(cwd, "git", *args, **kwargs).stdout.strip()

def snapshot(repo, message="fixture", parents=None, ref="HEAD", **env):
    tree = git(repo, "write-tree")
    if parents is None:
        parents = [git(repo, "rev-parse", "HEAD")]
    args = [arg for parent in parents for arg in ("-p", parent)]
    oid = git(repo, "commit-tree", tree, *args, stdin=message, **env)
    git(repo, "update-ref", ref, oid)
    return oid

class Repo(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory(prefix="ob tools ")
        self.addCleanup(work.cleanup)
        self.scratch = Path(work.name).resolve()
        self.repo = self.scratch / "project"
        self.tools = self.repo / "tools/workflow"
        git(self.scratch, "init", "-q", "-b", "main", self.repo)
        self.git("config", "user.name", "fixture")
        self.git("config", "user.email", "builder@example.test")
        for d in ("bin", "githooks"):
            shutil.copytree(ROOT / d, self.tools / d, ignore=shutil.ignore_patterns("__pycache__"))
        for source in [*ROOT.glob("*.txt"), ROOT / "worker.md", ROOT / "scenarios.md", ROOT / "gitleaks.toml"]:
            shutil.copy(source, self.tools)
        put(self.tools / "gates.txt", "diff-check\nsecret scan\n")
        put(self.repo / "AGENTS.md", "Shared rules")
        put(self.repo / ".gitignore", "__pycache__/\n")
        put(self.repo / "app.ts", "export const ready = true\n")
        self.git("add", "-A")
        self.base = snapshot(self.repo, parents=[])
        self.git("update-ref", "refs/remotes/origin/main", self.base)
        self.git("checkout", "-q", "-b", BRANCH)
        self.state = self.repo / ".git/ob-workflow"
        self.task = self.state / "tasks" / TASK / "task.json"
        self.fake = self.scratch / "bin/gh"
        put(self.fake, """#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
if args[:2] == ["api", "graphql"]:
    print(json.dumps({"data":{"repository":{"pullRequest":{"reviewThreads":{
        "pageInfo":{"hasNextPage":False}, "nodes":json.loads(os.environ.get("THREADS","[]"))}}}}}))
else:
    key = {"pr view":"PR", "pr list":"LIST"}.get(" ".join(args[:2]), "ROWS")
    print(os.environ.get(key, ""))
""")
        self.fake.chmod(0o755)
        self.env = dict(PATH=str(self.fake.parent) + os.pathsep + os.environ["PATH"])

    def git(self, *args, **kwargs):
        return git(self.repo, *args, **kwargs)

    def wf(self, *args, code=0, cwd=None, **env):
        result = run(cwd or self.repo, self.tools / "bin/wf", *args, check=False, **self.env, **env)
        self.assertNotIn("Traceback", result.stderr)
        self.assertEqual(result.returncode, code, (args[:2], result.stdout, result.stderr))
        return result.stdout + result.stderr

    def new(self, *args, task=TASK, branch=BRANCH, wt=None, **kwargs):
        return self.wf("new", task, "--type", "feature", "--branch", branch, "--worktree",
                       wt or self.repo, *args, **kwargs)

    def small(self, check="visible"):
        self.new("--size", "small", "style")
        self.wf("done", TASK, check)
        self.wf("plan", TASK)

    def stage(self, path, source):
        put(self.repo / path, source)
        self.git("add", "--", path)

    def data(self):
        return json.loads(self.task.read_text())

    def gates(self, tier, code=0):
        result = run(self.repo, self.tools / "bin/gates", tier, check=False, **self.env)
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        self.assertNotIn(TOKEN, result.stdout + result.stderr)
        return result.stdout

    def both(self):
        self.gates("inner")
        self.gates("outer")
        self.reviewed()

    def reviewed(self):
        head = self.git("rev-parse", "--short=7", "HEAD")
        for reviewer in ("codex", "fresh"): self.wf("pass", TASK, reviewer, "--manual", "PASS on " + head)

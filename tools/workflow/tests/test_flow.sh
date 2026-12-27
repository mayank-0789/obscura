#!/bin/bash
set -eu
python3 -I -B - <<'PY'
import os, sys, shutil
sys.path.insert(0, "tools/workflow/tests")
from test_codex import Launcher, TASK
from fixtures import run, snapshot
from test_verify import check, SKILL, SOURCE

flow = Launcher()
try:
    flow.setUp()
    flow.wf("hooks-install")
    shutil.copytree(SOURCE, flow.repo / SKILL)
    shutil.copytree(SOURCE / "fixture", flow.repo / "preview")
    with (flow.repo / "preview/index.html").open("a") as page: page.write('<link rel="stylesheet" href="/style.css">')
    (flow.repo / "preview/style.css").write_text("body { font-size: 16px }")
    flow.git("add", SKILL, "preview")
    base = snapshot(flow.repo)
    for ref in ("refs/heads/main", "refs/remotes/origin/main"):
        flow.git("update-ref", ref, base)
    flow.stub.write_text(flow.stub.read_text().replace("style.css", "preview/style.css"))
    flow.wf("scenario", TASK, "S6", "yes", "vault styles", "--test", "unlock and relock")
    flow.wf("plan", TASK, "--amend", "include vault journey")
    flow.probe()
    flow.call("review")
    flow.wf("log", TASK, "simulated plan approved")
    flow.call("build")
    flow.gates("inner")
    flow.git("add", "preview/style.css")
    run(flow.repo, flow.tools / "githooks/pre-commit")
    snapshot(flow.repo)
    flow.both()
    flow.env["PLAYWRIGHT_BROWSERS_PATH"] = os.environ["PLAYWRIGHT_BROWSERS_PATH"]
    check(flow.repo, 0, "Baseline recorded", "baseline", TASK, "preview")
    flow.wf("pass", TASK, "1", "--", "grep", "-q", "1rem", "preview/style.css")
    flow.wf("proof", TASK, "S6", "--", str(SKILL / "run.sh"), "verify", TASK, "lock", "preview")
    flow.assertIn("READY on commit", flow.wf("ready", TASK))
finally:
    flow.doCleanups()
PY

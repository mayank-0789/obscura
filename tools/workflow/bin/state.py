"""Clone-local workflow state. Approvals follow the task's checked-out branch and worktree."""
import fcntl, json, os, tempfile, re, subprocess, time
from contextlib import contextmanager
from pathlib import Path
from textrules import checked_json

TASK_ID = re.compile(r"OB-[0-9]+")
KINDS = ("deploy", "mainnet")
TTL = 24 * 60 * 60

def git(where, *args):
    result = subprocess.run(["git", "-C", where, *args], capture_output=True, text=True)
    return result.stdout.strip() if result.returncode == 0 else ""

def directory(where):
    common = git(where, "rev-parse", "--git-common-dir")
    if not common: raise ValueError("run inside the project checkout")
    return (Path(where) / common).resolve() / "ob-workflow"

def auto_deploy(where):
    try: return (directory(where) / "auto-deploy").read_text().strip() != "off"
    except (ValueError, OSError): return True

def write(path, data, message=""):
    checked_json([data, message])
    if message:
        with path.with_name("progress.md").open("a") as log:
            log.write(message)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as tmp:
        json.dump(data, tmp, indent=1)
    os.replace(tmp.name, path)

@contextmanager
def locked(folder):
    with open(folder / ".lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield

def mapping(root, branch):
    return directory(root) / "branches" / branch

def current(expected=None, where="."):
    root = Path(git(where, "rev-parse", "--show-toplevel")).resolve()
    branch = git(where, "branch", "--show-current")
    link = mapping(root, branch)
    task_id = link.read_text().strip() if link.is_file() else ""
    if not link.is_file() and expected is None: return None, {"touches": []}
    if not TASK_ID.fullmatch(task_id) or expected and expected != task_id:
        raise ValueError("use the registered task worktree")
    folder = directory(root) / "tasks" / task_id
    task = json.loads((folder / "task.json").read_text())
    if task["task"] != task_id or task["branch"] != branch or Path(task["worktree"]) != root:
        raise ValueError("wrong task worktree or branch")
    return folder, task

def matches(task, p):
    return task.get("ready") and (task["branch"], "main", task["ready"]) == (p["headRefName"], p["baseRefName"], p["headRefOid"])

def approved(where, kind=None, pr=None, tip=None):
    try:
        _, task = current(where=where)
        head = git(where, "rev-parse", "HEAD")
        if not head or (pr is not None or tip is not None) and task.get("ready") != head: return False
        if pr is not None and (not task["pr"] or str(task["pr"]) != str(pr)): return False
        if tip is not None and tip != head: return False
        if not kind: return True
        record = task["approvals"][kind]
        return (record["task"] == task["task"] and record["branch"] == task["branch"] and record["head"] == head
                and record["kind"] == kind and bool(record["scope"].strip()) and 0 <= time.time() - record["at"] < TTL)
    except (KeyError, ValueError, TypeError, AttributeError, OSError):
        return False

def policy(root, file):
    return (Path(root) / "tools/workflow" / file).read_text()

def surface_table(root):
    return dict(line.split() for line in policy(root, "surfaces.txt").splitlines() if not line.startswith("#"))

TIERS = {"inner": ("diff-check", "secret scan", "lint", "typecheck", "changed tests"),
         "outer": ("ob-verify", "mutation tests", "dependency audit")}

def enabled(root="."):
    names = set(policy(root, "gates.txt").splitlines())
    if not {"diff-check", "secret scan"} <= names <= set(TIERS["inner"] + TIERS["outer"]):
        raise ValueError("invalid gates.txt")
    return names

def surfaces(files, root="."):
    files = [re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", "-", f) for f in files]
    return {name for name, pattern in surface_table(root).items() if any(
        re.search(r"(?:^|[/._-])" + pattern + r"(?=$|[/._-])", f, re.I) for f in files)}

def test_failure(output, required=False):
    output = re.sub(r"\x1b\[[\d;]*m", "", output)
    vitest = re.findall(r"(?m)^\s*Tests\s+(.+)", output)
    node = re.findall(r"(?m)^[#ℹ]\s+(pass|fail|cancelled) (\d+)", output)
    files = re.findall(r"(?m)^(?:ok \d+ - |✔ ).+\.[cm]?[jt]s(?: \([\d.]+ms\))?$", output)
    python = re.findall(r"(?m)^Ran (\d+) tests? in ", output)
    if re.search(r"(?i)\bno test(?: files|s) (?:found|were found)", output): return "no tests found"
    if not (required or vitest or node or python): return
    if (any(re.search(r"[1-9]\d* failed", line) for line in vitest) or re.search(r"(?m)^FAILED\b", output)
            or any(kind != "pass" and int(n) for kind, n in node)):
        return "tests failed"
    if not (any(re.search(r"[1-9]\d* passed", line) for line in vitest)
            or sum(int(n) for kind, n in node if kind == "pass") > len(files)
            or sum(map(int, python)) > sum(map(int, re.findall(r"skipped=(\d+)", output)))):
        return "no passing tests ran"

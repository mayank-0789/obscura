"""Compare two independent Lane A runs and publish proof only for a clean commit."""
import hashlib, json, os, re, subprocess, sys, tempfile, tarfile
from pathlib import Path

HERE = Path(__file__).resolve().parent

def stop(message, code=2):
    print(message, file=sys.stderr)
    raise SystemExit(code)

def git(where, *args):
    return subprocess.check_output(["git", "-C", where, *args], text=True).strip()

def common(root):
    return (root / git(root, "rev-parse", "--git-common-dir")).resolve()

def snapshot(root):
    head = git(root, "rev-parse", "HEAD")
    if git(root, "status", "--porcelain", "--untracked-files=all"):
        stop("EXPLORATORY — uncommitted changes, no proof", 5)
    return head

def main_ref(root):
    for ref in ("refs/remotes/origin/main", "refs/heads/main"):
        if subprocess.run(["git", "-C", root, "show-ref", "--verify", "--quiet", ref]).returncode == 0: return ref
    stop("NO BASELINE — no local main reference", 4)

def built_folder(root, commit, location, export):
    with tempfile.TemporaryFile() as archive:
        subprocess.run(["git", "-C", root, "archive", commit], stdout=archive, check=True)
        archive.seek(0)
        with tarfile.open(fileobj=archive) as tree:
            if any(member.issym() or member.islnk() for member in tree):
                stop("Only regular build inputs are supported")
            tree.extractall(export, filter="data")
    folder = export / location
    if folder.name == "dist":
        project = "./" + str(folder.parent.relative_to(export))
        for args in (["install", "--frozen-lockfile", "--offline", "--ignore-scripts"], ["--filter", project+"...", "run", "build"]):
            subprocess.run(["pnpm", *args], cwd=export, check=True, timeout=120, capture_output=True)
    if folder.resolve() != folder or (folder / "headers.json").is_symlink(): stop("Unexpected build link")
    if not (folder / "index.html").is_file(): stop("Missing built index.html")
    return folder

def read_runs(folder, commit, name, location):
    runs = []
    for path in folder.iterdir():
        run = json.loads((path / "verification.json").read_text())
        if run["runId"] != path.name or run["commit"] != commit or run["journey"] != name or run["app"] != location:
            stop("Bundle does not match this run")
        if not isinstance(run["signatures"], list) or not re.fullmatch("[0-9a-f]{64}", run["headers"]):
            stop("Invalid proof manifest")
        if not run["signatures"]:
            if not run["titles"] or any(not (path / f"{i}.png").is_file() for i in range(len(run["titles"]))):
                stop("Missing proof screenshot")
        runs.append(run)
    if len(runs) != 2 or runs[0]["runId"] == runs[1]["runId"]: stop("Two distinct runs required")
    return runs

def baseline(path, base, journey, app):
    try:
        data = json.loads(path.read_text())
        if (data["commit"] == base and data["journey"] == journey and data["app"] == app
                and data["signatures"] in ([], ["journey"])
                and re.fullmatch("[0-9a-f]{64}", data["headers"])):
            return data["headers"]
    except (FileNotFoundError, ValueError, KeyError, TypeError):
        pass
    return ""

def main(args):
    if len(args) != 4 or args[0] not in ("baseline", "verify"):
        stop("Usage: run.sh baseline|verify OB-123 journey built-folder")
    mode, task, name, directory = args
    if not re.fullmatch(r"OB-[0-9]+", task) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", name):
        stop("Invalid task or journey")
    root = Path(git(HERE, "rev-parse", "--show-toplevel"))
    state = common(root) / "ob-workflow/tasks" / task / "verify" / name
    state.mkdir(parents=True, exist_ok=True)
    record = state / "baseline.json"
    head = snapshot(root)
    merge = git(root, "merge-base", head, main_ref(root))
    commit = merge if mode == "baseline" else head
    location = str(Path(directory))
    if not re.fullmatch(r"[\w.-]+(?:/[\w.-]+)*", location) or ".." in Path(location).parts or Path(location).is_absolute():
        stop("Use a repo-relative build path")
    if location.startswith(".claude/skills/ob-verify/fixture"):
        stop("EXPLORATORY — bundled fixture cannot earn proof", 5)
    print("App", location)
    script = HERE / "journeys" / (name + ".mjs")
    git(root, "ls-files", "--error-unmatch", "--", script)
    journey = hashlib.sha256(script.read_bytes()).hexdigest()
    if mode == "baseline": record.unlink(missing_ok=True)
    expected = baseline(record, merge, journey, location) if mode == "verify" else ""
    with tempfile.TemporaryDirectory(dir=state) as tmp, tempfile.TemporaryDirectory() as export:
        tmp = Path(tmp)
        build = built_folder(root, commit, location, Path(export).resolve())
        runs = tmp / "runs"
        runs.mkdir()
        subprocess.run(["node", HERE / "lane.cjs", build, script, runs, commit, expected, location], check=True, timeout=60)
        if snapshot(root) != head: stop("HEAD moved during verification, no proof")
        first, second = read_runs(runs, commit, name, location)
        proof = state / (mode + "-" + first["runId"])
        runs.rename(proof)
        print("Bundles", os.path.relpath(proof, root))
        failures = first["signatures"]
        if failures != second["signatures"] or first["headers"] != second["headers"]:
            stop("FLAKY — the two runs differ", 3)
        if mode == "baseline":
            if set(failures) - {"journey"}: stop("Unsafe baseline — " + ", ".join(failures), 1)
            data = dict(commit=commit, app=location, journey=journey, headers=first["headers"], signatures=failures)
            pending = tmp / "baseline.json"
            pending.write_text(json.dumps(data))
            pending.replace(record)
            print("Baseline recorded", commit, *failures)
            return
        if not expected: stop("NO BASELINE — record this journey at the merge base with main", 4)
        if failures: stop("REGRESSION — " + ", ".join(failures), 1)
        print(f"ob-verify {name} PASS on {commit} {os.path.relpath(proof, root)}")

if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        stop("ob-verify infrastructure failure — no verdict")

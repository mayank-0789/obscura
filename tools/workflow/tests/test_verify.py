#!/usr/bin/env python3
"""Exercise the public runner in disposable worktrees with one fault per fixture."""
from concurrent.futures import ThreadPoolExecutor
import json, os, re, shutil, socket, subprocess, sys, tempfile, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixtures import snapshot

SKILL = Path(".claude/skills/ob-verify")
SOURCE = Path(__file__).resolve().parents[3] / SKILL
APP = Path("apps/vault/static")
TASK = "OB-101"
ENV = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
ENV.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")

def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, env=ENV, text=True).strip()

def revision(root, parent=None):
    git(root, "add", "-A")
    return snapshot(root, parents=[parent] if parent else [], **ENV)

def check(root, code, reason, mode="verify", task=TASK, folder=APP, name="lock"):
    result = subprocess.run([SKILL / "run.sh", mode, task, name, folder], cwd=root, env=ENV,
                            text=True, capture_output=True, timeout=75)
    output = result.stdout + result.stderr
    if result.returncode == 2 and ("Chromium launch failed" in output or "loopback bind denied" in output):
        try:
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
        except PermissionError:
            print("NOT RUN: sandbox denies loopback sockets")
            raise SystemExit(77)
    assert result.returncode == code and reason in output, (code, reason, result.returncode, output)
    if code:
        assert "PASS on" not in output
    if code in (0, 1):
        assert "App " + str(folder) in output
        path = (root / re.search(r"^Bundles (.+)$", output, re.M)[1]).resolve()
        common = (root / git(root, "rev-parse", "--git-common-dir")).resolve()
        assert path.parent == common / "ob-workflow/tasks" / task / "verify" / name
        runs = list(path.iterdir())
        assert len(runs) == 2
        for run in runs:
            data = json.loads((run / "verification.json").read_text())
            assert set(data) == {"runId", "commit", "journey", "headers", "titles", "signatures", "app"}
            assert data["app"] == str(folder)
            assert data["commit"] == (git(root, "rev-parse", "HEAD") if mode == "verify" else git(root, "merge-base", "HEAD", "main"))
            assert data["runId"] == run.name and data["journey"] == name
            if code == 0:
                assert not data["signatures"] and data["titles"] == ["Vault", "Vault"]
                assert len(list(run.glob("*.png"))) == 2
                for image in run.glob("*.png"):
                    assert image.read_bytes().startswith(b"\x89PNG")
            else:
                assert reason in data["signatures"] and data["titles"] == [], data["signatures"]
                assert "REGRESSION — " + ", ".join(data["signatures"]) in output, output
                if reason.startswith("canary.") and "Storage" not in reason:
                    assert data["signatures"] == [reason], data["signatures"]
                assert [f.name for f in run.iterdir()] == ["verification.json"]

# Insert the fault after signing and before showing the unlocked view.
FAULTS = {
    "origin": "window.open('https://outside.invalid/')",
    "csp": """const style = document.createElement('style')
        style.textContent = 'body { color: red }'
        document.head.append(style)""",
    "trusted-types": "try { new Worker('/nimbus/worker.js') } catch {}",
    "page-error": "queueMicrotask(() => { throw new Error('broken view') })",
    "console": "console.info('harmless')",
    "cookie": "document.cookie = 'v=' + link + ';path=/'",
    "cache-storage": "await (await caches.open('x')).put('/x', new Response(link))",
    "opfs": """const dir = await navigator.storage.getDirectory()
        const file = await dir.getFileHandle('x', {create:true})
        const stream = await file.createWritable()
        await stream.write(link)
        await stream.close()""",
    "history.state": "history.replaceState({ link }, '')",
    "window.name": "window.name = link",
    "webrtc": """try { const p = new RTCPeerConnection({iceServers:[{urls:'stun:203.0.113.7:3478'}]})
        p.createDataChannel('x')
        await p.setLocalDescription(await p.createOffer()) } catch {}""",
    "webtransport": "try { new WebTransport('https://outside.invalid/') } catch {}",
    "service-worker": "try { await navigator.serviceWorker.register('/sw.js') } catch {}",
    "localStorage": "localStorage.setItem('k', 'v')",
    "sessionStorage": "sessionStorage.k = 'v'",
    "canary.request-url": "await fetch('/?value=' + link)",
    "canary.request-headers": "await fetch('/', { headers: { 'X-Test': seed } })",
    "canary.request-body": "await fetch('/', { method: 'POST', body: signature })",
    "canary.localStorage": "localStorage.setItem('value', link)",
    "canary.sessionStorage": "sessionStorage.value = seed",
    "canary.indexedDB": """await new Promise(resolve => {
        const open = indexedDB.open('vault')
        open.onupgradeneeded = () => open.result.createObjectStore('notes')
        open.onsuccess = () => {
          const tx = open.result.transaction('notes', 'readwrite')
          tx.objectStore('notes').put({ value: signature }, 1)
          tx.oncomplete = resolve
        }
      })""",
    "canary.dom": "document.body.dataset.residue = link",
    "canary.screenshot": "input.before(Object.assign(document.createElement('p'), { textContent: seed }))",
    "canary.bundle": "document.title = link",
}

EXTRA = {
    "control-hex-console": ("console", "console.info(link)"),
    "seed-base58-console": ("console", """let n = BigInt('0x' + seed), value = ''
        const digits = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
        for (; n; n /= 58n) value = digits[Number(n % 58n)] + value
        console.info(value)"""),
    "uppercase-hex-console": ("console", "console.info(link.toUpperCase())"),
    "split-console": ("console", "console.info(link.slice(0, 32)); console.info(link.slice(32))"),
    "request-fragment": ("canary.request-body", "await fetch('/', {method:'POST', body:link.slice(12,28).toUpperCase()})"),
    "narrow-view": ("canary.indexedDB", FAULTS["canary.indexedDB"].replace("value: signature", "value: signature.subarray(0, 1)")),
    "base64-offset": ("canary.indexedDB", FAULTS["canary.indexedDB"].replace("value: signature",
                       "value: btoa(String.fromCharCode(255, ...signature.slice(11, 19)))")),
    "database-fragment": ("canary.indexedDB", FAULTS["canary.indexedDB"].replace("value: signature", "value: signature.slice(10, 18)")),
}

def mutate(root, reason):
    app = root / APP
    if reason in ("headers.missing", "headers.changed", "isolation"):
        file = app / "headers.json"
        policy = json.loads(file.read_text())
        if reason == "headers.missing":
            del policy["common"]["Cross-Origin-Resource-Policy"]
        elif reason == "headers.changed":
            policy["common"]["Cache-Control"] = "public"
        else:
            policy["common"]["Permissions-Policy"] = "cross-origin-isolated=()"
        file.write_text(json.dumps(policy))
        return
    file = app / "vault.js"
    js = file.read_text()
    if reason == "journey":
        js = js.replace("'Locked'", "'Still open'")
    else:
        js = js.replace("status.value = 'Unlocked'", (EXTRA[reason][1] if reason in EXTRA else FAULTS[reason]) + "\n    status.value = 'Unlocked'")
        if reason == "canary.screenshot":
            js = js.replace("worker.terminate()", "document.querySelector('p').remove()\n  worker.terminate()")
        if reason == "canary.bundle":
            js = js.replace("worker.terminate()", "document.title = 'Vault'\n  worker.terminate()")
    file.write_text(js)

def export_test(root):
    check(root, 5, "fixture", folder=SKILL / "fixture")
    check(root, 5, "fixture", mode="baseline", folder=SKILL / "fixture")
    stale = root / "packages/library/dist"
    stale.mkdir(parents=True)
    (stale / "version").write_text("stale")
    pnpm = root.parent / "pnpm"
    pnpm.write_text("""#!/bin/sh
set -eu
test ! -e packages/library/dist
case "$1" in
  install) test "$2" = --frozen-lockfile ;;
  --filter) touch "$(dirname "$0")/exported"; cp -R apps/vault/static apps/vault/dist ;;
  *) exit 1 ;;
esac
""")
    pnpm.chmod(0o755)
    ENV["PATH"] = str(root.parent) + os.pathsep + ENV["PATH"]
    record = root / ".git/ob-workflow/tasks" / TASK / "verify/lock/baseline.json"
    record.parent.mkdir(parents=True, exist_ok=True)
    record.write_text("old")
    check(root, 2, "Missing built index.html", "baseline", folder="apps/vault/absent")
    assert not record.exists(), "failed baseline survived"
    check(root, 2, "Missing built index.html", folder="apps/vault/dist/absent")
    check(root, 2, "Missing built index.html", task="OB-103", folder="apps/missing/dist")
    assert (root.parent / "exported").exists()
    assert (stale / "version").read_text() == "stale"

def suite(tmp):
    main = tmp / "main"
    shutil.copytree(SOURCE, main / SKILL)
    shutil.copytree(SOURCE / "fixture", main / APP)
    (main / ".gitignore").write_text("dist/\nnode_modules/\n")
    git(main, "init", "-q", "-b", "main")
    git(main, "config", "user.name", "fixture")
    git(main, "config", "user.email", "fixture@example.invalid")
    base = revision(main)
    check(main, 2, "tools/workflow/playbooks/mainnet.md", "mainnet")
    export_test(main)
    check(main, 0, "Baseline recorded " + base, "baseline")
    cases = [*FAULTS, *EXTRA, "worker-console", "headers.missing", "headers.changed", "isolation", "journey",
             "healthy", "dirty-before", "dirty-after", "flaky", "no-baseline", "infrastructure",
             "worker-csp", "worker-indexedDB", "worker-origin", "changed-journey", "stale-baseline",
             "ignored-dist", "worker-header"]

    def exercise(case):
        root = tmp / case
        git(main, "worktree", "add", "-q", "-b", case, root, "main")
        journey = root / SKILL / "journeys/lock.mjs"
        if case == "healthy":
            file = root / APP / "index.html"
            file.write_text(file.read_text() + "\n")
            head = revision(root, base)
            check(root, 0, "Baseline recorded " + base, "baseline", "OB-106")
            check(root, 0, "ob-verify lock PASS on " + head)
        elif case == "dirty-before":
            (root / "untracked").touch()
            check(root, 5, "EXPLORATORY")
            check(root, 5, "EXPLORATORY", "baseline")
        elif case == "dirty-after":
            journey.write_text("import fs from 'node:fs'\nfs.writeFileSync('untracked', '')\n" + journey.read_text())
            revision(root, base)
            check(root, 5, "EXPLORATORY")
        elif case == "flaky":
            journey.write_text("let count = 0\n" + journey.read_text().replace("assert.equal", "assert(++count === 1)\n  assert.equal"))
            revision(root, base)
            check(root, 3, "FLAKY")
        elif case == "no-baseline":
            check(root, 4, "NO BASELINE", task="OB-102")
        elif case == "stale-baseline":
            state = main / ".git/ob-workflow/tasks"
            target = state / "OB-104/verify/lock/baseline.json"
            target.parent.mkdir(parents=True)
            data = json.loads((state / TASK / "verify/lock/baseline.json").read_text())
            data["commit"] = "0" * 40
            target.write_text(json.dumps(data))
            check(root, 4, "NO BASELINE", task="OB-104")
        elif case == "changed-journey":
            journey.write_text(journey.read_text() + "\n")
            head = revision(root, base)
            check(root, 4, "NO BASELINE")
            check(root, 0, "Baseline recorded " + base, "baseline", "OB-105", APP)
            check(root, 0, "PASS on " + head, task="OB-105")
        elif case == "ignored-dist":
            check(root, 0, "Baseline recorded", "baseline", "OB-103", "apps/vault/dist")
            check(root, 0, "PASS on", task="OB-103", folder="apps/vault/dist")
        elif case == "worker-console":
            file = root / APP / "nimbus/worker.js"
            file.write_text("console.info('worker')\n" + file.read_text())
            revision(root, base)
            check(root, 1, "console")
        elif case == "worker-indexedDB":
            file = root / APP / "vault.js"
            file.write_text(file.read_text().replace("worker.onmessage =", "worker.postMessage(signature)\n  worker.onmessage ="))
            body = FAULTS["canary.indexedDB"].replace("value: signature", "value: new Blob([data])")
            worker = root / APP / "nimbus/worker.js"
            worker.write_text("self.onmessage = async ({ data }) => {\n" + body + "\n" + worker.read_text() + "}\n")
            revision(root, base)
            check(root, 1, "canary.indexedDB")
        elif case in ("worker-csp", "worker-origin"):
            file = root / APP / "nimbus/worker.js"
            fault = "import('data:text/javascript,0')" if case == "worker-csp" else "fetch('https://outside.invalid/')"
            file.write_text("try { await " + fault + " } catch {}\n" + file.read_text())
            revision(root, base)
            check(root, 1, case.removeprefix("worker-"))
        elif case == "worker-header":
            file = root / SKILL / "server.cjs"
            file.write_text(file.read_text().replace("...headers(pathname),",
                "...headers(pathname), ...(pathname.startsWith('/nimbus/') && " +
                "{ 'Cross-Origin-Resource-Policy': 'cross-origin' }),"))
            revision(root, base)
            check(root, 1, "headers.changed")
        elif case == "infrastructure":
            check(root, 2, "Missing built index.html", folder=SKILL)
        else:
            mutate(root, case)
            revision(root, base)
            check(root, 1, EXTRA[case][0] if case in EXTRA else case)
        print("ok", case, flush=True)

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(exercise, cases))
    return len(cases) + 2

if __name__ == "__main__":
    start = time.monotonic()
    if not ENV.get("NODE_PATH"):
        ENV["NODE_PATH"] = subprocess.check_output(["npm", "root", "-g"], text=True).strip()
    with tempfile.TemporaryDirectory() as directory:
        count = suite(Path(directory))
    print(f"ob-verify: {count}/{count} passed in {time.monotonic() - start:.2f}s")

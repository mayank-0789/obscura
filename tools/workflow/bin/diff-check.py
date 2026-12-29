#!/usr/bin/env python3
"""Check added lines with context from the actual worktree, index or commit.
Exit 0 for clean or warnings, 1 for blocks, 2 if the check could not run.
"""
import argparse, bisect, json, re, subprocess, sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from textrules import checked, leaks, protected

JS = re.compile(r"\.[cm]?[jt]sx?$")
TEST = re.compile(r"(^|/)(__tests__|tests?|e2e|fixtures?)/|\.(test|spec)\.")
VAULT = re.compile(r"(^|/)(?:[\w-]+-)?vault(?:[-./]|$)|^(?:apps/(?:app|pay|checkout|claim|money)|packages/(?:look|safe-page))(?:/|$)", re.I)
RAIL = re.compile(r"(?:^|/)(?:rail(?:s|[-_/]adapter)?|adapter[-_]rail)(?:[-./]|$)", re.I)
HEADERS = re.compile(r"(?:^|[/._-])(?:headers?|csp)(?:$|[/._-])", re.I)
CONNECT = [line.strip() for line in (Path(__file__).resolve().parents[1] / "hosts.txt").read_text().splitlines()
           if line.strip() and not line.startswith("#")]
SELF = CONNECT[0]
DATE = re.compile(r"\b20\d\d-\d\d-\d\d\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2},? 20\d\d", re.I)
ID = re.compile(r"\bOB-\d+\b|\bPR\s*#?\d+\b|(?<![\w/&])#\d+\b", re.I)
MONEY = {"amount", "fee", "balance", "lamports", "units"}
RANDOM = {"key", "secret", "nonce", "salt"}
SENSITIVE = {"address", "signature", "seed", "secret", "amount", "ip", "mnemonic", "token", "wallet", "url"}

def money(code):
    return MONEY & words(re.sub(r"\bunitsPer[A-Z]\w*", "", code))

def words(code):
    parts = re.sub(r"([a-z0-9])([A-Z])|([A-Z])(?=[A-Z][a-z])", r"\1\3 \2", code)
    return set(re.findall("[a-z]+", parts.lower()))

def lex(source, python=False, html=False):
    """Blank non-code while preserving positions. Keep comments and literal offsets separately."""
    masked = list(source)
    comments, literals, templates = [], {}, []
    i = 0
    while i < len(source):
        start = i
        ch = source[i]
        resume = templates and ch == "}" and not templates[-1]
        if resume:
            templates.pop()
        elif templates:
            templates[-1] += (ch == "{") - (ch == "}")
        end = None
        if (python and ch == "#") or (not python and source.startswith("//", i) and not (html and source[:i].rstrip().endswith("="))):
            end = "\n"
        elif not python and source.startswith("/*", i):
            end = "*/"
        elif html and source.startswith("<!--", i):
            end = "-->"
        if end:
            pos = source.find(end, i + (2 if end == "*/" else 1))
            i = len(source) if pos < 0 else pos + len(end)
            comments.append((start, source[start:i].rstrip("\n")))
        elif ch == "'" and i and (source[i-1].isalnum() or source[i-1] == "}") and not python:
            i += 1
            continue
        elif ch in "'\"" or (not python and (ch == chr(96) or resume)):
            quote = chr(96) if resume else ch
            if python and source.startswith(ch * 3, i):
                quote *= 3
            i += len(quote)
            while i < len(source):
                if source[i] == "\\":
                    i += 2
                elif source.startswith(quote, i):
                    i += len(quote)
                    break
                elif quote == chr(96) and source.startswith("${", i):
                    templates.append(0)
                    i += 2
                    break
                elif source[i] == "\n" and quote in ("'", '"'):
                    break
                else:
                    i += 1
            if not resume:
                literals[start] = source[start + len(quote):i - len(quote)]
                start += 1
        elif ch == "/" and not python and re.search(r"(?:^|[=(,:!;]|=>|\breturn)\s*$", source[max(0, i - 40):i]):
            regex = re.match(r"/(?:\\.|[^/\\\n])+/[a-z]*", source[i:])
            if not regex:
                i += 1
                continue
            i += len(regex[0])
        else:
            i += 1
            continue
        masked[start:i] = re.sub(r"[^\n]", " ", source[start:i])
    return "".join(masked), comments, literals

def allowed(url, hosts, socket=False):
    url = url.strip().replace("\\", "/")
    try:
        parsed = urlsplit(url)
        if not parsed.scheme and not url.startswith("//"): return True
        return (parsed.scheme in ("https", "") or socket and parsed.scheme == "wss") and parsed.netloc.lower() in hosts
    except ValueError:
        return False

def dependencies(text):
    if not text: return set()
    data = json.loads(text)
    return {name for section in ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies")
            for name in data.get(section, {})}

def scan(path, source, changed, parents=()):
    findings = []
    added = sorted(changed)
    offsets = [0] + [m.end() for m in re.finditer("\n", source)]
    lines = source.split("\n")
    vault = VAULT.search(path)
    test = TEST.search(path)
    js = JS.search(path)
    html = path.endswith((".html", ".htm"))
    codefile = js or html or path.endswith(".py")

    def report(rule, n, fix, level="BLOCK"):
        findings.append(dict(level=level, rule=rule, file=path, line=n, fix=fix))

    def hit(match, rule, fix, level="BLOCK", end=None):
        begin = bisect.bisect_right(offsets, match.start())
        last = bisect.bisect_right(offsets, (end or match.end()) - 1)
        pos = bisect.bisect_left(added, begin)
        if pos < len(added) and added[pos] <= last:
            report(rule, added[pos], fix, level)

    first = added[0] if added else 0
    if "migrations" in path.split("/")[:-1]:
        report("migration", first, "Review replay, rollout order and rollback on a clean database.", "WARN")
    if HEADERS.search(path):
        report("headers", first, "Verify isolation, CSP and wallet access on the served response.", "WARN")
    if vault and path.endswith("/package.json") and source:
        new = dependencies(source)
        for old in parents:
            new -= dependencies(old)
        if new:
            report("vault-dependency", first, "Review new packages, install scripts and browser network access.", "WARN")
    code, comments, literals = lex(source, path.endswith(".py"), html) if codefile else (source, [], {})
    rail_contract = RAIL.search(path) and (
        re.search("adapter|interface|types", path, re.I) or re.search(r"\b(?:interface|type|abstract\s+class)\b", code))
    if js and (rail_contract or re.search(r"\b(?:interface|type)\s+\w*RailAdapter\b", code)):
        report("rail-interface", first, "Check each rail implementation and its contract tests.", "WARN")
    if not added or not codefile: return findings

    def matches(pattern, rule, fix, level="BLOCK", flags=0):
        for m in re.finditer(pattern, code, flags):
            hit(m, rule, fix, level)

    standalone = set()
    for start, comment in comments:
        n = bisect.bisect_right(offsets, start)
        for number, part in enumerate(comment.split("\n"), n):
            if part.lstrip().startswith(("//", "#")) and not code[offsets[number-1]:offsets[number-1]+len(lines[number-1])].strip():
                standalone.add(number)
            if number not in changed: continue
            if ID.search(part):
                report("ticket-id-in-comment", number, "Move task and PR references to the change description.")
            if DATE.search(part):
                report("date-in-comment", number, "Replace the date with the constraint that matters.")
            if not js: continue
            if re.search(r"(?:eslint|oxlint)-disable", part) and not re.search(r"\s--\s*\w.{3,}", part):
                report("lint-suppression", number, "Fix the warning or explain the constraint after --.")
            directive = re.search(r"@ts-(ignore|expect-error|nocheck)\b", part)
            if directive and not re.search(r"^\s*[: -]*\w.{3,}", part[directive.end():].removesuffix("*/").strip()):
                report("lint-suppression", number, "Remove the directive or give a reason after a colon.")
                if directive[1] != "nocheck":
                    report("any-cast", number, "Fix the type or explain why the directive is needed.")
    for n in sorted(standalone):
        if n-1 not in standalone and {n+1, n+2} <= standalone:
            end = n+2
            while end+1 in standalone:
                end += 1
            if any(i in changed for i in range(n, end+1)):
                report("long-comment", n, "Keep the constraint in one or two lines.", "WARN")

    if test:
        matches(r"\b(?:it|test|describe)(?:\s*\.\s*\w+)*\s*\.\s*(?:only|fails)\b"
                r"|\b(?:it|test|describe)\b[^\n;\[]*,\s*\{[^{}]*\b(?:only|fails)\s*:\s*true\b", "focused-test",
                "Remove .only or .fails and run the full suite.")
    elif js:
        if not path.startswith(("scripts/", "tools/")):
            matches(r"\bconsole\s*\.\s*(?:log|debug)\s*\(|(?<![.\w$])debugger\b(?=[ \t]*(?:;|}|\n|$))", "debug-leftover",
                    "Remove debugging code or use a redacted event.")
        for m in re.finditer(r"\b(?:new\s+Date|Date\s*\.\s*(?:parse|UTC))\s*\(\s*", code):
            if re.match(r"20\d\d-", literals.get(m.end(), "")) or re.match(r"20\d\d\s*,", code[m.end():m.end()+30]):
                hit(m, "literal-date-in-code", "Derive the date from the clock or an input.", end=m.end()+1)
    if not (js or html): return findings

    if vault and not test:
        matches(r"\b(?:localStorage|sessionStorage)\b", "vault-storage",
                "Keep vault state in memory or use the encrypted vault store.")
    matches(r"\b(?:innerHTML|insertAdjacentHTML|setHTMLUnsafe|parseHTMLUnsafe|createContextualFragment|dangerouslySetInnerHTML|src[dD]oc)\b"
            r"|\.\s*outerHTML\s*(?:\|\||&&|\?\?|\+)?=(?!=)|\bdocument\s*\.\s*write(?:ln)?\s*\(|\beval\s*\(|\bnew\s+Function\b",
            "html-sink", "Use textContent or rendering APIs and remove dynamic code execution.")
    matches(r"\bas\s+(?:any\b|unknown\s+as\b)", "any-cast", "Narrow the input or validate it against a type.")
    for m in re.finditer(r"\bMath\s*\.\s*random\b", code):
        before = code[max(0, m.start()-200):m.start()]
        after = code[m.end():m.end()+200]
        context = re.split(r";|(?<![=:(,])\n", re.sub(r"[ \t]+\n", "\n", before))[-1]
        if RANDOM & words(context + " " + re.split(r"[;\n]", after)[0]):
            hit(m, "secret-random", "Use crypto.getRandomValues for secret material.")
    for m in re.finditer(r"\b([\w$]+)\s*\??\.\s*toFixed\s*\(", code):
        if money(m[1]):
            hit(m, "float-money", "Use bigint base units and format with integer arithmetic.")

    stack, ends = [], {}
    for m in re.finditer(r"[()]", code):
        if m[0] == "(":
            stack.append(m.start())
        elif stack:
            ends[stack.pop()] = m.end()
    calls = r"\b(parseFloat|Number|(?:console|logger|(?<!\.)log)\s*(?:\??\.\s*\w+)?|fetch|WebSocket|sendBeacon|import)\s*(?:\?\.)?\s*\("
    for m in re.finditer(calls, code):
        end = ends.get(m.end()-1, m.end())
        args = code[m.end():end]
        if m[1] in ("fetch", "WebSocket", "sendBeacon", "import"):
            if vault:
                prefix = re.match(r"\s*(?:new\s+URL\s*\(\s*)?", args)
                url = literals.get(m.end() + prefix.end())
                if url is not None and not allowed(url, CONNECT, m[1] == "WebSocket"):
                    hit(m, "fetch-allowlist", "Use a relative URL, the API or the privacy relay.", end=end)
        elif m[1] in ("Number", "parseFloat"):
            if money(args):
                hit(m, "float-money", "Parse and calculate in bigint base units.", end=end)
        elif any((SENSITIVE & words(name) or re.search("private_?key", name, re.I))
                 and not (words(name) & {"has", "is", "count", "valid", "invalid"})
                 for name in re.findall(r"[\w$]+", args)):
            hit(m, "log-sensitive", "Log an event code without identifiers, secrets or payment data.", end=end)

    if vault:
        scripts = {m[1] for m in re.finditer(r"\b(\w+)\s*=\s*document\s*\.\s*createElement\s*\(\s*", code)
                   if literals.get(m.end(), "").lower() == "script"}
        for m in re.finditer(r"(?:<script\b[^>]*?\ssrc|\b(\w+)\s*\.\s*src)\s*=\s*\{?\s*", code, re.I):
            if m[1] and m[1] not in scripts and not m[1].lower().endswith("script"): continue
            url = literals.get(m.end())
            if url is None and html:
                value = re.match(r"[^\s>]+", source[m.end():])
                url = value[0] if value else None
            if url is not None and not allowed(url, {SELF}):
                hit(m, "third-party-script", "Bundle the script and load it from this origin.", end=m.end()+1)
    return findings

def git(repo, *args, optional=False):
    r = subprocess.run(["git", "-C", repo, "-c", "core.quotepath=false", *args], capture_output=True, input=b"")
    if r.returncode:
        if optional: return ""
        raise ValueError(f"git {args[0]} failed. Check the checkout and fetch the requested base.")
    return r.stdout.decode(errors="replace")

def area(path):
    name = Path(path).name.lower()
    return (name == "agents.override.md", name == "package.json",
            path.endswith((".htm", ".html")), path.endswith(".py"), path.startswith(("scripts/", "tools/")), "migrations" in path.split("/"),
            *(bool(rule.search(path)) for rule in (JS, TEST, VAULT, RAIL, HEADERS)))

def diff(repo, parent, target):
    """Use Git's new-side hunk counts. A move across a policy boundary is a new file."""
    args = ["diff", "--text", "--no-renames", "--no-ext-diff", "--no-textconv"]
    args.extend(filter(None, [parent, target if target != "" else "--cached"]))
    paths = git(repo, *args, "--name-only", "-z", "--").split("\0")
    changes = {path: set() for path in paths if path}
    patch = git(repo, *args, "--no-color", "--unified=0", "--inter-hunk-context=0",
                "--dst-prefix=b/", "--src-prefix=a/", "--")
    header = False
    for line in patch.split("\n"):
        if line.startswith("diff --git "):
            header = True
        elif header and line.startswith("+++ "):
            header = False
            name = line[4:].rstrip("\t")
            if name.startswith('"'):
                name = json.loads(name)
            path = name.removeprefix("b/")
        elif line.startswith("@@ "):
            m = re.match(r"@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@", line)
            start, size = int(m[1]), int(m[2] or 1)
            if size:
                changes[path].update(range(start, start+size))
    pairs = git(repo, *args, "-M100%", "--diff-filter=R", "--name-status", "-z", "--").split("\0")
    for old, new in zip(pairs[1::3], pairs[2::3]):
        if not protected(new) and area(old) == area(new):
            del changes[old], changes[new]
    return changes

def check(args):
    repo = git(args.repo, "rev-parse", "--show-toplevel").strip()
    target = "" if args.staged or args.merge else args.rev
    findings, blobs = [], {}
    if args.commit:
        target = git(repo, "rev-parse", "--verify", args.commit + "^{commit}").strip()
        if leaks(git(repo, "log", "-1", "--format=%B", target)):
            findings.append(dict(level="BLOCK", rule="secret-literal", file="commit message", line=1, fix="Remove the secret or keypair."))
        parents = git(repo, "rev-list", "--parents", "-n1", target).split()[1:]
        if not parents: parents = [git(repo, "hash-object", "-t", "tree", "--stdin").strip()]
    elif args.merge:
        merge_head = Path(git(repo, "rev-parse", "--git-path", "MERGE_HEAD").strip())
        parents = ["HEAD", *(Path(repo) / merge_head).read_text().splitlines()]
    elif args.staged and args.base == "HEAD" and not git(repo, "rev-parse", "--verify", "HEAD", optional=True):
        parents = [None]
    else:
        base = args.base or "main"
        if not base.startswith(("origin/", "refs/", "HEAD")) and not re.fullmatch(r"[a-f0-9]{7,64}\^?", base):
            base = f"refs/remotes/origin/{base}"
        parents = [git(repo, "merge-base", args.rev or "HEAD", base).strip()]

    changes = diff(repo, parents[0], target)
    for parent in parents[1:]:
        other = diff(repo, parent, target)
        changes = {p: lines & other[p] for p, lines in changes.items() if p in other}
    untracked = set()
    if target is None:
        untracked = set(git(repo, "ls-files", "--others", "--exclude-standard", "-z").split("\0")) - {""}
        changes.update({path: set() for path in untracked})

    deleted = set(git(repo, "diff", "--no-renames", "--diff-filter=D", "--name-only", "-z",
                       *(["--cached"] if target == "" else []), *filter(None, [parents[0], target]), "--").split("\0"))
    if changes: checked("\n\n".join(changes))
    for path, changed in changes.items():
        if protected(path) and path not in deleted:
            findings.append(dict(level="BLOCK", rule="secret-path", file=path, line=1, fix="Keep protected files outside Git."))
            continue
        if Path(path).name.lower() == "agents.override.md" and path not in deleted:
            findings.append(dict(level="BLOCK", rule="agents-override", file=path, line=1,
                                 fix="Use AGENTS.md so shared instructions stay visible."))
        if target is None:
            file = Path(repo) / path
            if file.is_symlink() or not file.is_file():
                source = ""
            else:
                if path in untracked and file.stat().st_size > 2_000_000:
                    raise ValueError(f"untracked file too large to check: {path}. Exclude generated artifacts.")
                source = file.read_bytes().decode(errors="replace")
            if path in untracked: changed.update(range(1, source.count("\n")+2))
        else:
            source = "" if path in deleted else git(repo, "show", f"{target}:{path}")
        previous = (git(repo, "show", f"{p}:{path}", optional=True) for p in parents if p)
        findings.extend(scan(path, source, changed, previous))
        if path not in deleted: blobs[path] = source
    policy = git(repo, "show", f"{target}:tools/workflow/gitleaks.toml", optional=True) if target is not None else None
    for hit in leaks(blobs=blobs, policy=policy or None):
        findings.append(dict(level="BLOCK", rule="secret-literal", file=hit["File"], line=hit["StartLine"],
                             fix="Remove the secret, rotate if exposed and generate fixtures at runtime."))
    return {"base": args.base or parents[0], "mergeBase": parents[0], "files": len(changes), "findings": findings}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", default=".")
    parser.add_argument("--base")
    modes = parser.add_mutually_exclusive_group()
    for flag in ("--staged", "--merge"): modes.add_argument(flag, action="store_true")
    for flag in ("--rev", "--commit"): modes.add_argument(flag)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    try:
        result = check(args)
    except (OSError, ValueError, IndexError, KeyError, subprocess.CalledProcessError) as e:
        print(json.dumps({"error": str(e)}) if args.json else f"workflow: diff-check ERROR {e}")
        return 2
    findings = result["findings"]
    blocks = sum(f["level"] == "BLOCK" for f in findings)
    if args.json: print(json.dumps(result))
    else:
        for f in findings:
            print("{level:5} {rule:24} {file}:{line}  {fix}".format(**f))
        print(f"diff-check: {blocks} block, {len(findings)-blocks} warn")
    return int(bool(blocks))

if __name__ == "__main__": sys.exit(main())

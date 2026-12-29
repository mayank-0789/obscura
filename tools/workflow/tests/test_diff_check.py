import base64, secrets, importlib.util, json, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixtures import ARRAY, BIN, TOKEN, Repo, put, run, snapshot

spec = importlib.util.spec_from_file_location("diff_check", BIN / "diff-check.py")
dc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dc)

VAULT = "apps/vault/src/send.tsx"
CASES = {
    "debug-leftover": ("src/send.ts", "/* note */ console.log (status)", "events.info(status)"),
    "focused-test": ("tests/send.spec.ts", "test.concurrent.only('retry', run)", "test('retry', run)"),
    "lint-suppression": (VAULT, "// oxlint-disable-next-line no-new", "// eslint-disable no-new -- required side effect"),
    "ticket-id-in-comment": (VAULT, "send() // OB-123", 'const doc = "// OB-123"'),
    "date-in-comment": (VAULT, "/* added 2031-10-09 */", "/* same-day settlement */"),
    "literal-date-in-code": (VAULT, 'const d = Date.parse("2031-10-09")', "const d = new Date(2031)"),
    "long-comment": (VAULT, "// one\n// two\n// three", "// one\nsend()\n// two"),
    "float-money": (VAULT, "Number(invoice.amount)", "BigInt(invoice.amount)"),
    "secret-random": (VAULT, "const linkSecret = Math.random()", "const id = Math.random()"),
    "vault-storage": ("packages/vault-core/db.ts", "window.sessionStorage.clear()", "db.clear()"),
    "html-sink": (VAULT, "node.innerHTML = message", "node.textContent = message"),
    "third-party-script": ("apps/app/index.html", '<script src="//cdn.invalid/ad.js"></script>',
                           '<script src="/bundle.js"></script>'),
    "fetch-allowlist": (VAULT, 'fetch("https://api.obscura.invalid.invalid")', 'fetch("https://api.obscura.invalid/v1")'),
    "log-sensitive": (VAULT, 'logger.info("send", {address})', 'logger.info("address", {count})'),
    "any-cast": (VAULT, "amount as unknown as bigint", "amount as bigint"),
    "vault-dependency": ("packages/vault/package.json", '{"dependencies":{"dep":"1"}}', '{"scripts":{"check":"test"}}'),
    "headers": ("public/_headers", "COEP: require-corp", ""),
    "rail-interface": ("packages/rail/src/index.ts", "export interface RailAdapter {}", "const decimals = 6"),
    "migration": ("db/migrations/init.sql", "select 1", ""),
}
WARN = {"headers", "rail-interface", "migration", "long-comment", "vault-dependency"}

def scan(text, path=VAULT, parents=()):
    return dc.scan(path, text, set(range(1, text.count("\n")+2)), parents)

def rules(text, path=VAULT):
    return {item["rule"] for item in scan(text, path)}

class Rules(unittest.TestCase):
    def test_instruction_chain(self):
        root = BIN.parents[2]
        files = run(root, "git", "ls-files", "--cached", "--others", "--exclude-standard", "-z").stdout.split("\0")
        agents = {root / name for name in files if Path(name).name == "AGENTS.md"}
        for leaf in agents:
            chain = [d / "AGENTS.md" for d in leaf.parents if d / "AGENTS.md" in agents]
            self.assertLess(sum(p.stat().st_size for p in chain) + 2 * (len(chain) - 1), 32768, leaf)

    def test_pairs(self):
        for rule, (path, bad, good) in CASES.items():
            with self.subTest(rule=rule):
                findings = [f for f in scan(bad, path) if f["rule"] == rule]
                self.assertTrue(findings)
                self.assertEqual(findings[0]["level"], "WARN" if rule in WARN else "BLOCK")
                self.assertTrue(findings[0]["fix"])
                good_path = {"headers": "public/config", "migration": "db/query.sql"}.get(rule, path)
                self.assertFalse(rules(good, good_path))

    def test_money(self):
        for word in ("fee", "balance", "amount", "lamports", "units", "amountIn", "tokenBalance", "fee_units"):
            for expr in ("parseFloat({})", "Number(\n{} )", "tx.{}.toFixed(2)"):
                self.assertIn("float-money", rules(expr.format(word)))
        for expr in ("Number(unitsPerPixel)", "Number(coffee)", "Number(height)", "fee.toString()", "price.toFixed(2)"):
            self.assertNotIn("float-money", rules(expr))

    def test_vault_exposure(self):
        self.assertFalse(rules("Math.log(tokenFrequency); const o = {debugger: false}"))
        self.assertIn("debug-leftover", rules("if (enabled) debugger;"))
        self.assertIn("float-money", rules("<p>{name}'s {Number(amount)}</p>"))
        self.assertFalse(rules('new WebSocket("wss://relay.obscura.invalid")'))
        self.assertIn("fetch-allowlist", rules('new WebSocket("wss://other.invalid")'))
        for name in ("privateKey", "mnemonic", "token", "wallet", "request.url", "req.url", "requestUrl"):
            self.assertIn("log-sensitive", rules(f"logger.error({name})"))
        for safe in ("hasAmount: true", "invalidAddressCount: n", "isValidAddress: ok"):
            self.assertFalse(rules("logger.info({" + safe + "})"))
        for call in ("new WebSocket", "navigator.sendBeacon", "import"):
            self.assertIn("fetch-allowlist", rules(call + '("https://outside.invalid/x")'))
            self.assertFalse(rules(call + '("/local")'))
        self.assertIn("third-party-script", rules("<script src=//outside.invalid/x>", "apps/vault/index.html"))
        self.assertIn("float-money", rules("<p>Don’t pay twice. It's pending.</p>; Number(amount)"))

    def test_sinks_storage_random_and_logging(self):
        for expr in ("eval(x)", "new Function(x)", "document.write(x)", "<div dangerouslySetInnerHTML={raw}/>"):
            self.assertIn("html-sink", rules(expr))
        for name in ("nonce", "salt", "key", "secretKey"):
            self.assertIn("secret-random", rules(f"let {name} = Math.random()"))
        self.assertIn("secret-random", rules("const secret =\n  Math.random()"))
        self.assertNotIn("secret-random", rules("const secret = secure()\nconst id = Math.random()"))
        for name in ("signature", "ip", "secret", "seed", "amount", "walletAddress", "ipAddress"):
            self.assertIn("log-sensitive", rules(f"console.warn(\n{{ {name} }})"))
        for expr in ("node.outerHTML = x", "node.outerHTML += x", "node.outerHTML ||= x", "node.insertAdjacentHTML('beforeend', x)",
                     "node.setHTMLUnsafe(x)", "document.writeln(x)", "range.createContextualFragment(x)",
                     "Document.parseHTMLUnsafe(x)", "frame.srcdoc = x", "<iframe srcDoc={x} />"):
            self.assertIn("html-sink", rules(expr))
        for expr in ("wrong.push(node.outerHTML.slice(0, 80))", "node.outerHTML === seen", "const outerHTML = node.outerHTML"):
            self.assertNotIn("html-sink", rules(expr))
        self.assertIn("vault-storage", rules("localStorage.getItem('draft')"))
        self.assertNotIn("vault-storage", rules("localStorage.getItem('draft')", "apps/site/ui.ts"))
        self.assertNotIn("log-sensitive", rules("logger.info('amount', receipt)"))

    def test_unlock_folders(self):
        for folder in ("apps/app", "packages/look", "packages/safe-page"):
            source = folder + "/src/room.ts"
            self.assertIn("vault-storage", rules("localStorage.setItem('draft', x)", source))
            self.assertIn("fetch-allowlist", rules('fetch("https://outside.invalid/x")', source))
            self.assertIn("third-party-script", rules('<script src="//outside.invalid/x"></script>', folder + "/index.html"))
            self.assertNotIn("vault-storage", rules("localStorage.setItem('log', x)", folder + "/src/room.test.ts"))
        self.assertNotIn("vault-storage", rules("localStorage.clear()", "packages/lookup/src/ui.ts"))

    def test_origins(self):
        for url in ("https://other.invalid", "//other.invalid", "https://api.obscura.invalid@bad.invalid", "http://api.obscura.invalid"):
            self.assertIn("fetch-allowlist", rules(f'fetch("{url}")'))
        for url in ("/local", "https://relay.obscura.invalid/path", "https://app.obscura.invalid/start"):
            self.assertNotIn("fetch-allowlist", rules(f'fetch("{url}")'))
        self.assertIn("third-party-script", rules('<Script src={"https://api.obscura.invalid/bad.js"}/>'))
        self.assertIn("third-party-script", rules('script.src = "https://tracker.invalid"'))
        self.assertIn("third-party-script", rules('const s = document.createElement("script"); s.src = "//tracker.invalid"'))
        self.assertNotIn("third-party-script", rules('<script data-src="//tracker.invalid"/>'))
        self.assertIn("fetch-allowlist", rules('fetch(new URL("https://tracker.invalid"))'))
        self.assertNotIn("third-party-script", rules('<script src="https://app.obscura.invalid/app.js" />'))
        self.assertNotIn("third-party-script", rules('<script src="//cdn.invalid"/>', "marketing/index.html"))
        self.assertNotIn("fetch-allowlist", rules('fetch("https://elsewhere.invalid")', "apps/site/page.ts"))

    def test_context(self):
        for expr in ("console.log(amount)", "parseFloat(fee)", "test.only()", "eval(x)", "logger.warn(ip)",
                     "Math.random() + nonce", "value as any", "sessionStorage", 'fetch("https://bad.invalid")',
                     "new Date(2030, 2, 1)", '<script src="https://x.invalid">', "debugger"):
            for source in ("// "+expr, "/*\n"+expr+"\n*/", "const s = " + json.dumps(expr), "const s = "+chr(96)+expr+chr(96)):
                self.assertFalse(rules(source), source)
        self.assertIn("float-money", rules("const s = " + chr(96) + "$" + "{Number(amount)}" + chr(96)))
        self.assertIn("debug-leftover", rules("/*ok*/ console.debug(1) // note"))
        self.assertFalse(rules('const s = "https://x.invalid/*/OB-123";'))
        self.assertFalse(rules("const p = /console.log\\(/;"))
        self.assertFalse(rules("const s = '// @ts-ignore';"))
        self.assertFalse(rules("const s = '# OB-123'", "app.py"))
        self.assertIn("ticket-id-in-comment", rules("s = 1 # OB-123", "app.py"))
        self.assertFalse(rules("new Date(2030, 2, 1)", "date.test.ts"))
        self.assertIn("literal-date-in-code", rules('let u = "https://a"; new Date(2031, 3, 1)'))
        self.assertIn("date-in-comment", rules("// February 3, 2031"))
        for focus in ("test('pays once', { fails: true }, run)", "test('pays once', {timeout: 5, only: true}, run)", "it.only.each(rows)(fn)", "test.fails('pays once', run)", "test.concurrent.fails.each(rows)(fn)"):
            self.assertIn("focused-test", rules(focus, "e2e/retry.ts"))
        for honest in ("test.each(rows)('fails', run)", "expect(state).toEqual({ fails: 2, only: false })", "const rows = [{ name: 'a', fails: true }]",
                       "test.each([{ name: 'a' }, { name: 'b', fails: true }])('%o', run)"):
            self.assertNotIn("focused-test", rules(honest, "e2e/retry.ts"))

    def test_suppressions(self):
        for directive in ("@ts-ignore", "@ts-expect-error"):
            self.assertIn("any-cast", rules("// " + directive))
            self.assertFalse(rules("// " + directive + ": upstream types omit this overload"))
        self.assertIn("lint-suppression", rules("// @ts-nocheck"))
        self.assertIn("any-cast", rules("tx as any"))

    def test_warnings(self):
        self.assertTrue(rules("", "security/csp.ts") & {"headers"})
        self.assertTrue(rules("", "src/headers.ts") & {"headers"})
        self.assertNotIn("headers", rules("", "src/headerless.ts"))
        old = '{"dependencies":{"dep":"1"}}'
        self.assertFalse(scan(old.replace("1", "2"), "apps/vault/package.json", [old]))
        self.assertFalse(scan(old, "apps/site/package.json"))

class Snapshots(Repo):
    def test_scanner_corpus(self):
        raw, seed = secrets.token_bytes(64), secrets.token_hex(32)
        from string import ascii_lowercase
        word = lambda: "".join(secrets.choice(ascii_lowercase) for _ in range(5))
        b64 = lambda n: base64.b64encode(secrets.token_bytes(n)).decode()
        digits = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
        b58 = lambda n: "".join(secrets.choice(digits) for _ in range(n))
        key = "".join(secrets.SystemRandom().sample("0123456789abcdef"*2, 32))
        bad = [f"Keypair.fromSecretKey(Uint8Array.from(JSON.parse('{json.dumps(list(raw))}')))", ARRAY,
               "const seed = new Uint8Array(" + json.dumps(list(raw[:32])) + ")", f'const seed = "{seed}"',
               f'const seed = Buffer.from("{seed}", "hex")', f'const signer = "{b64(64)}"', f'const privateKey = "{b58(88)}"',
               f'const apiKey = "{secrets.token_urlsafe(30)}"', f'const url = process.env.RPC_KEY ?? "{key}"',
               f'"https://rpc.example.com/?api-key={key}"', f'"wss://rpc.example.com/?api-key={key}"',
               f'apiKey: {secrets.token_urlsafe(30)}\nseed: {seed}', 'const mnemonic = "' + " ".join(word() for _ in range(12)) + '"',
               f'const demo = "{b58(87)}"', f"demo: {b58(88)}", f'["{b58(88)}"]',
               'const t = "' + TOKEN + '" // gitleaks:allow']
        good = ['const tokenLabel = "Select a supported token"', '{"passwordHint":"Please use at least twelve characters"}',
                "UPDATE t SET token_label = 'Select a supported token';", "[install](https://docs.obscura.invalid/guide#installation)",
                "Number(unitsPerPixel)", "{secret: generateLinkSecret(), seed: SessionSeedBytes}",
                "const u = `https://rpc.example.com/?api-key=${env.RPC_KEY}`", "const u = `https://app.obscura.invalid/claim#${secret}`",
                'const TOKEN_PROGRAM_ID = "Token' + 'A'*38 + '"', f'const USDC = "{b58(44)}"', '{invalid_token: "This token is not supported here yet"}',
                "const feeBps = 10n; const amount = parseUnits(text, 6)", f'const wasmSha256 = "{seed}"',
                f'<script integrity="sha384-{b64(48)}" src="/a.js"></script>', f"integrity: sha512-{b58(86)}==", f'const note = "{b58(89)}"', "- uses: actions/checkout@" + key + "12345678",
                "const key = process.env.HELIUS_API_KEY"]
        for i, text in enumerate(bad + good):
            self.stage(f"{i}.ts", text)
        found = self.check_diff("--staged", code=1)["findings"]
        self.assertEqual({f["file"] for f in found}, {f"{i}.ts" for i in range(len(bad))})

    def test_override_including_empty_file(self):
        path = "app/AGENTS.override.md"
        self.stage(path, "")
        self.assertEqual(self.check_diff("--staged", code=1)["findings"][0]["rule"], "agents-override")
        snapshot(self.repo)
        self.git("rm", "-q", path)
        self.check_diff("--staged", "--base", "HEAD")

    def check_diff(self, *args, code=0):
        result = run(self.repo, sys.executable, "-I", BIN / "diff-check.py", "--json", *args, check=False)
        self.assertEqual(result.returncode, code, result.stderr or result.stdout)
        self.assertNotIn(TOKEN, result.stdout + result.stderr)
        return json.loads(result.stdout)

    def test_modes_and_redaction(self):
        self.check_diff("--commit", self.base)
        self.check_diff("--commit", snapshot(self.repo, TOKEN, ref="refs/heads/message"), code=1)
        self.stage("send flow.ts", "++ n\nconsole.log('" + TOKEN + "')")
        self.assertEqual({f["rule"] for f in self.check_diff("--staged", code=1)["findings"]},
                         {"secret-literal", "debug-leftover"})
        tip = snapshot(self.repo)
        put(self.repo / "send flow.ts", "const n = 0")
        self.check_diff("--rev", tip, code=1)
        self.check_diff("--commit", tip, code=1)
        self.check_diff()
        put(self.repo / "untracked.ts", "debugger;")
        self.check_diff(code=1)
        self.assertIn("error", self.check_diff("--base", "missing", code=2))

    def test_index_context(self):
        self.stage("apps/vault/job.ts", "/*\nnote\n*/\nNumber(\n  rows\n)\nconsole.log('old')")
        snapshot(self.repo)
        self.stage("apps/vault/job.ts", "/*\neval(0)\n*/\nNumber(\n  amount\n)\nconsole.log('old')")
        put(self.repo / "apps/vault/job.ts", "corrected")
        findings = self.check_diff("--staged", "--base", "HEAD", code=1)["findings"]
        self.assertEqual([(f["rule"], f["line"]) for f in findings], [("float-money", 5)])

    def test_plus_content_cannot_redirect_next_hunk(self):
        self.stage("app.ts", "start\nkeep\nend\n")
        snapshot(self.repo)
        self.stage("app.ts", "++ counter\nkeep\nconsole.log(1)\n")
        findings = self.check_diff("--staged", "--base", "HEAD", code=1)["findings"]
        self.assertEqual([(f["file"], f["line"]) for f in findings], [("app.ts", 3)])

    def test_same_policy_rename(self):
        self.stage("old.ts", "console.log(1)")
        snapshot(self.repo)
        self.git("mv", "old.ts", "new.ts")
        self.assertEqual(self.check_diff("--staged", "--base", "HEAD")["files"], 0)

    def test_rename_across_boundary(self):
        self.stage("tests/helper.ts", "console.log(1)")
        snapshot(self.repo)
        self.git("mv", "tests/helper.ts", "helper.ts")
        self.check_diff("--staged", "--base", "HEAD", code=1)
        self.check_diff("--commit", snapshot(self.repo), code=1)

    def test_merge_only_checks_resolutions(self):
        self.stage("app.ts", "console.log('other')\n")
        side = snapshot(self.repo, ref="refs/heads/side")
        self.git("restore", "--source=HEAD", "--staged", "--worktree", "app.ts")
        self.stage("app.ts", "export const a = 1")
        ours = snapshot(self.repo)
        put(self.repo / ".git/MERGE_HEAD", side + "\n")
        self.stage("app.ts", "console.log('other')\nexport const a = 1")
        self.check_diff("--merge")
        self.stage("app.ts", "console.log('other')\nexport const a = 1\nNumber(amount)")
        self.check_diff("--merge", code=1)
        merged = snapshot(self.repo, parents=[ours, side])
        self.assertEqual([f["rule"] for f in self.check_diff("--commit", merged, code=1)["findings"]], ["float-money"])

if __name__ == "__main__": unittest.main()

"""Run the pinned scanner without publishing its output."""
import json, os, subprocess, tempfile
from pathlib import Path

def protected(path):
    return any(("wallet-keys" in p or p.endswith("-keypair.json") or p == "secrets" or
                p.startswith(".env") and p != ".env.example" or p.endswith(".env"))
               for p in str(path).lower().split("/")) or ".config/solana/" in str(path).lower()

def scanner():
    from state import directory
    return os.getenv("OB_TEST_GITLEAKS") or directory(".") / "bin/gitleaks"

def leaks(text="", blobs=None, policy=None):
    exe = scanner()
    config = Path(__file__).resolve().parents[1] / "gitleaks.toml"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        if policy is not None:
            config = root / "gitleaks.toml"
            config.write_text(policy)
        if blobs is not None:
            root /= "files"
            root.mkdir()
            for path, source in blobs.items():
                file = root / path
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(source)
        result = subprocess.run([exe, "stdin" if blobs is None else "dir", "-c", config, "--redact",
            "--ignore-gitleaks-allow", "-i", os.devnull, "--exit-code", "10", "-f", "json", "-r", "-"],
            cwd=root, input=text, capture_output=True, text=True)
        hits = json.loads(result.stdout or "null")
        if not isinstance(hits, list) or result.returncode != (10 if hits else 0): raise ValueError("workflow: gitleaks failed")
        return hits

def checked(text):
    if leaks(text): raise ValueError("possible secret, text withheld")
    return text

def strings(value):
    if isinstance(value, str): yield value
    elif isinstance(value, (list, dict)):
        for item in value.values() if isinstance(value, dict) else value:
            yield from strings(item)

def checked_json(data):
    checked("\n\n".join([json.dumps(data, ensure_ascii=False, indent=1), *strings(data)]))

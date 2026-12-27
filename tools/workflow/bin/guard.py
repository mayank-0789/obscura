#!/usr/bin/env python3
"""Prompt on raw text. Generated or encoded commands can evade a text reminder."""
import json, re, sys, subprocess
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import state
from textrules import leaks

def respond(decision, message):
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": decision,
                                             "permissionDecisionReason": message}}))
    sys.exit()

def reason(event):
    args = event["tool_input"]
    text = args.get("command", "")
    cwd = event.get("cwd", ".")
    def has(pattern):
        return re.search(pattern, text, re.I | re.S)

    def require(kind):
        if not state.approved(cwd, kind):
            respond("ask", f"No live {kind} approval is recorded for this task and commit. Allow only a harmless mention.")

    if has("OB_CODEX_RUN_TRUST"): return "Confirm the operator reviewed the launcher hash."
    if has(r"\bgh\s+(?:pr|issue|api)\b") and leaks(text): return "GitHub command text may contain a credential."
    if has(r"\bwf\b") and has(r"\b(approve|waive|auto-deploy)\b"):
        return "Confirm the requested approval, waiver or auto-deploy change."
    if has(r"\bhookspath\b|--no-v(?:e(?:r(?:i(?:fy?)?)?)?)?\b|\bgit\b.*\bcommit\b.*\s-[asqv]*n"):
        return "This may bypass Git hooks."
    if has(r"\bgit\b.*(?:\bclean\b.*\s-[a-z]*x|\bworktree\s+remove\b)"):
        return "This cleanup can delete ignored files."
    if has(r"(?:^|[^\w.])\.env(?!\.example(?![\w.-]))(?:\b|[-.*])|\.config/solana\b|-keypair\.json\b|"
           r"(?:/|[.\w*-])wallet-keys?|wallet-keys?/|(?:^|[^\w-])secrets/"):
        return "This names a protected credential path."
    if has(r"\bcodex\b(?!-run)") and has(r"danger-full-access|--yolo|--dangerously-bypass|\bexec\b"):
        return "Check for sandbox bypass and use codex-run for workers."
    if (has(r"\b(fly(?:ctl)?|wrangler|railway|vercel|terraform)\b") and has(r"\b(deploy|up|redeploy)\b|--prod")) or has(
        r"\bvercel(?:@\S+)?(?:\s+(?:\.|--yes))?\s*(?:$|[;|&>])|\bterraform\b.*\b(apply|destroy)\b|"
        r"\bgh\b.*\bworkflow\s+run\b|\b(npm|pnpm|yarn|bun)\b.*\bdeploy\b"):
        require("deploy")
    for chain in re.finditer(r"(?:^|[;&|\n(]|\b(?:sudo|npx|exec|env)\s+|>\S+\s+)\s*(?:\S*/)?(solana|spl-token|anchor)\b([^;&|\n]*)", text):
        if re.search(r"(?:-u\s*|--url[= ]+|--provider\.cluster[= ]+)(devnet|testnet|localhost|localnet|[dtl])\b", chain[2]): continue
        if re.search(r"\b(transfer|deploy|approve|delegate|withdraw|burn|mint|upgrade)\b|\$", chain[2]):
            require("mainnet")
            if re.search(r"\b(deploy|upgrade)\b", chain[2]):
                require("deploy")
        elif not (chain[1] == "anchor" and chain[2].strip() == "test" or
                  re.match(r"\s+(?:balance|account|address|config\s+get|confirm|--version)\b", chain[2])):
            return "This chain command may move funds or change authority."
    if has(r"scripts/[\w./-]*-send\b"):
        require("mainnet")
    if has(r"\bgh\b.*\bapi\b") and has(r"(?:-X\s*|--method[= ]+)(POST|PUT|PATCH|DELETE)|\s-(?:[a-z]*f|-(?:input|field|raw-field)\b)|\bmutation\b") and not has(r"/comments(?:/\d+)?(?:\s|$)"):
        return "This GitHub API call may write repository data."
    if has(r"\bgit\b.*\bupdate-ref\b.*\bmain\b"): return "This directly updates the main ref."
    if has(r"\bgit\b.*\bpush\b") and has(r"\bmain\b|--mirror|--all"):
        if has(r"--force|--delete|\s-[a-z]*[fd]\b|\+|\s:(refs/heads/)?main\b|--mirror|--all"):
            return "This push may delete or overwrite main."
        if state.auto_deploy(cwd) and not (has(r"\bHEAD:(refs/heads/)?main\b") and
                                          state.approved(cwd, "deploy", tip=state.git(cwd, "rev-parse", "HEAD"))):
            respond("deny", "A push to main needs a matching ready head and approval.")
    merge = has(r"\bgh\b.*\bpr\s+merge\b(?:\s+(\d+)\b)?")
    if merge or "merge" in event.get("tool_name", "").lower():
        number = merge[1] if merge else args.get("pullNumber", args.get("pull_number"))
        if not number or has(r"\s(?:--repo|-R)\b|GH_REPO=") or not state.approved(cwd, "deploy" if state.auto_deploy(cwd) else None, pr=number):
            respond("deny" if state.auto_deploy(cwd) else "ask", "Check the registered PR, ready head and deploy approval.")
        pr = subprocess.run(["gh", "pr", "view", str(number), "--json", "headRefName,headRefOid,baseRefName"],
                            cwd=cwd, text=True, capture_output=True, timeout=10)
        if pr.returncode or not state.matches(state.current(where=cwd)[1], json.loads(pr.stdout)):
            respond("deny", "The remote PR does not match the ready commit.")
    elif not text:
        return "The hook received no command."

try:
    warning = reason(json.load(sys.stdin))
except (ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired):
    warning = "The hook could not read the command."
if warning: respond("ask", warning)

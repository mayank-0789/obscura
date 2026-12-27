#!/bin/sh
# Fast stand-in for suites that test the callers. The rules are tested with the real scanner.
if [ "$1" = dir ]; then find . -type f -exec cat {} +; else cat; fi | tr '\n' ' ' |
  grep -qE 'ugk_[A-Za-z0-9_-]{16}|([0-9]+, *){31}' || { printf '[]'; exit 0; }
file=$(grep -rlE 'ugk_[A-Za-z0-9_-]{16}' . 2>/dev/null | head -1)
printf '[{"RuleID":"stub","File":"%s","StartLine":1,"Match":"REDACTED","Secret":"REDACTED"}]' "${file#./}"
exit 10

#!/bin/bash
set -euo pipefail
if [ "$#" != 1 ] || [ ! -f "$1" ]; then
  echo 'Usage: run.sh /path/to/tla2tools.jar' >&2
  exit 2
fi
jar="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp "$(dirname "$0")"/{PaymentIntent.tla,PaymentIntent.cfg} "$tmp"
cd "$tmp"
check_model() {
  java -cp "$jar" tlc2.TLC -workers 1 -config "$1" PaymentIntent
}
check_model PaymentIntent.cfg
for pair in Early:RetryAfterExpiry Stale:RetryWithFreshHistory Unrecorded:BroadcastRecorded; do
  sed "s/\"None\"/\"${pair%:*}\"/" PaymentIntent.cfg > mutant.cfg
  if check_model mutant.cfg > mutant.log 2>&1; then
    echo "Expected ${pair#*:} to fail" >&2
    exit 1
  fi
  cat mutant.log
  grep -Fq "Invariant ${pair#*:} is violated" mutant.log
done

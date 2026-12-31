#!/bin/bash
set -euo pipefail
if [ "$#" != 1 ] || [ ! -f "$1" ]; then
  echo 'Usage: run.sh /path/to/tla2tools.jar' >&2
  exit 2
fi
jar="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp "$(dirname "$0")"/*.{tla,cfg} "$tmp"
cd "$tmp"
check_model() {
  java -cp "$jar" tlc2.TLC -workers 1 -config "$2" "$1"
}
prove() {
  local model=$1
  shift
  check_model "$model" "$model.cfg"
  for pair in "$@"; do
    sed "s/\"None\"/\"${pair%:*}\"/" "$model.cfg" > mutant.cfg
    if check_model "$model" mutant.cfg > mutant.log 2>&1; then
      echo "Expected ${pair#*:} to fail" >&2
      exit 1
    fi
    cat mutant.log
    grep -Fq "Invariant ${pair#*:} is violated" mutant.log
  done
}
prove PaymentIntent Early:RetryAfterExpiry Stale:RetryWithFreshHistory Unrecorded:BroadcastRecorded
prove RoomLock NoLock:OpenHoldsTheLock Leak:NothingLeaks LateClock:NeverOpensLate \
  Blind:NothingSavedAfterTheEnd SaveGoesOn:NothingSavedAfterTheEnd Chatty:OnlyLiveTriesAskOthers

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

# The list of payments: settings that must hold, then one broken rule or known limit each.
list_case() {
  local expected=$1
  shift
  cp PaymentList.cfg case.cfg
  for pair in "$@"; do
    sed -i -E "s/^(  ${pair%%=*} = ).*/\1${pair#*=}/" case.cfg
    grep -Fxq "  ${pair%%=*} = ${pair#*=}" case.cfg
  done
  if check_model PaymentList case.cfg > case.log 2>&1; then
    [ "$expected" = holds ] || { echo "Expected $expected to fail: $*" >&2; exit 1; }
  else
    grep -Fq "Invariant $expected is violated" case.log || { cat case.log; exit 1; }
  fi
  echo "PaymentList $* $expected: $(grep -oE '[0-9]+ distinct states' case.log | tail -1)"
}
withdraw='Kind="withdraw"' home='Kind="home"' deposit='Kind="deposit"'
older='Copy="list"' during='Other="during"' umbra='Power="umbra"' before='LandBy="before"'

list_case holds
list_case holds "$before"
list_case holds "$older"
list_case holds "$umbra" Crashes=2
list_case holds "$withdraw" Keeps=FALSE Crashes=2
list_case holds "$withdraw" 'LandBy="answer"'
list_case holds "$withdraw" "$umbra" Crashes=2
list_case holds "$withdraw" 'Power="list"' Crashes=2
list_case holds "$withdraw" 'Other="after"'
list_case holds "$withdraw" 'Want="two"' Crashes=2
list_case holds "$deposit"
list_case holds "$deposit" 'Want="twice"' Tries=3
list_case holds "$home"
list_case holds "$home" "$before"
list_case holds "$home" "$older"
list_case holds "$home" 'Power="list"'

list_case WrittenBeforeSent 'Fault="Unwritten"'
list_case OneAtATime 'Fault="DoubleClick"'
list_case NobodyPaidTwice 'Fault="Twin"'
list_case NobodyPaidTwice 'Fault="Strangers"' "$older"
list_case NobodyPaidTwice 'Fault="GateEarly"' "$older"
list_case NobodyPaidTwice 'Fault="Silent"' "$older"
list_case NobodyPaidTwice 'Fault="OldHistory"' "$older"
list_case NotPaidIsTrue 'Fault="Early"'
list_case NotPaidIsTrue 'Fault="Freed"'
list_case NotPaidIsTrue 'Fault="Clock"' "$before"
list_case NotPaidIsTrue 'Fault="LetGo"' "$withdraw" "$umbra"
list_case NotPaidIsTrue 'Fault="Absent"' 'Copy="all"'
list_case PaidIsTrue 'Fault="NotesOnly"' "$home" 'Want="two"' "$during"
list_case CountedOnce 'Fault="BothPaid"' "$home"
list_case CountedOnce 'Fault="Forgets"' "$home" Tries=3
list_case CountedOnce 'Fault="LateTwice"' "$home"

# What no list can prevent.
list_case NobodyPaidTwice "$during"
list_case NobodyPaidTwice 'Copy="all"'

# A second try after a closed one must be reachable, or the cases above prove nothing.
sed -i 's/^INVARIANTS .*/INVARIANTS NoSecondTry/' PaymentList.cfg
list_case NoSecondTry

#!/bin/sh
if [ "$1" = mainnet ]; then
  echo "Lane B is unavailable. See tools/workflow/playbooks/mainnet.md." >&2
  exit 2
fi
if [ -z "$NODE_PATH" ]; then
  NODE_PATH="$(npm root -g)"
  export NODE_PATH
fi
exec python3 -I "$(dirname "$0")/bundle.py" "$@"

# Git starts these hooks at the current worktree's root.
WF="$(git rev-parse --show-toplevel)/tools/workflow/bin" || exit 1
set -o pipefail

chain() {
  local name=$1 prev own hook
  shift
  prev=$(git config --path --get wf.prevHooksPath)
  own="$(git rev-parse --git-common-dir)/hooks/$name" || return 1
  for hook in "${prev:+$prev/$name}" "$own"; do
    [ -x "$hook" ] && [ ! "$hook" -ef "$0" ] || continue
    if [ "$name" = pre-push ]; then
      printf '%s' "$input" | "$hook" "$@" || return $?
    else
      "$hook" "$@" || return $?
    fi
    [ "$hook" -ef "$own" ] && break
  done
  return 0
}

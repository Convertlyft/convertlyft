#!/usr/bin/env bash
# Give this worktree a node_modules from a donor worktree without copying it, with every workspace package
# (@convertlyft/*, convertlyft, convertlyft-pixel, their .bin entries) pointing at THIS worktree's own code.
# A plain `ln -s <donor>/node_modules` makes @convertlyft/db resolve to the donor's packages, so typecheck and
# tests read the other branch (false tsc errors, 2026-10-19). Caches (.cache, .vite) are not shared.
# Usage: scripts/worktree-link.sh <donor-worktree>   Check: readlink -f node_modules/@convertlyft/db
set -euo pipefail
donor=$(cd "${1:?usage: scripts/worktree-link.sh <donor-worktree>}" && pwd -P)
here=$(git rev-parse --show-toplevel)
[ -e "$here/node_modules" ] && { echo "worktree-link: $here/node_modules exists; remove it first" >&2; exit 1; }
[ "$donor" = "$here" ] && { echo "worktree-link: the donor is this worktree" >&2; exit 1; }

place() { # $1 donor entry, $2 link to make: a workspace package is re-pointed into this worktree
  local t; t=$(readlink -f "$1")
  case "$t" in
    "$donor"/node_modules/* | "$donor"/*/node_modules/*) ln -s "$1" "$2" ;;
    "$donor"/*) ln -s "$here/${t#"$donor"/}" "$2" ;;
    *) ln -s "$1" "$2" ;;
  esac
}
link_nm() { # $1 a donor node_modules, $2 the one to make here
  mkdir "$2"
  for e in "$1"/* "$1"/.bin "$1"/.package-lock.json; do
    [ -e "$e" ] || continue
    n=$(basename "$e")
    if [ "$n" = .bin ] || [[ "$n" == @* ]]; then
      mkdir "$2/$n"
      for c in "$e"/*; do place "$c" "$2/$n/$(basename "$c")"; done
    else
      place "$e" "$2/$n"
    fi
  done
}
link_nm "$donor/node_modules" "$here/node_modules"
# A workspace's own node_modules (apps/web/node_modules/esbuild…) holds the versions CI resolves for it.
for ws in "$donor"/apps/* "$donor"/packages/* "$donor"/apps/shopify/extensions/*; do
  rel=${ws#"$donor"/}
  if [ -d "$ws/node_modules" ] && [ -d "$here/$rel" ] && [ ! -e "$here/$rel/node_modules" ]; then
    link_nm "$ws/node_modules" "$here/$rel/node_modules"
  fi
done

# ponytail: the check is the script's own last step; a link still reaching into the donor's code fails it.
bad=$(find "$here" -maxdepth 6 -path "$here/.git" -prune -o -path '*/node_modules/*' -type l -print 2>/dev/null \
  | xargs -r readlink -f | grep -E "^$donor/" | grep -v -E "^$donor/(.*/)?node_modules/" || true)
[ -z "$bad" ] || { echo "worktree-link: still pointing at the donor: $bad" >&2; exit 1; }
echo "worktree-link: node_modules from $donor; @convertlyft/db -> $(readlink -f "$here/node_modules/@convertlyft/db")"

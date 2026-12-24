#!/usr/bin/env bash
# Worktree storage root: single source of truth.
#
# Decision record: android/docs/decisions/2026-12-16-worktree-storage-root.md
#
# Usage (source, never execute as a bare command):
#   . scripts/worktree-root.sh            # exports ZTERM_WORKTREE_ROOT
#   zterm_worktree_path <name>            # prints <root>/<name>
#   zterm_worktree_add <name> [base-ref]  # git worktree add <root>/<name>
#
# The root lives on the external extension volume, never on /tmp,
# /private/tmp or ~/.codex. If the volume is not mounted, or the root does not
# actually resolve onto that mounted volume, this script fails loudly and exits
# non-zero; it never falls back to a temporary directory.
#
# Guard contract: the guard accepts a root only when BOTH hold.
#   1. `df -P <root>` reports the mount-point column exactly equal to
#      /Volumes/extension (exact string match, not a prefix/glob match).
#   2. The physical (symlink-resolved) root path is /Volumes/extension itself or
#      sits below /Volumes/extension/ (path-boundary match, so
#      /Volumes/extension2 can never satisfy it).
# Anything else -- /tmp, /private/tmp, ~/.codex, an unmounted path, or a
# subdirectory that is a different filesystem -- fails loudly.

ZTERM_WORKTREE_ROOT="${ZTERM_WORKTREE_ROOT:-/Volumes/extension/playground/zterm}"

# The one volume worktrees are allowed to live on.
ZTERM_WORKTREE_VOLUME="/Volumes/extension"

# Print the filesystem mount point that contains <path>, or nothing on failure.
# df -P guarantees one record per line and keeps the mount point as the tail
# fields, so a mount point containing spaces is preserved intact.
_zterm_worktree_mount_point_of() {
  [ "$#" -eq 1 ] && [ -n "$1" ] || return 1
  df -P "$1" 2>/dev/null | awk 'NR == 2 { for (i = 6; i <= NF; i++) printf "%s%s", $i, (i < NF ? " " : ""); printf "\n" }'
}

# Print the physical (symlink-resolved) form of <path>, tolerating a path whose
# leaf does not exist yet: the nearest existing ancestor is resolved with
# `cd -P` + `pwd -P` and the missing tail is re-appended verbatim.
_zterm_worktree_physical_path() {
  [ "$#" -eq 1 ] && [ -n "$1" ] || return 1
  local probe="$1" tail="" real
  while [ -n "$probe" ] && [ "$probe" != "/" ] && [ ! -e "$probe" ]; do
    tail="/$(basename "$probe")$tail"
    probe="$(dirname "$probe")"
  done
  [ -e "$probe" ] || return 1
  real="$(cd -P -- "$probe" 2>/dev/null && pwd -P)" || return 1
  [ -n "$real" ] || return 1
  if [ "$real" = "/" ]; then
    printf '%s\n' "$tail"
  else
    printf '%s%s\n' "$real" "$tail"
  fi
}

# Guard: accept only a root that really resolves onto the mounted extension
# volume. Prints an explicit reason to stderr and returns non-zero otherwise.
_zterm_worktree_root_require_mount() {
  local root="${1:-$ZTERM_WORKTREE_ROOT}" physical mount_point

  if [ ! -d "$ZTERM_WORKTREE_VOLUME" ]; then
    printf 'zterm-worktree-root: ERROR: %s is not mounted; refusing to place worktrees anywhere else.\n' "$ZTERM_WORKTREE_VOLUME" >&2
    printf 'zterm-worktree-root: mount the extension volume, then retry.\n' >&2
    return 1
  fi

  physical="$(_zterm_worktree_physical_path "$root")"
  if [ -z "$physical" ]; then
    printf 'zterm-worktree-root: ERROR: cannot resolve a physical path for worktree root %s; refusing to place worktrees anywhere else.\n' "$root" >&2
    return 1
  fi

  mount_point="$(_zterm_worktree_mount_point_of "$physical")"
  if [ -z "$mount_point" ]; then
    printf 'zterm-worktree-root: ERROR: cannot resolve the filesystem mount point of %s (physical path: %s); refusing to place worktrees anywhere else.\n' "$root" "$physical" >&2
    return 1
  fi

  if [ "$mount_point" != "$ZTERM_WORKTREE_VOLUME" ]; then
    printf 'zterm-worktree-root: ERROR: worktree root %s resolves to %s, which is mounted at %s, not at %s.\n' \
      "$root" "$physical" "$mount_point" "$ZTERM_WORKTREE_VOLUME" >&2
    printf 'zterm-worktree-root: refusing to place worktrees anywhere else; point ZTERM_WORKTREE_ROOT at a path on %s.\n' "$ZTERM_WORKTREE_VOLUME" >&2
    return 1
  fi

  if [ "$physical" != "$ZTERM_WORKTREE_VOLUME" ] && [ "${physical#"$ZTERM_WORKTREE_VOLUME"/}" = "$physical" ]; then
    printf 'zterm-worktree-root: ERROR: worktree root %s resolves to %s, which is outside %s/.\n' \
      "$root" "$physical" "$ZTERM_WORKTREE_VOLUME" >&2
    printf 'zterm-worktree-root: refusing to place worktrees anywhere else; point ZTERM_WORKTREE_ROOT at a path on %s.\n' "$ZTERM_WORKTREE_VOLUME" >&2
    return 1
  fi

  return 0
}

zterm_worktree_root() {
  _zterm_worktree_root_require_mount || return 1
  printf '%s\n' "$ZTERM_WORKTREE_ROOT"
}

zterm_worktree_path() {
  if [ "$#" -ne 1 ] || [ -z "$1" ]; then
    printf 'zterm-worktree-root: ERROR: usage: zterm_worktree_path <name>\n' >&2
    return 1
  fi
  _zterm_worktree_root_require_mount || return 1
  printf '%s/%s\n' "$ZTERM_WORKTREE_ROOT" "$1"
}

# Create a worktree under the governed root.
#   zterm_worktree_add <name> [base-ref]
# base-ref defaults to HEAD of the current repository.
zterm_worktree_add() {
  if [ "$#" -lt 1 ] || [ -z "$1" ]; then
    printf 'zterm-worktree-root: ERROR: usage: zterm_worktree_add <name> [base-ref]\n' >&2
    return 1
  fi
  local target
  target="$(zterm_worktree_path "$1")" || return 1
  if [ -e "$target" ]; then
    printf 'zterm-worktree-root: ERROR: target already exists: %s\n' "$target" >&2
    return 1
  fi
  _zterm_worktree_root_require_mount || return 1
  mkdir -p "$ZTERM_WORKTREE_ROOT" || return 1
  git worktree add "$target" "${2:-HEAD}" --detach
}

# Validate at source time so a broken volume is caught before any worktree
# command runs. `return` is used because this file is meant to be sourced.
if ! _zterm_worktree_root_require_mount; then
  return 1 2>/dev/null || exit 1
fi

export ZTERM_WORKTREE_ROOT

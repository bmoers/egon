#!/bin/sh
# egon's start on a Mac. In a terminal of your own:
#
#   curl -fsSL https://raw.githubusercontent.com/bmoers/egon/main/install.sh | sh
#
# It installs what egon needs from Homebrew where it is missing (node 22.18 or later, gh, Claude
# Code), logs gh in to GitHub, and ends with what is left to you, set apart as egon's commands
# do it ("Your turn"): installing egon into a repository, then /egon:setup. Nothing else: no sudo
# of its own, no settings, no repository is changed. Where Homebrew is missing, its own
# installer runs and asks for your password.
set -eu

EGON_REPO=bmoers/egon
# Where the release tags come from; a test points it at a repository of its own.
RELEASES="${EGON_RELEASES:-https://github.com/$EGON_REPO.git}"

say() { printf '%s\n' "$*"; }
fail() {
  printf 'egon: %s\n' "$*" >&2
  exit 1
}

# Logins and questions read from the terminal, also when this script comes through a pipe.
interactive() {
  if [ -t 0 ]; then
    "$@"
  elif (exec </dev/tty) 2>/dev/null; then
    "$@" </dev/tty
  else
    "$@"
  fi
}

node_ok() {
  command -v node >/dev/null 2>&1 &&
    node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)'
}

# Everything in one function, called on the last line: a download cut off midway runs nothing.
main() {
  [ "$(uname -s)" = Darwin ] || fail 'egon runs on macOS.'

  # Homebrew: Apple silicon's, in /opt/homebrew, which egon's daemon uses too.
  if ! command -v brew >/dev/null 2>&1; then
    if [ ! -x /opt/homebrew/bin/brew ]; then
      say 'Homebrew is missing; its installer (https://brew.sh) runs now and asks for your password.'
      interactive /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
    fi
    eval "$(/opt/homebrew/bin/brew shellenv)"
  fi

  if ! node_ok; then
    say 'node 22.18 or later: brew install node'
    brew install node
  fi
  if ! command -v gh >/dev/null 2>&1; then
    say 'gh: brew install gh'
    brew install gh
  fi
  if ! command -v claude >/dev/null 2>&1; then
    say 'Claude Code: brew install --cask claude-code'
    brew install --cask claude-code
  fi
  if ! gh auth status --hostname github.com >/dev/null 2>&1; then
    say 'gh is not logged in to github.com:'
    interactive gh auth login --hostname github.com
  fi

  # The release to install: the one the repository here pins, else the newest.
  tag=''
  if top=$(git rev-parse --show-toplevel 2>/dev/null) && [ -f "$top/.claude/settings.json" ] && grep -q "\"$EGON_REPO\"" "$top/.claude/settings.json"; then
    tag=$(sed -n 's/.*"ref"[[:space:]]*:[[:space:]]*"\(v[0-9][0-9.]*\)".*/\1/p' "$top/.claude/settings.json" | head -n 1)
  fi
  pinned=$tag
  if [ -z "$tag" ]; then
    tag=$(git ls-remote --tags --refs "$RELEASES" 2>/dev/null | sed -n 's#.*refs/tags/v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$#\1#p' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)
    [ -n "$tag" ] || fail "cannot read the releases of egon from $RELEASES"
    tag="v$tag"
  fi

  # Over SSH the login keychain stays locked, and nothing may ask to unlock it: egon secret and
  # egon app-key import could not store there (two Macs, 2026-12-05). `security` ends with 36,
  # errSecInteractionNotAllowed; then the block unlocks it before Claude Code starts.
  locked=''
  if command -v security >/dev/null 2>&1; then
    rc=0
    security show-keychain-info >/dev/null 2>&1 || rc=$?
    if [ "$rc" -eq 36 ]; then locked=1; fi
  fi

  # What is left is the person's: the block "Your turn", as egon's commands print it.
  say "Homebrew, node, gh and Claude Code are there, and gh is logged in."
  say ''
  say '── Your turn ───────────────────────────────────────────────────────────'
  say ''
  say "In your own terminal, at the root of a clone of your project's"
  say 'repository from GitHub:'
  say ''
  n=1
  if [ -z "$pinned" ]; then
    say "  $n  Pin egon at the release below in .claude/settings.json, through a"
    say "     pull request; the README shows how:"
    say "     https://github.com/$EGON_REPO#installation"
    say ''
    n=$((n + 1))
  fi
  say "  $n  Make egon known to Claude Code there:"
  say ''
  say "       claude plugin marketplace add $EGON_REPO@$tag --scope project"
  say '       claude plugin install egon@egon --scope project'
  say ''
  n=$((n + 1))
  if [ -n "$locked" ]; then
    say "  $n  Unlock the login keychain: over SSH it stays locked, and egon keeps"
    say '     your secrets there. It asks for your login password; nothing shows'
    say '     while you type:'
    say ''
    say '       security unlock-keychain'
    say ''
    n=$((n + 1))
  fi
  say "  $n  Start Claude Code there and trust the folder:"
  say ''
  say '       claude'
  say ''
  say '     Then type /egon:setup. It goes through the rest with you: the'
  say '     GitHub App (or a key of its own for an app you have), a Claude'
  say '     token, and Telegram for questions on your phone.'
  say ''
  say '────────────────────────────────────────────────────────────────────────'
}

main "$@"

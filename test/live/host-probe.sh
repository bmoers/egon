#!/bin/bash
# shellcheck disable=SC2046 # $(safe …) splits into NAME=value words on purpose
# Live probe of ADR-010 §2.8 (autonomous operation) on this Mac. Not part of `npm test`, never
# run in CI: it creates two hidden users, a group, a sudoers file and a LaunchDaemon, all named
# _egon_probe / egon-probe and marked, and removes them again at the end.
#
#   sudo test/live/host-probe.sh [--keep] [--look] [--no-claude] [--claude <path>] [--tag <tag>]
#   sudo test/live/host-probe.sh --remove
#
# Run it with sudo from your own account. It reads the Claude token from your Keychain
# (egon-claude-token) for one `claude -p` with Haiku, run as the agent user by the core user
# under launchd, without anyone's login session. It touches only what carries its marker and
# refuses to start when a name it needs exists without one. --keep leaves everything in place
# (the daemon stays loaded for a reboot test); --remove takes it all away. --look pauses so you
# can check System Settings for the hidden users.
#
# Results: a new file /tmp/egon-host-probe.XXXXXX of yours, named at the start. `ok` means as ADR-010 expects, `DIFF` differs, `info`
# records a fact. Section A keeps its DIFFs on purpose: it shows why §2.4 gives the agent clones
# of its own. The results go into ADR-010 and CLAUDE.md by hand.
#
# Sections: U users, D directories and secrets, S sudo, E environment through sudo, V ps, R
# binaries, H the owner's home, A git with a shared .git (the ADR's draft), C git with a clone of
# the agent's own, N npm, P the plugin installed by the core user, L launchd, X removal.

set -o pipefail
PROBE=egon-host-probe
CORE=_egon_probe
AGENT=_egon_probe_agent
GROUP=_egon_probe
BASE=/var/egon/probe
SUDOERS=/etc/sudoers.d/egon-probe
LABEL=works.egon.probe
PLIST=/Library/LaunchDaemons/$LABEL.plist
SYS_PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
TO=(/usr/bin/perl -e 'alarm shift; exec @ARGV')

KEEP=0 LOOK=0 CLAUDE=1 REMOVE=0 CLAUDE_BIN='' TAG=''
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP=1 ;;
    --look) LOOK=1 ;;
    --no-claude) CLAUDE=0 ;;
    --claude) shift; CLAUDE_BIN=$1 ;;
    --tag) shift; TAG=$1 ;;
    --remove) REMOVE=1 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

die() { echo "host-probe: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run it with sudo"
[ -n "$SUDO_USER" ] && [ "$SUDO_USER" != root ] || die "run it with sudo from your own account"
OWNER=$SUDO_USER
OWNER_HOME=$(dscl . -read "/Users/$OWNER" NFSHomeDirectory | awk '{print $2}')
HERE=$(cd "$(dirname "$0")/../.." && pwd)

# --- markers: only what carries one is touched -------------------------------------------------
exists_user()  { dscl . -read "/Users/$1" RecordName >/dev/null 2>&1; }
marked_user()  { dscl . -read "/Users/$1" Comment 2>/dev/null | grep -q 'egon:probe:'; }
exists_group() { dscl . -read "/Groups/$1" RecordName >/dev/null 2>&1; }
marked_group() { dscl . -read "/Groups/$1" Comment 2>/dev/null | grep -q 'egon:probe:'; }

refuse_foreign() {
  local u
  for u in "$CORE" "$AGENT"; do
    if exists_user "$u" && ! marked_user "$u"; then die "user $u exists without the probe's marker; not touching it"; fi
  done
  if exists_group "$GROUP" && ! marked_group "$GROUP"; then die "group $GROUP exists without the probe's marker"; fi
  if [ -e "$BASE" ] && [ ! -f "$BASE/.$PROBE" ]; then die "$BASE exists without the probe's marker"; fi
  if [ -e "$SUDOERS" ] && ! grep -q "$PROBE" "$SUDOERS"; then die "$SUDOERS exists without the probe's marker"; fi
  if [ -e "$PLIST" ] && ! grep -q "$PROBE" "$PLIST"; then die "$PLIST exists without the probe's marker"; fi
  return 0
}

cleanup() {
  local u
  launchctl bootout "system/$LABEL" 2>/dev/null
  if [ -f "$PLIST" ] && grep -q "$PROBE" "$PLIST"; then rm -f "$PLIST"; fi
  if [ -f "$SUDOERS" ] && grep -q "$PROBE" "$SUDOERS"; then rm -f "$SUDOERS"; fi
  for u in "$AGENT" "$CORE"; do
    if marked_user "$u"; then pkill -KILL -u "$u" 2>/dev/null; dscl . -delete "/Users/$u"; fi
  done
  if marked_group "$GROUP"; then dscl . -delete "/Groups/$GROUP"; fi
  if [ -f "$BASE/.$PROBE" ]; then rm -rf "$BASE"; fi
  rmdir /var/egon 2>/dev/null
  dscacheutil -flushcache
  return 0
}

if [ "$REMOVE" = 1 ]; then refuse_foreign; cleanup; echo "host-probe: removed what carried the marker"; exit 0; fi
refuse_foreign
cleanup

# --- output ------------------------------------------------------------------------------------
# Made by the owner with O_EXCL under a random name: root never writes to a name in /tmp that
# someone else could have placed a symlink at.
OUT=$(sudo -u "$OWNER" mktemp /tmp/egon-host-probe.XXXXXX) || die "cannot create the results file"
echo "host-probe: results go to $OUT"
say()  { printf '%s\n' "$*" | tee -a "$OUT"; }
info() { local id=$1; shift; say "info $id  $*"; }
# run <command...>: sets RC, STDOUT and STDERR (first 600 characters, one line, without the
# timestamp prefix and the dashed lines of Apple's tools).
run() {
  local f; f=$(mktemp)
  STDOUT=$("$@" 2>"$f"); RC=$?
  STDERR=$(sed -e 's/^[0-9-]* [0-9:.]* [^ ]*\] //' -e '/^-*$/d' "$f" | head -c 600 | tr '\n' ' '); rm -f "$f"
}
# expect <id> <ok|fail> <what> <command...>: ok when the command succeeds or fails as expected.
expect() {
  local id=$1 want=$2 what=$3 got=ok; shift 3
  run "$@"
  [ "$RC" = 0 ] || got=fail
  if [ "$got" = "$want" ]; then
    if [ "$want" = fail ]; then say "ok   $id  $what (exit $RC${STDERR:+: $STDERR})"; else say "ok   $id  $what"; fi
  else
    say "DIFF $id  $what: expected $want, got exit $RC${STDERR:+: $STDERR}"
  fi
}
# as <user> <umask> <dir> [NAME=value ...] -- <command...>: a clean environment, like the core's.
as() {
  local user=$1 mask=$2 dir=$3 home vars=(); shift 3
  case "$user" in "$CORE") home=$HOME_CORE ;; "$AGENT") home=$HOME_AGENT ;; *) home=$OWNER_HOME ;; esac
  while [ $# -gt 0 ] && [ "$1" != -- ]; do vars+=("$1"); shift; done
  shift
  sudo -n -u "$user" /usr/bin/env -i HOME="$home" USER="$user" LOGNAME="$user" PATH="$SYS_PATH" LANG=en_US.UTF-8 \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 DISABLE_AUTOUPDATER=1 \
    GIT_AUTHOR_NAME=egon-probe GIT_AUTHOR_EMAIL=probe@egon.invalid GIT_COMMITTER_NAME=egon-probe GIT_COMMITTER_EMAIL=probe@egon.invalid \
    ${vars[@]+"${vars[@]}"} /bin/bash -c 'umask "$0" && cd "$1" && shift && exec "$@"' "$mask" "$dir" "$@"
}
safe() { echo GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory "GIT_CONFIG_VALUE_0=$1"; }

# --- the token, first: a Keychain prompt shows before anything is created ----------------------
TOKEN=
if [ "$CLAUDE" = 1 ]; then
  [ -n "$CLAUDE_BIN" ] || CLAUDE_BIN=$(readlink -f "$OWNER_HOME/.local/bin/claude" 2>/dev/null)
  [ -x "$CLAUDE_BIN" ] || die "no claude at $OWNER_HOME/.local/bin/claude; pass --claude <path> or --no-claude"
  TOKEN=$(sudo -u "$OWNER" /usr/bin/security find-generic-password -a "$OWNER" -s egon-claude-token -w 2>/dev/null)
  [ -n "$TOKEN" ] || die "no egon-claude-token for $OWNER in the Keychain; pass --no-claude to skip the claude checks"
fi
[ -n "$TAG" ] || TAG=$(sudo -u "$OWNER" git -C "$HERE" describe --tags --abbrev=0 2>/dev/null)

trap 'exit 130' INT TERM
trap 'if [ "$KEEP" = 1 ]; then say "kept: remove it all with sudo $0 --remove"; else cleanup; say "removed: users, group, sudoers file, daemon, $BASE"; fi' EXIT

say "# egon host probe $(date '+%Y-%m-%d %H:%M'), macOS $(sw_vers -productVersion), $(sudo -V | head -1), $(/opt/homebrew/bin/git --version), claude ${CLAUDE_BIN##*/}"

# --- U: users ----------------------------------------------------------------------------------
used=$( { dscl . -list /Users UniqueID; dscl . -list /Groups PrimaryGroupID; } | awk '{print $2}' | sort -n | uniq)
free=()
for n in $(seq 450 499); do
  echo "$used" | grep -qx "$n" || free+=("$n")
  [ ${#free[@]} = 2 ] && break
done
[ ${#free[@]} = 2 ] || die "no two free IDs in 450-499"
GID=${free[0]} CORE_UID=${free[0]} AGENT_UID=${free[1]}
HOME_CORE=$BASE/home/core HOME_AGENT=$BASE/home/agent
info U0 "IDs: group and core $GID, agent $AGENT_UID; highest ID below 450 in use: $(echo "$used" | awk '$1<450' | tail -1); in use from 400 to 499: $(echo "$used" | awk '$1>=400 && $1<500' | tr '\n' ' ')"

mk_group() {
  dscl . -create "/Groups/$GROUP" && dscl . -create "/Groups/$GROUP" Comment "egon:probe:group" &&
    dscl . -create "/Groups/$GROUP" PrimaryGroupID "$GID" && dscl . -create "/Groups/$GROUP" RealName "egon probe" &&
    dscl . -create "/Groups/$GROUP" Password '*'
}
mk_user() { # name uid home realname mark
  dscl . -create "/Users/$1" && dscl . -create "/Users/$1" Comment "$5" &&
    dscl . -create "/Users/$1" UniqueID "$2" && dscl . -create "/Users/$1" PrimaryGroupID "$GID" &&
    dscl . -create "/Users/$1" UserShell /usr/bin/false && dscl . -create "/Users/$1" NFSHomeDirectory "$3" &&
    dscl . -create "/Users/$1" RealName "$4" && dscl . -create "/Users/$1" Password '*' &&
    dscl . -create "/Users/$1" IsHidden 1
}
expect U1 ok "group $GROUP with dscl" mk_group
expect U2 ok "user $CORE with dscl: hidden, shell /usr/bin/false, no password" mk_user "$CORE" "$CORE_UID" "$HOME_CORE" "egon probe core" "egon:probe:core"
expect U3 ok "user $AGENT with dscl" mk_user "$AGENT" "$AGENT_UID" "$HOME_AGENT" "egon probe agent" "egon:probe:agent"
expect U4 ok "both users in the group (dseditgroup)" sh -c "dseditgroup -o edit -a $CORE -t user $GROUP && dseditgroup -o edit -a $AGENT -t user $GROUP"
dscacheutil -flushcache
info U5 "$(id "$CORE") / $(id "$AGENT")"
info U6 "found by the marker (dscl . -list /Users Comment): $(dscl . -list /Users Comment | grep 'egon:probe:' | awk '{print $1}' | tr '\n' ' ')"
info U7 "record: $(dscl . -read "/Users/$CORE" IsHidden UserShell Password GeneratedUID 2>&1 | tr '\n' ' ')"
expect U8 fail "no login: a password check with an empty password fails" dscl . -authonly "$CORE" ""
expect U9 fail "no login: sudo -i fails (login shell /usr/bin/false)" sudo -n -i -u "$CORE" true

# --- D: directories and secrets ----------------------------------------------------------------
mkdir -p /var/egon && chmod 755 /var/egon
mkdir -p "$BASE" && touch "$BASE/.$PROBE"
R=$(cd "$BASE" && pwd -P)
mkdir -p "$HOME_CORE" "$HOME_AGENT" "$BASE/secrets" "$BASE/logs" "$BASE/state" "$BASE/bin" "$BASE/work"
chown root:"$GROUP" "$BASE" && chmod 750 "$BASE"
chown root:wheel "$BASE/bin" && chmod 755 "$BASE/bin"
chown "$CORE:$GROUP" "$HOME_CORE" "$BASE/secrets" "$BASE/state" "$BASE/logs"
chmod 750 "$HOME_CORE" "$BASE/logs"; chmod 700 "$BASE/secrets" "$BASE/state"
chown "$AGENT:$GROUP" "$HOME_AGENT" "$BASE/work"; chmod 700 "$HOME_AGENT"; chmod 750 "$BASE/work"
(umask 077; echo "egon-probe-dummy-key" > "$BASE/secrets/app-key")
if [ -n "$TOKEN" ]; then (umask 077; printf '%s' "$TOKEN" > "$BASE/secrets/claude-token"); fi
TOKEN=
chown "$CORE:$GROUP" "$BASE/secrets/"*
info D0 "$BASE is $R; layout: $(cd "$BASE" && stat -f '%N %Sp %Su:%Sg' . home/core home/agent secrets logs state work | tr '\n' ';')"
expect D1 ok   "the core reads its secret file (0600 in 0700)" as "$CORE" 027 "$BASE" -- cat "$BASE/secrets/app-key"
expect D2 fail "the agent cannot read it" as "$AGENT" 027 "$HOME_AGENT" -- cat "$BASE/secrets/app-key"
expect D3 fail "$OWNER cannot enter $BASE" as "$OWNER" 022 / -- ls "$BASE"

# --- S: sudo -----------------------------------------------------------------------------------
cat > "$BASE/sudoers.tmp" <<EOF
# $PROBE: removed when the probe ends (test/live/host-probe.sh)
Defaults:$CORE env_keep += "EGON_PROBE_KEPT CLAUDE_CODE_OAUTH_TOKEN"
$CORE ALL=($AGENT) NOPASSWD: ALL
EOF
expect S0 ok "the sudoers file passes visudo -cf" visudo -cf "$BASE/sudoers.tmp"
# A broken file in sudoers.d breaks sudo for everyone: install only what passed.
[ "$RC" = 0 ] || die "the sudoers file did not pass visudo; not installed"
install -m 0440 -o root -g wheel "$BASE/sudoers.tmp" "$SUDOERS" && rm -f "$BASE/sudoers.tmp"
expect S1 ok   "all sudoers files still pass visudo -c" visudo -c
[ "$RC" = 0 ] || { rm -f "$SUDOERS"; die "visudo -c failed with the probe's file; removed it again"; }
expect S2 ok   "core -> agent (sudo -n -u $AGENT)" as "$CORE" 027 "$HOME_CORE" -- sudo -n -u "$AGENT" /usr/bin/true
expect S3 fail "core -> root is refused" as "$CORE" 027 "$HOME_CORE" -- sudo -n /usr/bin/true
expect S4 fail "core -> $OWNER is refused" as "$CORE" 027 "$HOME_CORE" -- sudo -n -u "$OWNER" /usr/bin/true
expect S5 fail "agent -> core is refused" as "$AGENT" 027 "$HOME_AGENT" -- sudo -n -u "$CORE" /usr/bin/true
expect S6 fail "agent -> root is refused" as "$AGENT" 027 "$HOME_AGENT" -- sudo -n /usr/bin/true

# --- E: what reaches the agent through sudo ----------------------------------------------------
E_VARS=(EGON_PROBE_KEPT=1 EGON_PROBE_PRESERVED=1 EGON_PROBE_DROPPED=1 CLAUDE_CODE_OAUTH_TOKEN=dummy TMPDIR=/private/tmp/core-tmp
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=/x)
arrived() { local n s=; for n in "$@"; do if echo "$STDOUT" | grep -q "^$n="; then s="$s $n:yes"; else s="$s $n:no"; fi; done; echo "$s"; }
val() { echo "$STDOUT" | sed -n "s/^$1=//p" | head -1; }
NAMES="EGON_PROBE_KEPT EGON_PROBE_PRESERVED EGON_PROBE_DROPPED CLAUDE_CODE_OAUTH_TOKEN GIT_CONFIG_COUNT TMPDIR"
run as "$CORE" 027 "$HOME_CORE" "${E_VARS[@]}" -- sudo -n -u "$AGENT" /usr/bin/env
info E1 "sudo without flags (exit $RC):$(arrived $NAMES); HOME=$(val HOME) USER=$(val USER) SHELL=$(val SHELL) PATH=$(val PATH)"
run as "$CORE" 027 "$HOME_CORE" "${E_VARS[@]}" HOME="$HOME_AGENT" -- sudo -n -u "$AGENT" \
  --preserve-env=EGON_PROBE_PRESERVED,HOME,TMPDIR,GIT_CONFIG_COUNT,GIT_CONFIG_KEY_0,GIT_CONFIG_VALUE_0 /usr/bin/env
info E2 "sudo --preserve-env=EGON_PROBE_PRESERVED,HOME,TMPDIR,GIT_CONFIG_* (exit $RC):$(arrived $NAMES); HOME=$(val HOME) PATH=$(val PATH)"
if echo "$STDOUT" | grep -q '^EGON_PROBE_PRESERVED='; then say "info E3  --preserve-env passes a name that env_keep does not list (rule ALL implies SETENV)"; fi
expect E4 fail "a name neither kept nor preserved does not arrive" sh -c "echo \"\$0\" | grep -q '^EGON_PROBE_DROPPED='" "$STDOUT"

# --- V: who sees the agent's environment -------------------------------------------------------
MARK=probe$RANDOM$RANDOM
as "$CORE" 027 "$HOME_CORE" EGON_PROBE_SECRET="$MARK" -- sudo -n -u "$AGENT" --preserve-env=EGON_PROBE_SECRET /bin/sleep 60 &
sleep 2
APID=$(pgrep -u "$AGENT" -x sleep | head -1)
[ -n "$APID" ] || { say "DIFF V0  the agent's sleep did not start through the core's sudo"; APID=0; }
expect V1 fail "$OWNER does not see the agent's environment (ps eww)" as "$OWNER" 022 / -- sh -c "ps eww -p $APID | grep -q $MARK"
expect V2 fail "the core does not see it" as "$CORE" 027 "$HOME_CORE" -- sh -c "ps eww -p $APID | grep -q $MARK"
expect V3 fail "the agent does not see it either (a process under sudo)" as "$AGENT" 027 "$HOME_AGENT" -- sh -c "ps eww -p $APID | grep -q $MARK"
expect V4 fail "the core cannot signal the agent's process directly" as "$CORE" 027 "$HOME_CORE" -- kill -0 "$APID"
run as "$AGENT" 027 "$HOME_AGENT" -- /bin/bash -c "EGON_PROBE_SECRET=$MARK /bin/sleep 20 & p=\$!; /bin/sleep 1; ps eww -p \$p | grep -q $MARK"
info V5 "the agent sees the environment of a process it started itself, not through sudo: $([ "$RC" = 0 ] && echo yes || echo no)"
pkill -u "$AGENT" -x sleep; wait 2>/dev/null

# --- R: binaries both users need ---------------------------------------------------------------
if [ -n "$CLAUDE_BIN" ]; then
  expect R1 ok "the agent runs claude from $CLAUDE_BIN" as "$AGENT" 027 "$HOME_AGENT" -- "$CLAUDE_BIN" --version
  info R2 "claude --version as the agent: $STDOUT"
fi
expect R3 ok "the core runs node from PATH" as "$CORE" 027 "$HOME_CORE" -- node --version
info R4 "node $STDOUT at $(PATH=$SYS_PATH command -v node); git $(PATH=$SYS_PATH command -v git)"
run as "$AGENT" 027 "$HOME_AGENT" -- getconf DARWIN_USER_TEMP_DIR
info R5 "the agent's DARWIN_USER_TEMP_DIR: $STDOUT"

# --- H: what the agent can read in the owner's home --------------------------------------------
readable=
for p in Apps .ssh .ssh/config .gitconfig .npmrc .netrc .aws/credentials .docker/config.json .config/gh/hosts.yml \
  .claude.json .claude/settings.json .claude/projects .zsh_history .local/share/claude/versions; do
  [ -e "$OWNER_HOME/$p" ] || continue
  as "$AGENT" 027 "$HOME_AGENT" -- test -r "$OWNER_HOME/$p" && readable="$readable $p"
done
info H1 "$OWNER_HOME is $(stat -f '%Sp' "$OWNER_HOME"); the agent can read:${readable:- nothing of the list}"

# --- A: a shared .git, as ADR-010's first draft had it (umask 007, mode 2770); DIFF expected -----
A=$R/a WT=$R/a/.egon/worktrees/0001
mkdir "$A" && chown "$CORE:$GROUP" "$A" && chmod 2770 "$A"
expect A0 ok "core: repository and worktree, umask 007" as "$CORE" 007 "$A" -- sh -c \
  'git init -q -b main . && echo one > README && git add README && git commit -qm one && git update-ref refs/remotes/origin/main HEAD && mkdir -m 700 .git/egon && git worktree add -q -b fr/0001 .egon/worktrees/0001'
expect A1 fail "agent: git status in the worktree without safe.directory" as "$AGENT" 007 "$WT" -- git status --short
expect A2 ok   "agent: git status with safe.directory=$WT from GIT_CONFIG_*" as "$AGENT" 007 "$WT" $(safe "$WT") -- git status --short
expect A3 ok   "agent: git status with safe.directory in the /var form" as "$AGENT" 007 "$WT" $(safe "$BASE/a/.egon/worktrees/0001") -- git status --short
expect A4 ok   "agent: commit in the worktree" as "$AGENT" 007 "$WT" $(safe "$WT") -- sh -c 'echo two >> README && git commit -qam two'
expect A5 fail "agent cannot write .git/config" as "$AGENT" 007 "$WT" -- test -w "$A/.git/config"
as "$AGENT" 007 "$WT" -- git config --file "$A/.git/config" core.fsmonitor "touch $R/logs/a6-ran-as-\$(id -un) #" 2>/dev/null
as "$CORE" 007 "$A" -- git status --short >/dev/null 2>&1
expect A6 fail "a command the agent puts into .git/config does not run as the core (core.fsmonitor)" test -e "$R/logs/a6-ran-as-$CORE"
as "$CORE" 007 "$A" -- git config --unset core.fsmonitor 2>/dev/null
expect A7 fail "agent cannot move refs/remotes/origin/main" as "$AGENT" 007 "$WT" $(safe "$WT") -- git update-ref refs/remotes/origin/main HEAD
# The per-worktree admin directory: the agent points commondir at a repository of its own.
as "$AGENT" 007 "$R/work" -- sh -c "git init -q --bare evil && git --git-dir=evil config core.bare false && git --git-dir=evil config core.fsmonitor 'touch $R/logs/a8-ran-as-\$(id -un) #'" 2>/dev/null
as "$AGENT" 007 "$WT" -- sh -c "printf '%s\n' $R/work/evil > $A/.git/worktrees/0001/commondir.new && mv $A/.git/worktrees/0001/commondir.new $A/.git/worktrees/0001/commondir" 2>/dev/null
run as "$CORE" 007 "$WT" -- git status --short
info A8 "core: git status in the worktree after the agent changed commondir: exit $RC ${STDERR}"
expect A9 fail "a command from a repository the agent points commondir at does not run as the core" test -e "$R/logs/a8-ran-as-$CORE"

# --- C: the agent's own clone; the core fetches from it (umask 027) ----------------------------
C=$R/c AC=$R/work/0001
mkdir "$C" && chown "$CORE:$GROUP" "$C" && chmod 750 "$C"
expect C0 ok "core: repository, umask 027 (the group reads, does not write)" as "$CORE" 027 "$C" -- sh -c \
  'git init -q -b main . && echo one > README && git add README && git commit -qm one && git update-ref refs/remotes/origin/main HEAD'
run as "$AGENT" 027 "$R/work" -- git clone -q "$C" "$AC"
info C1 "agent: git clone of the core's repository without safe.directory: exit $RC ${STDERR}"
rm -rf "$AC"
# A local clone or fetch runs upload-pack in the git directory: safe.directory names <repo>/.git.
expect C2 ok "agent: git clone with safe.directory=<core's repository>/.git from GIT_CONFIG_*" as "$AGENT" 027 "$R/work" $(safe "$C/.git") -- git clone -q "$C" "$AC"
info C3 "object files hardlinked from the core's repository: $(find "$AC/.git/objects" -type f -links +1 2>/dev/null | wc -l | tr -d ' '); alternates: $([ -e "$AC/.git/objects/info/alternates" ] && echo yes || echo no)"
# --no-local goes through upload-pack like a fetch: no hardlinks, and perhaps no ownership check.
expect C3b ok "agent: git clone --no-local without safe.directory" as "$AGENT" 027 "$R/work" -- git clone -q --no-local "$C" "$R/work/0002"
info C3c "object files hardlinked with --no-local: $(find "$R/work/0002/.git/objects" -type f -links +1 2>/dev/null | wc -l | tr -d ' ')"
expect C4 ok "agent: commit in its own clone" as "$AGENT" 027 "$AC" -- sh -c 'git checkout -qb fr/0001 && echo two >> README && git commit -qam two'
as "$AGENT" 027 "$AC" -- sh -c "git config core.fsmonitor 'touch $R/logs/c-fsmonitor-ran-as-\$(id -un) #' && git config uploadpack.packObjectsHook 'touch $R/logs/c-hook-ran-as-\$(id -un); exec'"
run as "$CORE" 027 "$C" -- git fetch -q --no-tags "$AC" +refs/heads/fr/0001:refs/egon/incoming/0001
info C5 "core: fetch from the agent's clone without safe.directory: exit $RC ${STDERR}"
run as "$CORE" 027 "$C" -- git -c "safe.directory=$AC" fetch -q --no-tags "$AC" +refs/heads/fr/0001:refs/egon/incoming/0001
info C5b "core: fetch with -c safe.directory=<agent's clone> (the work tree, not .git): exit $RC ${STDERR}"
expect C6 ok   "core: fetch with -c safe.directory=<agent's clone>/.git" as "$CORE" 027 "$C" -- git -c "safe.directory=$AC/.git" fetch -q --no-tags "$AC" +refs/heads/fr/0001:refs/egon/incoming/0001
expect C7 ok   "core: the agent's commit is there as refs/egon/incoming/0001" as "$CORE" 027 "$C" -- git cat-file -e refs/egon/incoming/0001
expect C8 fail "no command from the agent's git config ran as the core" sh -c "ls $R/logs | grep -q '^c-.*-ran-as-$CORE\$'"
expect C9 fail "agent cannot write the core's repository (.git, config, refs, objects)" as "$AGENT" 027 "$R/work" -- sh -c \
  "test -w $C/.git || test -w $C/.git/config || test -w $C/.git/refs/heads || test -w $C/.git/objects"
as "$CORE" 027 "$C" -- sh -c 'echo three > OTHER && git add OTHER && git commit -qm three'
expect C10 ok  "agent: fetch the core's new base (safe.directory from the env)" as "$AGENT" 027 "$AC" $(safe "$C/.git") -- git fetch -q origin
expect C10b ok "agent: fetch the core's new base without safe.directory" as "$AGENT" 027 "$R/work/0002" -- git fetch -q origin

# --- N: npm as the agent, in its clone ---------------------------------------------------------
if [ -x /opt/homebrew/bin/npm ] || PATH=$SYS_PATH command -v npm >/dev/null; then
  expect N1 ok "agent: npm install of a public package (umask 027, npm cache in its home)" as "$AGENT" 027 "$AC" NPM_CONFIG_USERCONFIG=/dev/null -- \
    "${TO[@]}" 120 npm install --no-audit --no-fund --silent is-number@7.0.0
  info N2 "modes: $(stat -f '%Sp %Su:%Sg' "$AC/node_modules/is-number/index.js" "$HOME_AGENT/.npm" 2>&1 | tr '\n' ';')"
else
  info N1 "npm not found on $SYS_PATH; skipped"
fi
expect N3 ok "core: removes the agent's clone through sudo as the agent" as "$CORE" 027 "$HOME_CORE" -- sudo -n -u "$AGENT" /bin/rm -rf "$AC"

# --- K: what the agent left running, and the core ending all of it ------------------------------
agent_procs() { ps -axo pid=,uid=,etime=,command= | awk -v u="$AGENT_UID" '$2==u' | cut -c1-110 | tr '\n' ';'; }
# Apple's per-user agents (distnoted, cfprefsd, lsd, trustd, secd …) come and go with launchd.
own_procs() { ps -axo uid=,command= | awk -v u="$AGENT_UID" '$1==u && $2 !~ /^\/(usr|System)\//' | grep -q .; }
info K0 "processes of the agent left by the steps above: $(agent_procs)"
run as "$CORE" 027 "$HOME_CORE" -- sudo -n -u "$AGENT" /bin/kill -KILL -1
info K1 "core: sudo -n -u $AGENT /bin/kill -KILL -1: exit $RC ${STDERR}"
sleep 1
expect K2 fail "no process of the agent is left after that, but Apple's per-user agents" own_procs

# --- P: the plugin, installed by the core user (egon update runs as the core) ------------------
if [ -n "$CLAUDE_BIN" ] && [ -n "$TAG" ]; then
  PROJ=$HOME_CORE/project
  as "$CORE" 027 "$HOME_CORE" -- sh -c "mkdir -p $PROJ/.claude && cd $PROJ && git init -q && echo '{}' > .claude/settings.json"
  expect P1 ok "core: claude plugin marketplace add bmoers/egon@$TAG --scope project, without a login" as "$CORE" 027 "$PROJ" -- \
    "${TO[@]}" 180 "$CLAUDE_BIN" plugin marketplace add "bmoers/egon@$TAG" --scope project
  expect P2 ok "core: claude plugin install egon@egon --scope project" as "$CORE" 027 "$PROJ" -- \
    "${TO[@]}" 180 "$CLAUDE_BIN" plugin install egon@egon --scope project
  PJ=$(find "$HOME_CORE/.claude/plugins/cache" -path '*egon*' -name plugin.json 2>/dev/null | head -1)
  info P3 "installed: ${PJ:-nothing} $([ -n "$PJ" ] && stat -f '%Sp %Su:%Sg' "$PJ")"
  if [ -n "$PJ" ]; then
    expect P4 ok   "agent reads the core's copy of the plugin (for --plugin-dir)" as "$AGENT" 027 "$HOME_AGENT" -- test -r "$PJ"
    expect P5 fail "agent cannot change it" as "$AGENT" 027 "$HOME_AGENT" -- test -w "$PJ"
  fi
else
  info P0 "skipped: no claude or no tag"
fi

# --- L: launchd --------------------------------------------------------------------------------
cat > "$BASE/bin/probe.env" <<EOF
BASE=$R
AGENT=$AGENT
AGENT_HOME=$HOME_AGENT
CLAUDE_BIN=$CLAUDE_BIN
SYS_PATH=$SYS_PATH
EOF
cat > "$BASE/bin/daemon.sh" <<'EOF'
#!/bin/bash
# egon-host-probe: the LaunchDaemon's job, run as the core user (test/live/host-probe.sh).
. /var/egon/probe/bin/probe.env
log() { printf '%s %s\n' "$(date +%s)" "$*" >> "$BASE/logs/events.log"; }
n=$(( $(cat "$BASE/state/starts" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$BASE/state/starts"
log "start $n as $(id -un):$(id -gn) groups=$(id -Gn | tr ' ' ,) umask=$(umask) cwd=$PWD HOME=${HOME-unset} TMPDIR=${TMPDIR-unset} USER=${USER-unset} SHELL=${SHELL-unset} PATH=${PATH-unset} boot=$(sysctl -n kern.boottime | sed 's/.*sec = \([0-9]*\).*/\1/')"
case $n in
1)
  log "secrets: $(stat -f '%Su %Lp' "$BASE/secrets") token file: $(stat -f '%Su %Lp' "$BASE/secrets/claude-token" 2>&1)"
  if [ -s "$BASE/secrets/claude-token" ] && [ -x "$CLAUDE_BIN" ]; then
    CLAUDE_CODE_OAUTH_TOKEN=$(cat "$BASE/secrets/claude-token")
    export CLAUDE_CODE_OAUTH_TOKEN HOME="$AGENT_HOME" CLAUDE_CONFIG_DIR="$AGENT_HOME/.claude-egon" CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 DISABLE_AUTOUPDATER=1 PATH="$SYS_PATH"
    t0=$(date +%s)
    /usr/bin/perl -e 'alarm shift; exec @ARGV' 180 /usr/bin/sudo -n -u "$AGENT" \
      --preserve-env=CLAUDE_CODE_OAUTH_TOKEN,HOME,CLAUDE_CONFIG_DIR,CLAUDE_CODE_DISABLE_AUTO_MEMORY,DISABLE_AUTOUPDATER,PATH \
      /bin/sh -c 'cd "$HOME" && exec "$0" "$@"' "$CLAUDE_BIN" -p 'Reply with the single word ok' --model haiku --output-format json --strict-mcp-config \
      > "$BASE/state/claude.json" 2> "$BASE/state/claude.err"
    rc=$?
    err=$(head -c 600 "$BASE/state/claude.err" | tr '\n' ' ')
    err=${err//"$CLAUDE_CODE_OAUTH_TOKEN"/<token>}
    unset CLAUDE_CODE_OAUTH_TOKEN
    log "claude: exit $rc after $(( $(date +%s) - t0 )) s, $(grep -o '"is_error":[a-z]*' "$BASE/state/claude.json") $(grep -o '"result":"[^"]\{0,40\}' "$BASE/state/claude.json") ${err:+stderr: $err}"
  else
    log "claude: skipped (no token file or no claude)"
  fi
  exit 0 ;;
2) log "exit 3 at once"; exit 3 ;;
3)
  set -m
  /usr/bin/sudo -n -u "$AGENT" /bin/sleep 600 &
  sp=$!
  sleep 1
  ap=$(pgrep -u "$AGENT" -x sleep | head -1)
  log "sleeper: sudo pid $sp in process group $(ps -o pgid= -p "$sp" | tr -d ' '), the agent's sleep pid ${ap:-none}"
  trap 'log "TERM: to the process group of sudo"; kill -TERM -- "-$sp"; wait "$sp"; log "sudo ended with $?; the agent still has: $(pgrep -u "$AGENT" | tr "\n" " ")"; exit 0' TERM
  wait "$sp"
  log "sleeper ended on its own"; exit 0 ;;
*) log "staying up"; exec /bin/sleep 86400 ;;
esac
EOF
chown root:wheel "$BASE/bin/probe.env" "$BASE/bin/daemon.sh"; chmod 644 "$BASE/bin/probe.env"; chmod 755 "$BASE/bin/daemon.sh"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- $PROBE: removed when the probe ends (test/live/host-probe.sh) -->
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$BASE/bin/daemon.sh</string></array>
  <key>UserName</key><string>$CORE</string>
  <key>GroupName</key><string>$GROUP</string>
  <key>WorkingDirectory</key><string>$HOME_CORE</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>Umask</key><string>027</string>
  <key>StandardOutPath</key><string>$BASE/logs/daemon.out</string>
  <key>StandardErrorPath</key><string>$BASE/logs/daemon.out</string>
</dict>
</plist>
EOF
chown root:wheel "$PLIST"; chmod 644 "$PLIST"
expect L0 ok "the plist passes plutil -lint" plutil -lint "$PLIST"
expect L1 ok "launchctl bootstrap system" launchctl bootstrap system "$PLIST"
say "     waiting for the daemon's third start (claude, then two restarts at ThrottleInterval 10 s) ..."
t0=$(date +%s)
while [ $(( $(date +%s) - t0 )) -lt 300 ]; do grep -q sleeper "$BASE/logs/events.log" 2>/dev/null && break; sleep 2; done
sleep 2
info L2 "$(launchctl print "system/$LABEL" 2>&1 | grep -E '^[[:space:]]*(state|runs|last exit code|pid) =' | tr -s ' \n' ' ')"
grep -q '"is_error":false' "$BASE/state/claude.json" 2>/dev/null; RC=$?
if [ "$CLAUDE" = 1 ]; then
  if [ "$RC" = 0 ]; then say "ok   L3  claude -p as the agent, started by the core under launchd, answered"; else say "DIFF L3  claude -p as the agent under launchd did not answer (see the daemon log)"; fi
fi
tb=$(date +%s)
expect L4 ok "launchctl bootout" launchctl bootout "system/$LABEL"
info L5 "bootout took $(( $(date +%s) - tb )) s"
sleep 2
expect L6 fail "no process of the agent is left, but Apple's per-user agents" own_procs
info L6b "left: $(agent_procs)"
expect L7 fail "no process of the core is left" pgrep -u "$CORE"
info L8 "seconds between the starts: $(awk '$2=="start"{if(p)printf "%d ", $1-p; p=$1}' "$BASE/logs/events.log")"
say "     daemon log:"
sed 's/^/       /' "$BASE/logs/events.log" | tee -a "$OUT"
if [ -s "$BASE/logs/daemon.out" ]; then say "     daemon stdout/stderr:"; head -20 "$BASE/logs/daemon.out" | sed 's/^/       /' | tee -a "$OUT"; fi
if [ "$KEEP" = 1 ]; then
  launchctl bootstrap system "$PLIST" && info L9 "loaded again for a reboot test: after the reboot, $BASE/logs/events.log shows a start with a new boot time"
fi

if [ "$LOOK" = 1 ] && [ -t 0 ]; then
  printf 'Look now at System Settings > Users & Groups. Are %s and %s hidden? (y/n) ' "$CORE" "$AGENT"
  read -r answer
  info U10 "hidden in System Settings, by $OWNER's look: $answer"
fi

# --- X: removal --------------------------------------------------------------------------------
if [ "$KEEP" != 1 ]; then
  pkill -KILL -u "$AGENT" 2>/dev/null; pkill -KILL -u "$CORE" 2>/dev/null
  tx=$(date +%s)
  expect X1 ok "sysadminctl -deleteUser $AGENT, stdin closed (no prompt)" "${TO[@]}" 60 sysadminctl -deleteUser "$AGENT" < /dev/null
  info X2 "sysadminctl took $(( $(date +%s) - tx )) s and said: $STDERR"
  expect X3 ok "dscl . -delete /Users/$CORE" dscl . -delete "/Users/$CORE"
  expect X4 ok "dseditgroup -o delete $GROUP" dseditgroup -o delete "$GROUP"
  dscacheutil -flushcache
  expect X5 fail "both users are gone (id)" sh -c "id $AGENT || id $CORE"
fi

say "# $(grep -c '^DIFF' "$OUT") differences from ADR-010; results in $OUT"

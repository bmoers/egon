#!/bin/bash
# Live probe of ADR-010 §2.12 (Docker for the agent) on this Mac. Not part of `npm test`, never
# run in CI. It creates a hidden user that owns one Lima VM, two project groups with an agent
# user each, a LaunchDaemon that keeps the VM running without anyone's login, and /var/egon/dprobe;
# all named egon-dprobe / _egon_dprobe* and marked, and it removes them again at the end. It never
# touches Colima, Docker Desktop, or a Lima instance of anyone else (its own LIMA_HOME).
#
#   sudo test/live/docker-probe.sh [--keep]
#   sudo test/live/docker-probe.sh --remove
#
# --keep leaves everything in place, the daemon loaded, for a reboot test; --remove takes it away.
# Results: a new file /tmp/egon-docker-probe.XXXXXX of yours, named at the start. `ok` as ADR-010
# §2.12 expects, `DIFF` differs, `info` a fact. The results go into ADR-010 and CLAUDE.md by hand.
#
# Sections: U users and groups, V the VM, P the projects' daemons in it, L launchd, A access to
# the sockets, C containers, K a restart of the daemon, X removal.

set -o pipefail
PROBE=egon-dprobe
OWNER_USER=_egon_dprobe
G1=_egon_dprobe1 A1=_egon_dprobe1_agent
G2=_egon_dprobe2 A2=_egon_dprobe2_agent
BASE=/var/egon/dprobe
HOMEDIR=$BASE/home
LIMA=$HOMEDIR/lima
VM=egon-dprobe
LABEL=works.egon.dprobe
PLIST=/Library/LaunchDaemons/$LABEL.plist
SYS_PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
LIMACTL=/opt/homebrew/bin/limactl
DOCKER=/opt/homebrew/bin/docker

KEEP=0 REMOVE=0
case "${1:-}" in --keep) KEEP=1 ;; --remove) REMOVE=1 ;; '') ;; *) echo "unknown option: $1" >&2; exit 2 ;; esac

die() { echo "docker-probe: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run it with sudo"
[ -n "$SUDO_USER" ] && [ "$SUDO_USER" != root ] || die "run it with sudo from your own account"
PERSON=$SUDO_USER
[ -x "$LIMACTL" ] && [ -x "$DOCKER" ] || die "needs limactl and docker in /opt/homebrew/bin"

USERS=("$OWNER_USER" "$A1" "$A2")
GROUPS_=("$OWNER_USER" "$G1" "$G2")
exists_user()  { dscl . -read "/Users/$1" RecordName >/dev/null 2>&1; }
marked_user()  { dscl . -read "/Users/$1" Comment 2>/dev/null | grep -q "egon:dprobe:"; }
exists_group() { dscl . -read "/Groups/$1" RecordName >/dev/null 2>&1; }
marked_group() { dscl . -read "/Groups/$1" Comment 2>/dev/null | grep -q "egon:dprobe:"; }

refuse_foreign() {
  local x
  for x in "${USERS[@]}"; do if exists_user "$x" && ! marked_user "$x"; then die "user $x exists without the probe's marker"; fi; done
  for x in "${GROUPS_[@]}"; do if exists_group "$x" && ! marked_group "$x"; then die "group $x exists without the probe's marker"; fi; done
  if [ -e "$BASE" ] && [ ! -f "$BASE/.$PROBE" ]; then die "$BASE exists without the probe's marker"; fi
  if [ -e "$PLIST" ] && ! grep -q "$PROBE" "$PLIST"; then die "$PLIST exists without the probe's marker"; fi
  return 0
}

# In the owner's home: sudo keeps the caller's working folder, which the owner may not enter
# (limactl copy failed in rsync's getcwd).
as_owner() { (cd "$HOMEDIR" && sudo -n -u "$OWNER_USER" /usr/bin/env -i HOME="$HOMEDIR" USER="$OWNER_USER" PATH="$SYS_PATH" LIMA_HOME="$LIMA" "$@"); }

cleanup() {
  local x
  launchctl bootout "system/$LABEL" 2>/dev/null
  if [ -f "$PLIST" ] && grep -q "$PROBE" "$PLIST"; then rm -f "$PLIST"; fi
  if marked_user "$OWNER_USER" && [ -d "$LIMA" ]; then
    as_owner "$LIMACTL" stop -f "$VM" >/dev/null 2>&1
    as_owner "$LIMACTL" delete -f "$VM" >/dev/null 2>&1
  fi
  for x in "${USERS[@]}"; do if marked_user "$x"; then pkill -KILL -u "$x" 2>/dev/null; dscl . -delete "/Users/$x"; fi; done
  for x in "${GROUPS_[@]}"; do if marked_group "$x"; then dscl . -delete "/Groups/$x"; fi; done
  if [ -f "$BASE/.$PROBE" ]; then rm -rf "$BASE"; fi
  rmdir /var/egon 2>/dev/null
  dscacheutil -flushcache
  return 0
}

if [ "$REMOVE" = 1 ]; then refuse_foreign; cleanup; echo "docker-probe: removed what carried the marker"; exit 0; fi
refuse_foreign
cleanup

OUT=$(sudo -u "$PERSON" mktemp /tmp/egon-docker-probe.XXXXXX) || die "cannot create the results file"
echo "docker-probe: results go to $OUT"
say()  { printf '%s\n' "$*" | tee -a "$OUT"; }
info() { local id=$1; shift; say "info $id  $*"; }
run() {
  local f; f=$(mktemp)
  STDOUT=$("$@" 2>"$f"); RC=$?
  STDERR=$(head -c 600 "$f" | tr '\n' ' '); rm -f "$f"
}
expect() {
  local id=$1 want=$2 what=$3 got=ok; shift 3
  run "$@"
  [ "$RC" = 0 ] || got=fail
  if [ "$got" = "$want" ]; then
    if [ "$want" = fail ]; then say "ok   $id  $what (exit $RC${STDERR:+: $STDERR})"; else say "ok   $id  $what${STDOUT:+: $(printf '%s' "$STDOUT" | tr '\n' ' ' | head -c 200)}"; fi
  else
    say "DIFF $id  $what: expected $want, got exit $RC${STDERR:+: $STDERR}"
  fi
}
# docker_as <user> <socket> <docker args...>: the docker CLI as that user, with an empty config.
docker_as() {
  local user=$1 sock=$2; shift 2
  (cd / && sudo -n -u "$user" /usr/bin/env -i HOME=/var/empty PATH="$SYS_PATH" DOCKER_CONFIG="$BASE/dockercfg-$user" DOCKER_HOST="unix://$sock" "$DOCKER" "$@")
}

trap 'exit 130' INT TERM
trap 'if [ "$KEEP" = 1 ]; then say "kept: remove it all with sudo $0 --remove"; else cleanup; say "removed: users, groups, VM, daemon, $BASE"; fi' EXIT

# limactl refuses to run as root, even for --version.
say "# egon docker probe $(date '+%Y-%m-%d %H:%M'), macOS $(sw_vers -productVersion), $(sudo -u "$PERSON" "$LIMACTL" --version), $("$DOCKER" --version)"
info U0 "Colima before: $(sudo -u "$PERSON" /opt/homebrew/bin/colima list 2>/dev/null | tail -n +2 | tr -s ' ' | tr '\n' ';')"

# --- U: users and groups -----------------------------------------------------------------------
used=$( { dscl . -list /Users UniqueID; dscl . -list /Groups PrimaryGroupID; } | awk '{print $2}' | sort -n | uniq)
free=()
for n in $(seq 452 499); do
  echo "$used" | grep -qx "$n" || free+=("$n")
  [ ${#free[@]} = 5 ] && break
done
[ ${#free[@]} = 5 ] || die "no five free IDs in 452-499"
GID0=${free[0]} UID0=${free[0]} GID1=${free[1]} UIDA1=${free[2]} GID2=${free[3]} UIDA2=${free[4]}
mk_group() { dscl . -create "/Groups/$1" && dscl . -create "/Groups/$1" Comment "egon:dprobe:group" && dscl . -create "/Groups/$1" PrimaryGroupID "$2" && dscl . -create "/Groups/$1" Password '*'; }
mk_user() { # name uid gid home
  dscl . -create "/Users/$1" && dscl . -create "/Users/$1" Comment "egon:dprobe:user" && dscl . -create "/Users/$1" UniqueID "$2" &&
    dscl . -create "/Users/$1" PrimaryGroupID "$3" && dscl . -create "/Users/$1" UserShell /usr/bin/false &&
    dscl . -create "/Users/$1" NFSHomeDirectory "$4" && dscl . -create "/Users/$1" Password '*' && dscl . -create "/Users/$1" IsHidden 1
}
mk_group "$OWNER_USER" "$GID0" && mk_group "$G1" "$GID1" && mk_group "$G2" "$GID2" &&
  mk_user "$OWNER_USER" "$UID0" "$GID0" "$HOMEDIR" && mk_user "$A1" "$UIDA1" "$GID1" /var/empty && mk_user "$A2" "$UIDA2" "$GID2" /var/empty || die "cannot create the users"
dscacheutil -flushcache
info U1 "IDs: owner $UID0, $G1 $GID1 with $A1 $UIDA1, $G2 $GID2 with $A2 $UIDA2"

install -d -o root -g wheel -m 0755 "$BASE" && touch "$BASE/.$PROBE"
install -d -o "$OWNER_USER" -g "$OWNER_USER" -m 0700 "$HOMEDIR"
install -d -o root -g wheel -m 0755 "$BASE/sock"
# A folder per project: the owner's, the project group's to enter. macOS gives a new file the
# group of its folder. Lima makes its socket 0600 whatever the Umask (first run): an inheritable
# ACL on the folder gives the project's group read and write on every file made in it, the
# socket Lima makes again after each restart too.
install -d -o "$OWNER_USER" -g "$G1" -m 0750 "$BASE/sock/p1"
install -d -o "$OWNER_USER" -g "$G2" -m 0750 "$BASE/sock/p2"
chmod +a "group:$G1 allow read,write,append,file_inherit,only_inherit" "$BASE/sock/p1" || die "no ACL on $BASE/sock/p1"
chmod +a "group:$G2 allow read,write,append,file_inherit,only_inherit" "$BASE/sock/p2" || die "no ACL on $BASE/sock/p2"
for a in "$A1" "$A2" "$PERSON"; do install -d -o "$a" -m 0700 "$BASE/dockercfg-$a"; done

# --- V: the VM ---------------------------------------------------------------------------------
say "# creating the VM (downloads an image the first time; a few minutes)"
expect V1 ok "limactl create, rootless template, no mounts, 2 CPUs, 4 GiB" as_owner "$LIMACTL" create --tty=false --name="$VM" --mount-none --cpus=2 --memory=4 --disk=20 template://docker
expect V2 ok "limactl start as the owner" as_owner "$LIMACTL" start --tty=false "$VM"
run as_owner "$LIMACTL" shell "$VM" -- id -un; VMUSER=$STDOUT
info V3 "the owner inside the VM: $VMUSER; mounts: $(as_owner "$LIMACTL" shell "$VM" -- sh -c 'mount | grep -cE "virtiofs|sshfs|9p"' 2>&1)"

# --- P: a rootless daemon per project, its own socket with an ACL for Lima's forwarding user ---
cat > "$BASE/vm-setup.sh" <<'EOS'
#!/bin/sh
set -eu
fwd="$SUDO_USER"
command -v setfacl >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq acl >/dev/null 2>&1
for u in p1 p2; do
  id "$u" >/dev/null 2>&1 || useradd -m -s /bin/bash "$u"
  loginctl enable-linger "$u"
  uid=$(id -u "$u")
  for _ in $(seq 1 30); do [ -S "/run/user/$uid/bus" ] && break; sleep 1; done
  d="/home/$u/.config/systemd/user/docker.service.d"
  # As the user: folders root made above it would keep the setup tool from writing there.
  sudo -u "$u" mkdir -p "$d"
  cat > "$d/egon-acl.conf" <<UNIT
[Service]
ExecStartPost=/usr/bin/setfacl -m u:$fwd:x %t
ExecStartPost=/bin/sh -c 'for _ in \$(seq 1 60); do [ -S %t/docker.sock ] && break; sleep 0.5; done; /usr/bin/setfacl -m u:$fwd:rw %t/docker.sock'
UNIT
  chown "$u:$u" "$d/egon-acl.conf"
  cd "/home/$u"
  sudo -u "$u" env HOME="/home/$u" PATH=/usr/local/bin:/usr/bin:/bin XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" \
    dockerd-rootless-setuptool.sh install >"/home/$u/setuptool.log" 2>&1 || { tail -5 "/home/$u/setuptool.log"; exit 1; }
  echo "$u $uid"
done
EOS
chmod 0644 "$BASE/vm-setup.sh"
expect P1 ok "copy the setup into the VM" as_owner "$LIMACTL" copy "$BASE/vm-setup.sh" "$VM:/tmp/vm-setup.sh"
expect P2 ok "two users with a rootless dockerd each" as_owner "$LIMACTL" shell "$VM" -- sudo sh /tmp/vm-setup.sh
UID_P1=$(printf '%s\n' "$STDOUT" | awk '$1=="p1"{print $2}')
UID_P2=$(printf '%s\n' "$STDOUT" | awk '$1=="p2"{print $2}')
[ -n "$UID_P1" ] && [ -n "$UID_P2" ] || die "no uids of p1 and p2 from the VM: $STDOUT $STDERR"

# Lima forwards each daemon's own socket into the project's folder on the Mac.
expect P3 ok "stop the VM to add the forwards" as_owner "$LIMACTL" stop "$VM"
/usr/bin/python3 - "$LIMA/$VM/lima.yaml" "$UID_P1" "$UID_P2" "$BASE/sock" <<'EOP'
import sys
p, u1, u2, sock = sys.argv[1:]
s = open(p).read()
old = 'portForwards:\n'
assert s.count(old) == 1
s = s.replace(old, old + f'- guestSocket: "/run/user/{u1}/docker.sock"\n  hostSocket: "{sock}/p1/docker.sock"\n- guestSocket: "/run/user/{u2}/docker.sock"\n  hostSocket: "{sock}/p2/docker.sock"\n')
open(p, 'w').write(s)
EOP

# --- L: launchd keeps the VM running, without anyone's login ----------------------------------
cat > "$PLIST" <<EOPL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- $PROBE: removed by the probe -->
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$LIMACTL</string><string>start</string><string>--foreground</string><string>$VM</string></array>
  <key>UserName</key><string>$OWNER_USER</string>
  <key>GroupName</key><string>$OWNER_USER</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$SYS_PATH</string><key>HOME</key><string>$HOMEDIR</string><key>LIMA_HOME</key><string>$LIMA</string></dict>
  <key>Umask</key><string>007</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$HOMEDIR/vm.log</string>
  <key>StandardErrorPath</key><string>$HOMEDIR/vm.log</string>
</dict>
</plist>
EOPL
chmod 0644 "$PLIST"
expect L1 ok "plutil -lint" plutil -lint "$PLIST"
expect L2 ok "launchctl bootstrap" launchctl bootstrap system "$PLIST"
wait_sockets() {
  for _ in $(seq 1 120); do [ -S "$BASE/sock/p1/docker.sock" ] && [ -S "$BASE/sock/p2/docker.sock" ] && return 0; sleep 2; done
  return 1
}
expect L3 ok "both sockets on the Mac within 4 minutes" wait_sockets
info L4 "sockets: $(ls -le "$BASE/sock/p1/docker.sock" "$BASE/sock/p2/docker.sock" 2>&1 | tr -s ' ' | tr '\n' ';')"
info L5 "the VM's processes: $(pgrep -lu "$OWNER_USER" 2>&1 | tr '\n' ';')"

# --- A: who reaches which socket ---------------------------------------------------------------
S1=$BASE/sock/p1/docker.sock S2=$BASE/sock/p2/docker.sock
expect A1 ok "$A1 reaches project 1's daemon" docker_as "$A1" "$S1" info --format '{{.ServerVersion}} {{.SecurityOptions}}'
expect A2 fail "$A1 does not reach project 2's" docker_as "$A1" "$S2" info --format '{{.ServerVersion}}'
expect A3 ok "$A2 reaches project 2's daemon" docker_as "$A2" "$S2" info --format '{{.ServerVersion}}'
expect A4 fail "$A2 does not reach project 1's" docker_as "$A2" "$S1" info --format '{{.ServerVersion}}'
expect A5 fail "the person ($PERSON) does not reach either" docker_as "$PERSON" "$S1" info --format '{{.ServerVersion}}'
expect A6 fail "$A1 cannot read the owner's home (the VM's files)" sudo -n -u "$A1" /bin/ls "$LIMA"

# --- C: containers ------------------------------------------------------------------------------
c_none() { docker_as "$A1" "$S1" run --rm alpine:3 sh -c 'test ! -e /Users && test ! -e /var/egon && ! grep -qE "virtiofs|sshfs|9p" /proc/mounts && echo none'; }
c_db_up() {
  docker_as "$A1" "$S1" run -d --name egon-dprobe-db -e POSTGRES_PASSWORD=probe-only -v egon-dprobe-data:/var/lib/postgresql/data postgres:16-alpine >/dev/null || return 1
  for _ in $(seq 1 60); do docker_as "$A1" "$S1" exec egon-dprobe-db pg_isready -U postgres >/dev/null 2>&1 && return 0; sleep 2; done
  return 1
}
c_db_kept() {
  docker_as "$A1" "$S1" exec egon-dprobe-db psql -U postgres -c 'create table kept(x int)' >/dev/null || return 1
  docker_as "$A1" "$S1" rm -f egon-dprobe-db >/dev/null || return 1
  c_db_up || return 1
  docker_as "$A1" "$S1" exec egon-dprobe-db psql -U postgres -tAc 'select count(*) from kept'
}
c_names() { docker_as "$A1" "$S1" run -d --name egon-x-0001 alpine:3 sleep 60 >/dev/null && docker_as "$A2" "$S2" run -d --name egon-x-0001 alpine:3 sleep 60 >/dev/null; }
c_apart() {
  # Only meaningful where project 2 reaches its own daemon (first run: a false ok without it).
  docker_as "$A2" "$S2" info >/dev/null || return 1
  ! docker_as "$A2" "$S2" image inspect postgres:16-alpine >/dev/null 2>&1 && ! docker_as "$A2" "$S2" volume inspect egon-dprobe-data >/dev/null 2>&1
}
PORT=18170
c_port() {
  docker_as "$A1" "$S1" run -d --name egon-dprobe-web -p "$PORT:80" nginx:alpine >/dev/null || return 1
  for _ in $(seq 1 30); do curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/" && return 0; sleep 1; done
  return 1
}
c_prune() { DOCKER_CONFIG="$BASE/dockercfg-$PERSON" DOCKER_HOST="unix://$S1" "$DOCKER" system prune -f; }
expect C1 ok "output comes back (docker run --rm alpine echo)" docker_as "$A1" "$S1" run --rm alpine:3 echo hello-from-p1
expect C2 ok "a container finds no file of the Mac" c_none
expect C3 ok "a database with a named volume answers" c_db_up
expect C4 ok "its data outlives the container" c_db_kept
docker_as "$A1" "$S1" rm -f egon-dprobe-db >/dev/null 2>&1
expect C5 ok "the same name in both projects collides nowhere" c_names
expect C6 ok "project 2 sees none of project 1's images or volumes" c_apart
expect C7 ok "a published port answers on 127.0.0.1 of the Mac" c_port
LAN=$(ipconfig getifaddr en0 || ipconfig getifaddr en1)
expect C8 fail "and not on the Mac's LAN address ($LAN)" curl -s -o /dev/null --max-time 3 "http://$LAN:$PORT/"
expect C9 ok "root prunes in a project's daemon (the nightly job)" c_prune
docker_as "$A1" "$S1" rm -f egon-dprobe-web egon-x-0001 >/dev/null 2>&1; docker_as "$A2" "$S2" rm -f egon-x-0001 >/dev/null 2>&1

# --- K: the daemon restarted, as after a reboot --------------------------------------------------
k_back() {
  for _ in $(seq 1 120); do docker_as "$A1" "$S1" run --rm alpine:3 echo back 2>/dev/null && return 0; sleep 2; done
  return 1
}
expect K1 ok "launchctl kickstart -k" launchctl kickstart -k "system/$LABEL"
expect K2 ok "$A1 reaches its daemon again within 4 minutes" k_back
info K3 "sockets after: $(ls -le "$S1" "$S2" 2>&1 | tr -s ' ' | tr '\n' ';')"
info K4 "memory of the VM: $(as_owner "$LIMACTL" shell "$VM" -- free -m 2>/dev/null | awk 'NR==2{print $3 " MiB used of " $2}')"
info K5 "Colima after: $(sudo -u "$PERSON" /opt/homebrew/bin/colima list 2>/dev/null | tail -n +2 | tr -s ' ' | tr '\n' ';')"
say "# done"

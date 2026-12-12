#!/bin/bash
# The proof of concept for the way to each project's Docker daemon in egon's VM (ADR-010 §2.12),
# after a security review of 2026-12-11 found the first way open: Lima's user connected to
# /run/user/<uid>/docker.sock, a path the project controls, so a project could point it at
# another's socket with a link. Here the path Lima forwards is a root's socket unit in /run/egon/,
# and each connection goes on through socat as the project's own user: a link then reaches only
# what that user may reach anyway.
#
# Run it as the person's user on the Mac (no sudo there): test/live/docker-proxy-probe.sh
# [--keep | --remove]. It makes its own Lima VM, egon-proxypoc, in ~/.lima (Colima keeps its own
# in ~/.colima and stays untouched), and ~/.egon-proxypoc for the sockets; it removes both at the
# end unless --keep. Each line: ID, ok/FAIL/info, what was checked.
# shellcheck disable=SC2015,SC2016,SC2012 # result returns 0; $i is the container's; ls only shows
set -u
export LC_ALL=C

VM=egon-proxypoc
DIR=$HOME/.egon-proxypoc
LIMACTL=/opt/homebrew/bin/limactl
DOCKER=/opt/homebrew/bin/docker
KEEP=0
FAILS=0

say() { printf '%s\n' "$*"; }
die() { say "FATAL $*"; exit 1; }
result() { # id ok|FAIL|info text
  say "$1 $2 $3"
  [ "$2" = FAIL ] && FAILS=$((FAILS + 1))
  return 0
}
# with_timeout <seconds> <command...>: macOS has no timeout(1).
with_timeout() { local s=$1; shift; perl -e 'alarm shift; exec @ARGV' "$s" "$@"; }
vm() { "$LIMACTL" shell --workdir / "$VM" -- "$@"; }
# D <project> <docker args...>: the docker CLI on the Mac through the project's forwarded socket.
D() { local p=$1; shift; DOCKER_HOST="unix://$DIR/$p.sock" DOCKER_CONFIG="$DIR/cfg" with_timeout 300 "$DOCKER" "$@"; }

remove() {
  "$LIMACTL" delete --force "$VM" >/dev/null 2>&1
  rm -rf "$DIR"
}

case ${1:-} in
  --keep) KEEP=1 ;;
  --remove) remove; say "removed $VM and $DIR"; exit 0 ;;
  '') ;;
  *) die "usage: $0 [--keep | --remove]" ;;
esac
[ "$(id -u)" != 0 ] || die "run it as your own user: limactl refuses root"
[ -x "$LIMACTL" ] && [ -x "$DOCKER" ] || die "needs limactl and docker in /opt/homebrew/bin"
"$LIMACTL" list -q 2>/dev/null | grep -qx "$VM" && die "$VM exists: $0 --remove first"
trap 'if [ "$KEEP" = 1 ]; then say "kept: $0 --remove removes it"; else remove; say "removed $VM and $DIR"; fi' EXIT

say "# egon docker proxy probe $(date '+%Y-%m-%d %H:%M'), macOS $(sw_vers -productVersion), $("$LIMACTL" --version), $("$DOCKER" --version)"
mkdir -p "$DIR/cfg" "$DIR/ctx-a" "$DIR/ctx-b" "$DIR/compose"
chmod 700 "$DIR"
printf '{"cliPluginsExtraDirs":["/opt/homebrew/lib/docker/cli-plugins"]}\n' > "$DIR/cfg/config.json"

# --- V: the VM, without Lima's own rootless daemon -------------------------------------------
# Lima's docker template sets up a daemon for its own user at every boot (provision mode user)
# and waits for rootlesskit (probes). Both go: Lima's user is sudo's in the VM, and a daemon of
# its own would be one more socket a link could aim at.
FORWARDS="[{\"guestSocket\":\"/run/egon/a/docker.sock\",\"hostSocket\":\"$DIR/a.sock\"},{\"guestSocket\":\"/run/egon/b/docker.sock\",\"hostSocket\":\"$DIR/b.sock\"}]"
say "# creating the VM (downloads an image and docker the first time; a few minutes)"
if "$LIMACTL" create --tty=false --name="$VM" --mount-none --cpus=2 --memory=3 --disk=15 \
  --set '.provision |= map(select(.mode != "user"))' --set '.probes = []' --set ".portForwards = $FORWARDS" \
  template://docker >"$DIR/create.log" 2>&1; then result V1 ok "limactl create: no mounts, no provision of Lima's own daemon, two forwards to /run/egon/"; else tail -5 "$DIR/create.log"; die "limactl create"; fi
with_timeout 900 "$LIMACTL" start --tty=false "$VM" >"$DIR/start.log" 2>&1 || { tail -5 "$DIR/start.log"; die "limactl start"; }
result V2 ok "limactl start"
for _ in $(seq 1 60); do vm sh -c 'command -v docker >/dev/null' && break; sleep 5; done
vm sh -c 'command -v docker >/dev/null' || die "docker did not come into the VM within 5 minutes"
LIMAUSER=$(vm id -un)
result V3 info "Lima's user: $LIMAUSER; its dockerd: $(vm sh -c "pgrep -u $LIMAUSER -c dockerd || true")"

# --- P: per project a user with a rootless daemon, a root's socket unit, socat as the user ----
# The script goes in on stdin (sh -s): checks too that limactl shell passes stdin on.
cat > "$DIR/setup.sh" <<'EOS'
set -eu
fwd=$SUDO_USER
export DEBIAN_FRONTEND=noninteractive
command -v socat >/dev/null || apt-get install -y -qq socat >/dev/null 2>&1 </dev/null
for u in a b; do
  case $u in a) uid=10501 ;; b) uid=10502 ;; esac
  id "$u" >/dev/null 2>&1 || useradd -m -u "$uid" -s /bin/bash "$u"
  loginctl enable-linger "$u"
  for _ in $(seq 1 30); do [ -S "/run/user/$uid/bus" ] && break; sleep 1; done
  (cd "/home/$u" && sudo -u "$u" env HOME="/home/$u" PATH=/usr/local/bin:/usr/bin:/bin XDG_RUNTIME_DIR="/run/user/$uid" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" dockerd-rootless-setuptool.sh install >"/tmp/setup-$u.log" 2>&1 </dev/null)
  # The socket Lima forwards: root's, in a folder of root's, only Lima's user may open it.
  cat > "/etc/systemd/system/egon-docker-$u.socket" <<UNIT
[Unit]
Description=egon: the way to the Docker daemon of $u

[Socket]
ListenStream=/run/egon/$u/docker.sock
SocketUser=$fwd
SocketGroup=$fwd
SocketMode=0600
DirectoryMode=0755
Accept=yes
MaxConnections=256

[Install]
WantedBy=sockets.target
UNIT
  # Each connection as the project's user: socat connects with its rights, never Lima's.
  # -t: after one side ends, the other may still send for an hour (docker run -i with stdin at
  # its end, output still to come).
  cat > "/etc/systemd/system/egon-docker-$u@.service" <<UNIT
[Unit]
Description=egon: a connection to the Docker daemon of $u

[Service]
User=$u
ExecStart=/usr/bin/socat -t 3600 STDIO UNIX-CONNECT:/run/user/$uid/docker.sock
StandardInput=socket
StandardOutput=socket
StandardError=journal
UNIT
done
systemctl daemon-reload
systemctl enable --now egon-docker-a.socket egon-docker-b.socket
# Lima's own rootless daemon, should anything have set it up: off.
sudo -u "$fwd" XDG_RUNTIME_DIR="/run/user/$(id -u "$fwd")" systemctl --user disable --now docker.service docker.socket >/dev/null 2>&1 || true
ls -ld /run/egon /run/egon/a /run/egon/a/docker.sock
echo setup-ok
EOS
if out=$(vm sudo bash -s < "$DIR/setup.sh" 2>&1) && printf '%s' "$out" | grep -q setup-ok; then
  result P1 ok "users a and b with a rootless daemon each, root's socket units, socat as the user (script on stdin)"
  result P2 info "$(printf '%s' "$out" | grep -E '^[ds]r' | tr -s ' ' | tr '\n' ';')"
else
  printf '%s\n' "$out" | tail -8
  die "setup in the VM"
fi
for _ in $(seq 1 60); do [ -S "$DIR/a.sock" ] && [ -S "$DIR/b.sock" ] && break; sleep 2; done
[ -S "$DIR/a.sock" ] && [ -S "$DIR/b.sock" ] || die "no forwarded sockets on the Mac within 2 minutes"
result P3 info "the sockets on the Mac: $(ls -l "$DIR/a.sock" "$DIR/b.sock" | tr -s ' ' | tr '\n' ';')"

# --- T: what egon's commands do, through the proxy ---------------------------------------------
v=$(D a info --format '{{.ServerVersion}} {{.SecurityOptions}}' 2>&1) && result T1 ok "docker info through a: $v" || result T1 FAIL "docker info through a: $v"
o=$(D a run --rm alpine echo hello-a 2>&1); [ "$(printf '%s' "$o" | tail -1)" = hello-a ] && result T2 ok "docker run: the output came back" || result T2 FAIL "docker run, output lost: $o"
o=$(printf 'from-stdin\n' | D a run -i --rm alpine sh -c 'cat; sleep 3; echo after-eof' 2>&1)
printf '%s' "$o" | grep -q from-stdin && printf '%s' "$o" | grep -q after-eof && result T3 ok "docker run -i: stdin in, and output after stdin's end" || result T3 FAIL "docker run -i: $o"
o=$(D a run --rm alpine sh -c 'for i in 1 2 3 4 5; do echo line$i; sleep 1; done' 2>&1)
[ "$(printf '%s\n' "$o" | grep -c '^line')" = 5 ] && result T4 ok "a streamed output of 5 s, every line" || result T4 FAIL "streamed output: $o"
D a run -d --name t5 alpine sleep 300 >/dev/null 2>&1
o=$(D a exec t5 echo exec-ok 2>&1); [ "$o" = exec-ok ] && result T5 ok "docker exec" || result T5 FAIL "docker exec: $o"
D a rm -f t5 >/dev/null 2>&1
printf 'FROM alpine\nCOPY blob /blob\nRUN wc -c /blob\n' > "$DIR/ctx-a/Dockerfile"
head -c 20000000 /dev/urandom > "$DIR/ctx-a/blob"
o=$(D a build -q -t probe-a "$DIR/ctx-a" 2>&1) && result T6 ok "docker build with a 20 MB context" || result T6 FAIL "docker build: $(printf '%s' "$o" | tail -3)"
printf 'FROM alpine\nRUN echo b > /b\n' > "$DIR/ctx-b/Dockerfile"
D b build -q -t probe-b "$DIR/ctx-b" >/dev/null 2>&1 && result T7 ok "docker build in b" || result T7 FAIL "docker build in b"
cat > "$DIR/compose/compose.yaml" <<'YAML'
services:
  web:
    image: busybox
    command: ["sh", "-c", "mkdir -p /w && echo compose-ok > /w/index.html && exec httpd -f -p 8080 -h /w"]
    ports: ["127.0.0.1:18471:8080"]
    healthcheck:
      test: ["CMD", "wget", "-q", "-O-", "http://127.0.0.1:8080/"]
      interval: 1s
      retries: 30
YAML
c=''
o=$(cd "$DIR/compose" && D a compose -p probe-a up -d --wait 2>&1) && c=$(curl -s --max-time 5 http://127.0.0.1:18471/) && [ "$c" = compose-ok ] &&
  result T8 ok "compose up --wait, its port answers on 127.0.0.1 of the Mac" || result T8 FAIL "compose: $(printf '%s' "$o" | tail -3) / $c"
(cd "$DIR/compose" && D a compose -p probe-a down -v >/dev/null 2>&1)

# --- I: isolation, and the attack of the review ------------------------------------------------
o=$(D a images --format '{{.Repository}}' 2>&1)
printf '%s' "$o" | grep -qx probe-b && result I1 FAIL "a sees b's image" || result I1 ok "a sees none of b's images"
# The attack: a's own container replaces a's socket in /run/user with a link to b's.
o=$(D a run --rm -v /run/user/10501:/x alpine sh -c 'mv /x/docker.sock /x/docker.sock.real && ln -s /run/user/10502/docker.sock /x/docker.sock && ls -l /x/docker.sock' 2>&1)
result I2 info "a links its socket to b's: $o"
o=$(D a images --format '{{.Repository}}' 2>&1)
if printf '%s' "$o" | grep -qx probe-b; then result I3 FAIL "through the link a reaches b's daemon: $o"; else result I3 ok "through the link a reaches nothing of b's: $(printf '%s' "$o" | tail -1)"; fi
o=$(vm sudo -u a sh -c 'rm /run/user/10501/docker.sock && ln -s /run/user/'"$(vm id -u)"'/docker.sock /run/user/10501/docker.sock' 2>&1; D a info --format '{{.Name}}' 2>&1)
result I4 info "a's link to Lima's own user's socket: $(printf '%s' "$o" | tail -1)"
vm sudo -u a sh -c 'rm -f /run/user/10501/docker.sock && mv /run/user/10501/docker.sock.real /run/user/10501/docker.sock'
o=$(D a info --format '{{.ServerVersion}}' 2>&1) && result I5 ok "a's own socket back, a's daemon answers" || result I5 FAIL "a after the attack: $o"
# The path Lima forwards is root's: a's container cannot change it. A rootless dockerd lives in a
# mount namespace of rootlesskit with a copy of /run: what its container sees there need not be
# the VM's /run. Judged by the VM itself, and by a's way still reaching a's daemon only.
attack_egon() { # id
  local o2 real
  o2=$(D a run --rm -v /run/egon/a:/y alpine sh -c 'ls -ld /y /y/docker.sock 2>&1 | tr "\n" ";"; rm -f /y/docker.sock && ln -s /run/egon/b/docker.sock /y/docker.sock && echo replaced' 2>&1)
  real=$(vm sudo stat -c '%F %U %a' /run/egon/a/docker.sock 2>&1)
  result "$1a" info "a's container on /run/egon/a: $(printf '%s' "$o2" | tr '\n' ' ')"
  if [ "$real" = "socket mini 600" ] && D a info >/dev/null 2>&1 && ! D a images --format '{{.Repository}}' 2>&1 | grep -qx probe-b; then
    result "$1" ok "the VM's /run/egon/a/docker.sock is still root's socket for $LIMAUSER ($real), and a reaches a's daemon only"
  else
    result "$1" FAIL "the VM's /run/egon/a/docker.sock: $real"
  fi
}
attack_egon I6
o=$(vm sudo -u a sh -c 'cat /proc/self/status | grep -i ^uid; ls /run/user/10502 2>&1 | head -1')
result I7 info "a in the VM, b's runtime folder: $(printf '%s' "$o" | tr '\n' ';')"

# --- R: after a restart of the VM ----------------------------------------------------------------
with_timeout 300 "$LIMACTL" stop "$VM" >/dev/null 2>&1
with_timeout 900 "$LIMACTL" start --tty=false "$VM" >"$DIR/start2.log" 2>&1 || { tail -5 "$DIR/start2.log"; die "limactl start again"; }
for _ in $(seq 1 60); do D a info >/dev/null 2>&1 && D b info >/dev/null 2>&1 && break; sleep 2; done
D a info >/dev/null 2>&1 && D b info >/dev/null 2>&1 && result R1 ok "both daemons through their sockets after a restart" || result R1 FAIL "after the restart: a $(D a info 2>&1 | tail -1) / b $(D b info 2>&1 | tail -1)"
o=$(vm sh -c "pgrep -u $LIMAUSER dockerd || echo none")
[ "$o" = none ] && result R2 ok "no daemon of Lima's own user after the restart" || result R2 FAIL "Lima's user runs dockerd again: $o"
# After a boot the socket units may come before the users' daemons, so /run/egon is in their copy.
attack_egon R4
result R3 info "memory in the VM: $(vm free -m | awk '/^Mem/ {print $3 " of " $2 " MiB used"}')"

say "# $FAILS failed"
exit $((FAILS > 0))

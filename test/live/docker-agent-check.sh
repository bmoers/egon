#!/bin/bash
# The check after `egon host install` set up a project with `instance` (FR 0016, ADR-010 §2.12):
# what its agent reaches through its socket, what nobody else reaches, the project's own compose
# file, the night's prune and a restart of the VM by launchd. It changes nothing that stays: a
# container, an image tag and a compose project of its own, removed at the end.
#
#   sudo bash test/live/docker-agent-check.sh <project>     # e.g. bmoers-egon-sandbox
#
# Each line: ID, ok/FAIL/info, what was checked.
# shellcheck disable=SC2015,SC2016,SC2012,SC2329 # result returns 0; quotes for the VM's shell; ls only shows; cleanup by trap
set -u
export LC_ALL=C
P=${1:-}
[ -n "$P" ] || { echo "usage: sudo bash $0 <project>"; exit 2; }
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 2; }
AGENT=_egon_${P}_agent
PERSON=${SUDO_USER:-}
SOCK=/var/egon/_vm/sock/$P/docker.sock
VMHOME=/var/egon/_vm/home
DOCKER=/opt/homebrew/bin/docker
LIMACTL=/opt/homebrew/bin/limactl
CFG=$(mktemp -d /tmp/egon-check.XXXXXX)
chmod 755 "$CFG"
printf '{"cliPluginsExtraDirs":["/opt/homebrew/lib/docker/cli-plugins"]}\n' > "$CFG/config.json"
chmod 644 "$CFG/config.json"
FAILS=0
result() { echo "$1 $2 $3"; [ "$2" = FAIL ] && FAILS=$((FAILS + 1)); return 0; }
with_timeout() { local s=$1; shift; perl -e 'alarm shift; exec @ARGV' "$s" "$@"; }
# as <user> <docker args...>: the docker CLI as that user, through the project's socket.
# DOCKER_CONFIG is root's here, readable only, as the core's is for the agent; buildx's state goes
# where egon puts it, BUILDX_CONFIG in the agent's home (agentEnv).
AHOME=/var/egon/$P/home/agent
as() { local u=$1; shift; (cd / && with_timeout 600 sudo -n -u "$u" /usr/bin/env -i HOME=/var/empty PATH=/opt/homebrew/bin:/usr/bin:/bin DOCKER_CONFIG="$CFG" BUILDX_CONFIG="$AHOME/buildx" DOCKER_HOST="unix://$SOCK" "$DOCKER" "$@"); }
vm() { (cd "$VMHOME" && sudo -n -u _egon_vm /usr/bin/env HOME="$VMHOME" LIMA_HOME="$VMHOME/lima" PATH=/opt/homebrew/bin:/usr/bin:/bin "$LIMACTL" shell --workdir / egon -- "$@"); }
cleanup() {
  as "$AGENT" rm -f egon-check-web >/dev/null 2>&1
  as "$AGENT" compose -p egon-check down -v --rmi local --remove-orphans >/dev/null 2>&1
  rm -rf "$CFG"
}
trap cleanup EXIT

echo "# egon docker agent check $(date '+%Y-%m-%d %H:%M'), project $P, agent $AGENT"
result S0 info "the socket on the Mac: $(ls -le "$SOCK" 2>&1 | tr -s ' ' | tr '\n' ';')"

# R3.1: docker as the agent; compose and buildx through egon's plugin folder.
v=$(as "$AGENT" info --format '{{.ServerVersion}} {{.SecurityOptions}}' 2>&1) && result A1 ok "docker info as the agent: $v" || result A1 FAIL "docker info as the agent: $v"
v=$(as "$AGENT" compose version --short 2>&1) && result A2 ok "docker compose $v as the agent" || result A2 FAIL "docker compose as the agent: $v"
# Nobody else: the person, and the project's core user only as far as its group allows.
if [ -n "$PERSON" ]; then
  v=$(as "$PERSON" info 2>&1) && result A3 FAIL "the person $PERSON reaches the project's daemon" || result A3 ok "the person $PERSON does not: $(printf '%s' "$v" | tail -1)"
fi
# R3.2: no file of the Mac. Asked as egon doctor does (core/vm.ts, VM_PROBE): the VM's root bound
# read-only, its mounts by their type; without the VM's root in the answer, nothing is proven.
v=$(as "$AGENT" run --rm --network none -v /:/vm:ro busybox cat /proc/mounts 2>&1)
mac=$(printf '%s\n' "$v" | awk '($2 == "/vm" || index($2, "/vm/") == 1) && ($3 == "virtiofs" || $3 == "9p" || $3 == "fuse.sshfs") { print $2 " (" $3 ")" }' | tr '\n' ' ')
if ! printf '%s\n' "$v" | awk '$2 == "/vm" { found = 1 } END { exit !found }'; then
  result A4 FAIL "the VM's mounts could not be read: $(printf '%s' "$v" | tail -3 | tr '\n' ' ')"
elif [ -n "$mac" ]; then
  result A4 FAIL "the VM mounts files of the Mac: $mac"
else
  result A4 ok "the VM mounts no file of the Mac (no virtiofs, 9p or fuse.sshfs below its root)"
fi
# R3.3: a port published without a host address answers on 127.0.0.1 of the Mac, on no other.
as "$AGENT" run -d --name egon-check-web -p 18472:8080 busybox sh -c 'mkdir -p /w && echo port-ok > /w/index.html && exec httpd -f -p 8080 -h /w' >/dev/null 2>&1
sleep 3
lan=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)
local_=$(curl -s --max-time 5 http://127.0.0.1:18472/ || true)
other=$([ -n "$lan" ] && curl -s --max-time 5 "http://$lan:18472/" || true)
if [ "$local_" = port-ok ] && [ "$other" != port-ok ]; then result A5 ok "the port answers on 127.0.0.1, not on ${lan:-the LAN address}"; else result A5 FAIL "127.0.0.1: '$local_', ${lan:-LAN}: '$other'"; fi
as "$AGENT" rm -f egon-check-web >/dev/null 2>&1
# The way in the VM: root's socket, and no daemon of Lima's own user.
v=$(vm sh -c 'stat -c "%F %U %a" /run/egon/'"$P"'/docker.sock; ls -ld /run/egon/'"$P"' | cut -c1-10,15-30; pgrep -u "$(id -un)" -c dockerd || true' 2>&1)
result A6 info "in the VM: $(printf '%s' "$v" | tr -s ' ' | tr '\n' ';')"

# The project's own compose file, as up builds it: from a clone of the core's repository.
repo=/var/egon/$P/repo
if [ -f "$repo/compose.yaml" ] || [ -f "$repo/docker-compose.yml" ] || [ -f "$repo/compose.yml" ]; then
  tmp=$(sudo -n -u "$AGENT" mktemp -d /var/egon/"$P"/work/egon-check.XXXXXX)
  git -c safe.directory='*' -C "$repo" archive HEAD | sudo -n -u "$AGENT" tar -x -C "$tmp"
  t0=$(date +%s)
  v=$(cd "$tmp" && with_timeout 600 sudo -n -u "$AGENT" /usr/bin/env -i HOME=/var/empty PATH=/opt/homebrew/bin:/usr/bin:/bin DOCKER_CONFIG="$CFG" BUILDX_CONFIG="$AHOME/buildx" DOCKER_HOST="unix://$SOCK" \
    EGON_PORT=18473 EGON_INSTANCE=egon-check "$DOCKER" compose -p egon-check up --build -d --wait 2>&1)
  rc=$?
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:18473/ || true)
  [ $rc = 0 ] && [ -n "$code" ] && [ "$code" -lt 500 ] && result A7 ok "the project's compose up --build --wait in $(($(date +%s) - t0)) s, HTTP $code on 127.0.0.1:18473" || result A7 FAIL "compose up: exit $rc, HTTP '$code': $(printf '%s' "$v" | tail -3 | tr '\n' ' ')"
  (cd "$tmp" && sudo -n -u "$AGENT" /usr/bin/env -i HOME=/var/empty PATH=/opt/homebrew/bin:/usr/bin:/bin DOCKER_CONFIG="$CFG" BUILDX_CONFIG="$AHOME/buildx" DOCKER_HOST="unix://$SOCK" EGON_PORT=18473 EGON_INSTANCE=egon-check "$DOCKER" compose -p egon-check down -v --remove-orphans >/dev/null 2>&1)
  sudo -n -u "$AGENT" rm -rf "$tmp"
else
  result A7 info "no compose file in $repo"
fi

# R4: the night's prune, now.
before=$(stat -f %m /var/egon/_vm/state/status.json 2>/dev/null || echo 0)
launchctl kickstart system/works.egon.vm-night
for _ in $(seq 1 90); do now=$(stat -f %m /var/egon/_vm/state/status.json 2>/dev/null || echo 0); [ "$now" != "$before" ] && break; sleep 2; done
v=$(cat /var/egon/_vm/state/status.json 2>&1 | tr -d '\n' | tr -s ' ')
printf '%s' "$v" | grep -q '"failed": \[\]' && result N1 ok "the night: $v" || result N1 FAIL "the night: $v"

# The VM restarted by launchd: the socket and the daemon come back.
launchctl kickstart -k system/works.egon.vm
t0=$(date +%s)
for _ in $(seq 1 150); do as "$AGENT" info >/dev/null 2>&1 && break; sleep 4; done
as "$AGENT" info >/dev/null 2>&1 && result R1 ok "after launchctl kickstart -k the daemon answers again after $(($(date +%s) - t0)) s" || result R1 FAIL "no answer 10 minutes after the restart"

echo "# $FAILS failed"
exit $((FAILS > 0))

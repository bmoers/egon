#!/bin/sh
# egon-vm 2
#
# Runs inside egon's Docker VM as root, read from stdin (`limactl shell egon -- sudo sh -s -- …`,
# ADR-010 §2.12): never from a file in the VM, where a project's user could put one first.
# `egon host install` and the nightly job send it from /var/egon/_vm/, root's there.
#
#   setup <user> <uid> <build cache cap>   a project's user with a rootless daemon of its own
#   remove <user>                          the user, its daemon and everything of its Docker
#   prune <user>...                        the night: what costs nothing to make again
#   check <user>                           `ok` when the user's daemon answers through its way
#
# Lima forwards /run/egon/<project>/docker.sock: a socket of root's systemd, in a folder of
# root's, that only Lima's user (sudo's caller) may open. Each connection goes on through socat as
# the project's own user, so a link the project puts in its runtime folder reaches only what that
# user may reach anyway (review and proof of concept, 2026-12-11: before, Lima's user connected to
# /run/user/<uid>/docker.sock itself and followed such a link into another project's daemon).
set -eu
export LC_ALL=C PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

die() { echo "egon-vm: $*" >&2; exit 1; }

# as_user <user> <command...>: a command as the project's user, with its systemd and its daemon.
as_user() {
  u=$1; shift
  uid=$(id -u "$u")
  sudo -u "$u" env HOME="/home/$u" PATH=/usr/local/bin:/usr/bin:/bin XDG_RUNTIME_DIR="/run/user/$uid" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" DOCKER_HOST="unix:///run/user/$uid/docker.sock" "$@"
}

setup() {
  u=$1 uid=$2 cap=$3 fwd=${SUDO_USER:?run through sudo by the user of Lima}
  case $u in egon-[a-z0-9]*) ;; *) die "not a user of egon's: $u" ;; esac
  # Lima reports the VM running before its boot's provision is done (Docker from get.docker.com,
  # uidmap): wait for it, and for what it installs (review, 2026-12-11).
  if command -v cloud-init >/dev/null; then cloud-init status --wait >/dev/null 2>&1 || true; fi
  for _ in $(seq 1 120); do command -v dockerd-rootless-setuptool.sh >/dev/null && command -v newuidmap >/dev/null && break; sleep 5; done
  command -v dockerd-rootless-setuptool.sh >/dev/null || die "Docker's rootless setup is not in the VM after 10 minutes; see /var/log/cloud-init-output.log there"
  command -v socat >/dev/null || { DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq socat >/dev/null 2>&1; } || die "cannot install socat"
  # The ID belongs to this project's group on the Mac: a user of egon's that still holds it is
  # left over from a project that was taken away while the VM was down. In a subshell: remove
  # sets the same variables as setup.
  stale=$(getent passwd "$uid" | cut -d: -f1)
  if [ -n "$stale" ] && [ "$stale" != "$u" ]; then
    case $stale in egon-[a-z0-9]*) (remove "$stale") >/dev/null ;; *) die "the ID $uid belongs to $stale, no user of egon's" ;; esac
  fi
  if ! id "$u" >/dev/null 2>&1; then useradd -m -u "$uid" -s /bin/bash "$u"; fi
  [ "$(id -u "$u")" = "$uid" ] || die "$u has the ID $(id -u "$u"), not $uid"
  loginctl enable-linger "$u"
  for _ in $(seq 1 60); do [ -S "/run/user/$uid/bus" ] && break; sleep 1; done
  [ -S "/run/user/$uid/bus" ] || die "no systemd of $u after a minute"
  # Everything in the user's home as the user, never as root: a link the user (or a container of
  # its daemon, root only in its namespace) put there reaches only what the user may write anyway.
  # And folders root made would keep the setup tool from writing there.
  sudo -u "$u" mkdir -p "/home/$u/.config/docker"
  # Published ports on loopback, whatever a Compose file says; a cap for the build cache.
  conf="/home/$u/.config/docker/daemon.json"
  printf '{"ip":"127.0.0.1","builder":{"gc":{"enabled":true,"defaultKeepStorage":"%s"}}}\n' "$cap" | sudo -u "$u" tee "$conf.new" >/dev/null
  changed=0
  if ! sudo -u "$u" cmp -s "$conf.new" "$conf"; then sudo -u "$u" mv -f "$conf.new" "$conf"; changed=1; else sudo -u "$u" rm -f "$conf.new"; fi
  if [ ! -f "/home/$u/.config/systemd/user/docker.service" ]; then
    # shellcheck disable=SC2016 # $HOME is the user's, in the user's own shell
    (cd "/home/$u" && as_user "$u" sh -c 'dockerd-rootless-setuptool.sh install >"$HOME/setuptool.log" 2>&1') || { as_user "$u" tail -5 "/home/$u/setuptool.log" >&2; die "dockerd-rootless-setuptool.sh install failed for $u"; }
  elif [ "$changed" = 1 ]; then
    as_user "$u" systemctl --user daemon-reload
    as_user "$u" systemctl --user restart docker
  fi
  as_user "$u" systemctl --user enable --now docker >/dev/null 2>&1 || die "cannot start the daemon of $u"
  for _ in $(seq 1 60); do as_user "$u" docker info >/dev/null 2>&1 && break; sleep 1; done
  as_user "$u" docker info >/dev/null 2>&1 || die "the daemon of $u does not answer"
  ways "$u" "$uid" "$fwd"
  # Lima's own user has no daemon (install leaves its provision out): never one more socket.
  sudo -u "$fwd" XDG_RUNTIME_DIR="/run/user/$(id -u "$fwd")" systemctl --user disable --now docker.service docker.socket >/dev/null 2>&1 || true
  echo "ok $u $uid"
}

# ways <user> <uid> <Lima's user>: root's socket in /run/egon/<project>/, socat as the user.
ways() {
  u=$1 uid=$2 fwd=$3 p=${1#egon-}
  cat > "/etc/systemd/system/$u-docker.socket.new" <<UNIT
[Unit]
Description=egon: the way to the Docker daemon of $u

[Socket]
ListenStream=/run/egon/$p/docker.sock
SocketUser=$fwd
SocketGroup=$fwd
SocketMode=0600
DirectoryMode=0755
Accept=yes
MaxConnections=256

[Install]
WantedBy=sockets.target
UNIT
  # -t: after one side ends, the other may still send for an hour (docker run -i: stdin at its
  # end, output still to come).
  cat > "/etc/systemd/system/$u-docker@.service.new" <<UNIT
[Unit]
Description=egon: a connection to the Docker daemon of $u

[Service]
User=$u
ExecStart=/usr/bin/socat -t 3600 STDIO UNIX-CONNECT:/run/user/$uid/docker.sock
StandardInput=socket
StandardOutput=socket
StandardError=journal
UNIT
  new=0
  for f in "/etc/systemd/system/$u-docker.socket" "/etc/systemd/system/$u-docker@.service"; do
    if cmp -s "$f.new" "$f"; then rm -f "$f.new"; else mv -f "$f.new" "$f"; new=1; fi
  done
  systemctl daemon-reload
  if [ "$new" = 1 ]; then systemctl restart "$u-docker.socket" 2>/dev/null || true; fi
  systemctl enable --now "$u-docker.socket" >/dev/null 2>&1 || die "cannot start the socket of $u"
}

remove() {
  u=$1
  case $u in egon-[a-z0-9]*) ;; *) die "not a user of egon's: $u" ;; esac
  systemctl disable --now "$u-docker.socket" >/dev/null 2>&1 || true
  rm -f "/etc/systemd/system/$u-docker.socket" "/etc/systemd/system/$u-docker@.service"
  systemctl daemon-reload
  rm -rf "/run/egon/${u#egon-}"
  id "$u" >/dev/null 2>&1 || { echo "gone $u"; return; }
  loginctl disable-linger "$u" || true
  loginctl terminate-user "$u" 2>/dev/null || true
  for _ in $(seq 1 30); do pgrep -u "$u" >/dev/null || break; sleep 1; done
  pkill -KILL -u "$u" 2>/dev/null || true
  userdel -r -f "$u" 2>/dev/null || userdel -f "$u"
  rm -rf "/home/${u:?}"
  echo "gone $u"
}

check() {
  u=$1
  case $u in egon-[a-z0-9]*) ;; *) die "not a user of egon's: $u" ;; esac
  # Through the way Lima forwards, as Lima's user: socket unit, socat and daemon together.
  if id "$u" >/dev/null 2>&1 && systemctl is-active --quiet "$u-docker.socket" &&
    sudo -u "${SUDO_USER:?}" env DOCKER_HOST="unix:///run/egon/${u#egon-}/docker.sock" docker info >/dev/null 2>&1; then
    echo "ok $u"
  else
    echo "missing $u"
  fi
}

# The data disk the daemons share: their roots lie below /home.
disk() { df -Pk /home | awk 'NR==2 { print $2, $4 }'; }

prune() {
  read -r total free <<EOF
$(disk)
EOF
  low=0
  [ $((free * 10)) -lt "$total" ] && low=1
  echo "low $low"
  for u in "$@"; do
    case $u in egon-[a-z0-9]*) ;; *) echo "fail $u user"; continue ;; esac
    id "$u" >/dev/null 2>&1 || { echo "fail $u user"; continue; }
    step=""
    # Stopped containers, images without a tag, every unused volume (named ones too): what costs
    # nothing to make again. Never a running container, nor an image one uses.
    as_user "$u" docker container prune -f >/dev/null 2>&1 || step=${step:-containers}
    as_user "$u" docker image prune -f >/dev/null 2>&1 || step=${step:-images}
    as_user "$u" docker volume prune --all -f >/dev/null 2>&1 || step=${step:-volumes}
    if [ "$low" = 1 ]; then
      as_user "$u" docker image prune --all -f >/dev/null 2>&1 || step=${step:-images}
      as_user "$u" docker builder prune --all -f >/dev/null 2>&1 || step=${step:-build cache}
    fi
    if [ -n "$step" ]; then echo "fail $u $step"; else echo "ok $u"; fi
  done
  read -r total free <<EOF
$(disk)
EOF
  echo "disk $total $free"
}

main() {
  [ "$(id -u)" = 0 ] || die "runs as root in the VM"
  # One at a time: a run whose ssh session dropped may still go on when the next one starts. The
  # lock in a folder of root's only: a lock file others may open, read-only, they could hold
  # with flock and keep every project's setup and night waiting (security review, 2026-12-12).
  umask 077
  mkdir -p /run/egon-vm
  chmod 700 /run/egon-vm
  exec 9>/run/egon-vm/lock
  flock -w 900 9 || die "another run of egon-vm has held its lock for 15 minutes"
  umask 022
  case ${1:-} in
    setup) [ $# = 4 ] || die "usage: setup <user> <uid> <cap>"; setup "$2" "$3" "$4" ;;
    remove) [ $# = 2 ] || die "usage: remove <user>"; remove "$2" ;;
    prune) shift; prune "$@" ;;
    check) [ $# = 2 ] || die "usage: check <user>"; check "$2" ;;
    *) die "usage: setup|remove|prune|check" ;;
  esac
}

# The last line: sh has read the whole script by now, and nothing it runs reads the rest of stdin.
main "$@" </dev/null

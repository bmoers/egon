#!/bin/sh
# egon-vm 1
#
# Runs inside egon's Docker VM as root, read from stdin (`limactl shell egon -- sudo sh -s -- …`,
# ADR-010 §2.12): never from a file in the VM, where a project's user could put one first.
# `egon host install` and the nightly job send it from /var/egon/_vm/, root's there.
#
#   setup <user> <uid> <build cache cap>   a project's user with a rootless daemon of its own
#   remove <user>                          the user, its daemon and everything of its Docker
#   prune <user>...                        the night: what costs nothing to make again
#
# Lima's forwarding user (sudo's caller) reaches each daemon's socket through an ACL that the
# user's docker.service sets after every start; no proxy in between (proof of concept,
# 2026-12-11: systemd-socket-proxyd lost the output of containers).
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
  command -v setfacl >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq acl >/dev/null 2>&1 || die "cannot install acl"
  # The ID belongs to this project's group on the Mac: a user of egon's that still holds it is
  # left over from a project that was taken away while the VM was down.
  stale=$(getent passwd "$uid" | cut -d: -f1)
  if [ -n "$stale" ] && [ "$stale" != "$u" ]; then
    case $stale in egon-[a-z0-9]*) remove "$stale" >/dev/null ;; *) die "the ID $uid belongs to $stale, no user of egon's" ;; esac
  fi
  if ! id "$u" >/dev/null 2>&1; then useradd -m -u "$uid" -s /bin/bash "$u"; fi
  [ "$(id -u "$u")" = "$uid" ] || die "$u has the ID $(id -u "$u"), not $uid"
  loginctl enable-linger "$u"
  for _ in $(seq 1 60); do [ -S "/run/user/$uid/bus" ] && break; sleep 1; done
  [ -S "/run/user/$uid/bus" ] || die "no systemd of $u after a minute"
  # Everything in the user's home as the user, never as root: a link the user (or a container of
  # its daemon, root only in its namespace) put there reaches only what the user may write anyway.
  # And folders root made would keep the setup tool from writing there.
  d="/home/$u/.config/systemd/user/docker.service.d"
  sudo -u "$u" mkdir -p "$d" "/home/$u/.config/docker"
  acl="$d/egon-acl.conf"
  sudo -u "$u" tee "$acl.new" >/dev/null <<UNIT
[Service]
ExecStartPost=/usr/bin/setfacl -m u:$fwd:x %t
ExecStartPost=/bin/sh -c 'for _ in \$(seq 1 60); do [ -S %t/docker.sock ] && break; sleep 0.5; done; /usr/bin/setfacl -m u:$fwd:rw %t/docker.sock'
UNIT
  # Published ports on loopback, whatever a Compose file says; a cap for the build cache.
  conf="/home/$u/.config/docker/daemon.json"
  printf '{"ip":"127.0.0.1","builder":{"gc":{"enabled":true,"defaultKeepStorage":"%s"}}}\n' "$cap" | sudo -u "$u" tee "$conf.new" >/dev/null
  changed=0
  for f in "$acl" "$conf"; do
    if ! sudo -u "$u" cmp -s "$f.new" "$f"; then sudo -u "$u" mv -f "$f.new" "$f"; changed=1; else sudo -u "$u" rm -f "$f.new"; fi
  done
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
  echo "ok $u $uid"
}

remove() {
  u=$1
  case $u in egon-[a-z0-9]*) ;; *) die "not a user of egon's: $u" ;; esac
  id "$u" >/dev/null 2>&1 || { echo "gone $u"; return; }
  loginctl disable-linger "$u" || true
  loginctl terminate-user "$u" 2>/dev/null || true
  for _ in $(seq 1 30); do pgrep -u "$u" >/dev/null || break; sleep 1; done
  pkill -KILL -u "$u" 2>/dev/null || true
  userdel -r -f "$u" 2>/dev/null || userdel -f "$u"
  rm -rf "/home/${u:?}"
  echo "gone $u"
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
  case ${1:-} in
    setup) [ $# = 4 ] || die "usage: setup <user> <uid> <cap>"; setup "$2" "$3" "$4" ;;
    remove) [ $# = 2 ] || die "usage: remove <user>"; remove "$2" ;;
    prune) shift; prune "$@" ;;
    *) die "usage: setup|remove|prune" ;;
  esac
}

# The last line: sh has read the whole script by now, and nothing it runs reads the rest of stdin.
main "$@" </dev/null

---
id: "0016"
title: An autonomous project runs its local tests on a Docker VM of egon that sees no file of the Mac
origin: owner
depends_on: ["0014"]
touches:
  - core/host/
  - core/commands/host.ts
  - core/agent.ts
  - core/doctor.ts
  - core/profile.ts
  - core/i18n.ts
  - templates/
  - test/
  - docs/architecture/ADR-003-feature-request-and-storage.md
  - docs/architecture/ADR-010-autonomous-operation.md
  - CLAUDE.md
  - README.md
  - docs/whats-next.md
new_dependencies:
  - "lima (Homebrew), 2.0 or later, for the Mac's one Docker VM"
  - "docker, docker-compose and docker-buildx (Homebrew), the CLI and its plugins for the agent"
---

## Goal

An autonomous project whose `up` uses Docker runs its local tests on the Mac mini as it does
attended, while the agent reaches no file of the Mac and none of a person's Docker, and the VM
never fills the disk.

## Context

ADR-010 §2.12 (added 2026-12-11, changed the same day after an independent review, open until
checked) is the measure: one Docker VM for egon per Mac that mounts nothing of the Mac; the aim
is a rootless Docker daemon per project in it, and one daemon for all is the fallback that Boris
accepted; `DOCKER_HOST` per project from what `install` set up; published ports on loopback; a
prune every night; never a person's Docker. ADR-004 §2.2: the stage `local`, no registry login,
`EGON_INSTANCE`. ADR-010 §2.10: the job of the tools, as the pattern of a nightly job; §2.11:
what `install` sets up as root has a level.

What the docs say (read 2026-12-11), each to be confirmed by the proof of concept:

- Docker, "Rootless mode": a daemon per Linux user (`dockerd-rootless-setuptool.sh install`), its
  socket in `/run/user/<uid>/`, `uidmap` with ranges in `/etc/subuid` and `/etc/subgid`,
  `loginctl enable-linger` to start at boot. Known limits: a slower user-mode network, no
  source address behind a published port, limits on CPU and memory only with cgroup v2 and
  systemd.
- Lima: its Docker template is rootless, with one socket forwarded to the host; its autostart
  with `--condition=boot` installs a LaunchDaemon for a named user, without a login session.
  Several daemons in one VM are documented nowhere.
- Colima: documents no rootless Docker. It mounts the home, writable, by default; without mounts
  is `--mount=none` or `mounts: null` (`mounts: []` is the default). Its socket lies in
  `~/.colima/<profile>/`, moved with `COLIMA_HOME`; the socket's rights are documented nowhere.
  It forwards a port published on every address to every interface of the Mac. `colima.yaml`
  has `provision` scripts and a key `docker` for `daemon.json`.
- Docker: `docker system prune` leaves named volumes; `docker volume prune --all` removes them;
  `builder.gc` in `daemon.json` caps the build cache; `until` of `docker image prune` compares an
  image's creation time, not its last use.

Colima is on the Mac mini already (`/etc/sudoers.d/colima`, CLAUDE.md). We build this by hand
(Boris with Claude), not with a run of egon; the proof of concept is the first step.

**The proof of concept ran on 2026-12-11** (CLAUDE.md) and held: a Lima VM of its own without
mounts, a rootless daemon per project user, each daemon's own socket forwarded by Lima to the Mac
with an ACL for Lima's forwarding user, no proxy in between. A security review of the first build
found that way open (a project could link its socket to another's, and Lima's user followed);
**a second proof of concept the same day** (`test/live/docker-proxy-probe.sh`) held for root's
socket in `/run/egon/<project>/` and `socat` as the project's user. ADR-010 §2.12 names that way.
**The probe ran the same day** (`test/live/docker-probe.sh`, CLAUDE.md): a hidden owner of the VM
and a LaunchDaemon of egon's own keep it running without a login, with Lima 2.0.3; each
project's socket lies in a folder of its own whose inheritable ACL gives the project's group the
socket. The size of the VM comes from the profile's `instance` (ADR-003, ADR-010 §2.12).

## Scope

- The proof of concept for a rootless daemon per project, then the probe, and their results in
  CLAUDE.md and in ADR-010 §2.12, before anything is built.
- `egon host install`: the VM's owner, the VM without mounts and sized from the projects'
  `instance`, egon's LaunchDaemon that keeps it running, per project a Linux user with a rootless
  daemon and its socket in a folder of the project's group; loopback for published ports, the
  cap of the build cache; the host level.
- The profile's `instance`, and its check in `validate`.
- `DOCKER_HOST` for the agent's sessions and profile commands, per project; `DOCKER_CONFIG`
  stays egon's own.
- The prune every night, and its report.
- `egon doctor` and `egon host absent`.

## Out of scope

- A person's Docker, attended or not.
- Images that need a registry login (ADR-004 §2.2).
- A VM per project (ADR-010 §2.12).

## Requirements

### R1: Proved and checked live first

A proof of concept on the Mac mini answers whether a rootless Docker daemon per project runs in
one VM: several daemons, each started at boot; a way from each project's agent on the Mac to its
daemon's socket and to no other; a port a container publishes there reaches `127.0.0.1` on the
Mac; `docker compose up --build` of a small web app with a database runs as it does rootful.
Then a probe like `test/live/host-probe.sh` answers the open points of ADR-010 §2.12: who owns
and starts the VM under launchd without a login session, where a socket lies and with which
rights while every home stays closed, that a container sees no file of the Mac, that two
projects' instances do not collide, and who runs the nightly prune. CLAUDE.md records what was
found, and ADR-010 §2.12 says which way is built: a daemon per project, or one for all.

#### R1.1: The record

- **WHEN** the proof of concept and the probe have run on the Mac mini
- **THEN** CLAUDE.md names, for each point, what was checked and what came out, and ADR-010
  §2.12 names the way that is built and no longer says "open"

### R2: install sets up the VM

`egon host install` sets up, once per Mac, a hidden owner of the VM, the VM of egon from Lima's
rootless `docker` template without mounts, and a LaunchDaemon of egon's that keeps it running
without a login (`limactl start --foreground` as the owner). For every project whose profile has
`instance` it sets up a Linux user in the VM with a rootless daemon of its own, started when the
VM boots, and a socket of root's in `/run/egon/<project>/` whose connections `socat` passes on as
that user; Lima forwards that socket to a folder of the owner's with the project's group and an
inheritable ACL for that group. Lima's own user gets no daemon. Each daemon binds published ports
to loopback by default and has a cap for the build cache. The project's `DOCKER_HOST` is that
socket, in the project's folder of egon's layout. The host level goes up by one.

#### R2.1: The VM is there

- **WHEN** `egon host install --yes` ran for a project with `instance`
- **THEN** the VM runs and has no mount, and the project's socket answers its agent

#### R2.2: Without instance

- **WHEN** `egon host install --yes` ran for a project with `local` and no `instance`
- **THEN** it sets up no VM and no daemon for it

#### R2.3: A second project

- **WHEN** `egon host install --yes` ran for a second project with `instance`
- **THEN** it uses the same VM, and its `DOCKER_HOST` is its own and reaches a daemon of its own

### R3: The agent's commands reach it

Sessions and profile commands of the agent get the project's `DOCKER_HOST`. `DOCKER_CONFIG`
stays egon's own, so no registry login is reachable, and names the folders of the CLI plugins.

#### R3.1: docker as the agent

- **WHEN** a profile command of the agent runs `docker info` and `docker compose version`
- **THEN** both answer, the first from the VM of egon

#### R3.2: No file of the Mac

- **WHEN** the agent runs a container that lists `/Users` and `/var/egon`
- **THEN** it finds neither

#### R3.3: A published port stays on the Mac

- **WHEN** the agent runs a container with a port published without a host address
- **THEN** the port answers on `127.0.0.1` of the Mac and on no other of its addresses

#### R3.4: Another project's Docker

- **WHEN** the agent of one project lists images and volumes, and tries the other project's socket
- **THEN** it sees none of another project, and the other socket refuses it

#### R3.5: A link reaches no other daemon

- **WHEN** a container of one project replaces that project's socket in its runtime folder with
  a link to another project's socket, or to a socket of Lima's user
- **THEN** the project's way ends there and reaches nothing of the other, and the socket in
  `/run/egon/<project>/` stays root's

### R4: The VM never fills the disk

A job every night, set up by `install` in the manner of the job of the tools (ADR-010 §2.10) and
run as the VM's owner, never as root on the Mac, prunes in every daemon stopped containers, images
without a tag and every unused volume, named ones too. Unused images and the build cache go only
when less than a tenth of the VM's disk is free; not by age, since `until` counts from an image's
creation. It writes a report the daemons read, and a failure goes to the person over the channels
as the tools' does. It never touches a running container.

#### R4.1: The night's prune

- **WHEN** the job runs with more than a tenth of the disk free, and a daemon holds an unused
  named volume, an image without a tag, and an unused tagged base image made upstream a month
  before
- **THEN** the volume and the image without a tag are gone, and the base image stays

#### R4.2: Low on space

- **WHEN** the job runs with less than a tenth of the disk free
- **THEN** unused images and the build cache are gone too, and an image a running container uses
  stays

#### R4.3: A failure is said

- **WHEN** the job fails for a daemon
- **THEN** its report names the daemon and the step, and the project's daemon says so once over
  its channels

### R5: doctor and absent

`egon doctor`, autonomous and with `instance`, checks the VM, the project's socket as the agent,
the missing mounts and the free space of the VM's disk, each with its fix; low space is a warning.
`egon host absent` removes a project's daemon and Linux user where it has one, and the VM and the
nightly job once no project of the Mac uses them.

#### R5.1: doctor finds a stopped VM

- **WHEN** the VM is stopped
- **THEN** `egon doctor` as the core reports an error that names it and how to start it

#### R5.2: doctor warns on a full disk

- **WHEN** the VM's disk has less than a tenth free
- **THEN** `egon doctor` reports a warning that names the prune

### R6: The VM's size comes from the projects

The profile's `instance` says that `up` uses Docker and what one instance needs: `cpus`, `memory`,
`disk`, by default 1, 1 GiB and 10 GiB. `install` sizes the VM from every project of the Mac with
`instance`: memory 1 GiB
plus the sum, disk 10 GiB plus the sum, CPUs the most of any one project. The disk only grows.
When the size or the forwarded sockets change, `install` and `absent` restart the VM and say so.

#### R6.1: One project

- **WHEN** `egon host install --yes` ran for the only project with `instance`, as
  `instance: { cpus: 1 }`
- **THEN** the VM has 1 CPU, 2 GiB of memory and 20 GiB of disk

#### R6.2: A second project

- **WHEN** a second project with `instance: { cpus: 2, memory: 2GiB }` is installed
- **THEN** the VM is restarted with 2 CPUs, 4 GiB of memory and 30 GiB of disk, and `install`
  said it would restart it

#### R6.3: A project leaves

- **WHEN** `egon host absent` removes the second project
- **THEN** the VM has 1 CPU and 2 GiB again, and its disk stays at 30 GiB

#### R6.4: validate

- **WHEN** a profile has `instance: { memory: 100MiB }`, a key other than the three, or
  `instance` without `local`
- **THEN** `egon validate` refuses it and names the key

## Stop conditions

- The proof of concept shows that neither way holds (the VM cannot run without a login session,
  no socket can be reached with every home closed, a container sees a file of the Mac): stop
  and ask; ADR-010 §2.12 changes first.
- The proof of concept for a daemon per project fails, or costs more than it is worth: stop and
  ask before the fallback is built; Boris decides.

## Owner checklist

- Before the merge: the results of the proof of concept and of the probe read, and the way
  chosen in ADR-010 §2.12.
- Before the merge: `egon host install` from the branch on the Mac mini, and
  `test/live/docker-agent-check.sh` all `ok` (done 2026-12-12, CLAUDE.md).
- After the merge and its release, before another project's pin goes up: one autonomous run in
  the sandbox with `docker compose up --build` as `up` (the pinned v0.30.1 refuses `instance`, so
  it cannot run before; done 2026-12-12 with v0.31.0, sandbox #91, CLAUDE.md), and one real night
  of the prune (done 2026-12-12 at 04:15 on the Mac mini: nothing failed, 80 % of the disk free).

## Review record

- Decided with Boris on 2026-12-11 (ADR-010 §2.12): one VM for egon, not one per project; never the
  person's Docker; open until checked live.
- An independent review on 2026-12-11, and what Boris decided on it:
  - A rootless daemon per project is the aim and gets a proof of concept; one daemon for all is
    the fallback, with what it lets one project's agent read of another written down.
  - The VM is pruned every night, so the layer cache keeps a cycle short.
  - `DOCKER_HOST` per project from `install`; published ports on loopback; `--mount=none`.
  - The name of an instance carries the project (`EGON_INSTANCE`, FR 0014).
- On a second read the same day (Boris): the prune by space, not by age. `until` counts from an
  image's creation, so a base image made upstream would go every night and be pulled again each
  morning; images and the build cache go when less than a tenth is free, where doctor warns.
- `touches` names `CLAUDE.md`, which `core/fr.ts` reports as agent configuration: kept on purpose
  (Boris, 2026-12-11), since a person builds this FR and records the proof of concept there.

## Implementation notes

Built by hand on request (Boris, 2026-12-11), not by a run of egon; checked with `npm test`, the
type check, `claude plugin validate .`, `shellcheck` and `/code-review` (high) twice. Before the
build a proof of concept and a probe on the Mac mini, after the first build's security review a
second proof of concept, and after it `egon host install` from the branch and
`test/live/docker-agent-check.sh` on the Mac mini (CLAUDE.md).

- **The profile** (`core/profile.ts`): `instance` with `cpus`, `memory`, `disk`; only with
  `local`; one without any value, as the template names it, is none.
- **The VM** (`core/vm.ts`, `core/host/vm.ts`, `templates/egon-vm.sh`): the owner `_egon_vm`, a
  hidden user and group of their own, user and group each made where missing; `/var/egon/_vm/`
  with the owner's home (`LIMA_HOME`, made by the owner, `lima.yaml` read as the owner), the
  records `projects/<project>.json` (root's; one it cannot read refuses install and absent), the
  sockets `sock/<project>/` with the group's inheritable ACL, and `state/`. `limactl create`
  with `--mount-none` and `--set` for size, forwards, no provision and no probe of Lima's own
  user; a change of size or forwards is `limactl edit` between a stop and a start, the disk only
  grows. The LaunchDaemon `works.egon.vm` (`limactl start --foreground`, `ExitTimeOut` 120); a
  new plist stops the VM first and says that it restarts. install waits until the VM takes a
  command.
- **Per project in the VM** (`egon-vm.sh`, sent on stdin, never as a file in the VM): the user
  `egon-<project>` with the ID 10000 + its group's on the Mac, so the forward is known before the
  user exists; a stale user of egon's on that ID is removed; the rootless daemon set up as the
  user, everything in its home written as the user; `daemon.json` with `ip` 127.0.0.1 and a
  build cache of a quarter of the instance's disk; a socket unit of root's in
  `/run/egon/<project>/` and `socat` as the user per connection; `check` proves the way as Lima's
  user, and install keeps the daemon only when it answers.
- **The agent** (`core/agent.ts`, `core/cycle.ts`): autonomous with `instance`, `DOCKER_HOST` is
  the project's socket in egon's layout; `BUILDX_CONFIG` in the agent's home.
- **The night** (`templates/egon-vm-night.mjs`, `works.egon.vm-night` at 04:15, as the owner):
  `egon-vm.sh prune` for every record; `state/status.json` with what failed and the free disk.
  The run tells a project in the VM once of what failed for it and of a low disk; doctor warns of
  each; `egon host list` shows the VM and its night.
- **absent** takes the project's user out of the VM (starting the VM first), shrinks it, and
  with the last project removes the VM, its daemons, its owner and `/var/egon/_vm/`.
- **The level** of what install sets up as root is 5; `vm` and `vm-night` are no project names.
- **`/code-review` (high)** found ten problems in the first build and six in the second, among
  them root writing into the project user's home in the VM, the script at a fixed path in the
  VM's `/tmp`, the VM's plist rewritten without waiting for its stop, absent skipping a stopped
  VM, a half-made owner refused, and doctor's docker not on Homebrew's PATH; each fixed with a
  test where the core does it. The security review of the push found the way through Lima's
  user open (ADR-010 §2.12); the second proof of concept closed it.

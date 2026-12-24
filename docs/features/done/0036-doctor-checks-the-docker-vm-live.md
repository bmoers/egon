---
id: "0036"
title: egon doctor checks the Docker VM of an autonomous project live
origin: owner
depends_on: []
touches:
  - core/doctor.ts
  - core/vm.ts
  - test/doctor.test.ts
  - test/live/docker-agent-check.sh
  - docs/architecture/ADR-010-autonomous-operation.md
new_dependencies: []
build: { model: opus, effort: medium }
ready_by: bmoers
---

## Goal

`egon doctor` in an autonomous project with `instance` says what is true of egon's Docker VM now:
whether launchd runs its service, that it mounts no file of the Mac, and how much of its disk is
free, each with its way on. It needs no root and no new sudo rule for it.

## Context

- FR 0016 R5 (`docs/features/done/0016-docker-for-the-agent.md`) asked doctor to check "the VM,
  the project's socket as the agent, the missing mounts and the free space of the VM's disk".
- What doctor does today (`vmChecks`, `core/doctor.ts` 1085 to 1131; only the core's doctor of
  an autonomous project reaches it, `testEnvChecks`, line 1069):
  - a stopped VM is inferred from a missing socket on the Mac (1088 to 1097). `core/host/vm.ts`
    (line 460) says itself that "the socket on the Mac proves nothing, Lima makes it at every
    start", and Lima makes it before the socket in the VM exists;
  - `docker info` as the agent through the project's socket (1099 to 1115);
  - the free space only from the last night's report (`readVmStatus`, 1116 to 1129). A disk that
    fills during the day is seen the next night at the earliest;
  - nothing checks mounts.
- The specs say the same: `agent/docker-vm`, "doctor checks the project's Docker" ("The free
  space is the one the last night's report names, not measured anew"), and `maintenance/doctor`,
  "The test stages and the project's tools are checked".
- Who may ask what without root (ADR-010 §2.5, §2.12; `sudoersText` in `core/host/install.ts`
  121 to 130; `lima` in `core/host/vm.ts` 202 to 215):
  - `limactl` for the VM: its hidden owner `_egon_vm` only. `LIMA_HOME` lies in the owner's home
    (0700), `limactl` refuses root, and install runs it through sudo as root. The core user's two
    sudo rules name its agent and, as root, the agent's wrapper; neither reaches the owner. So
    neither the person, the core user nor the agent can ask `limactl list`, read `lima.yaml` or
    run `limactl shell`.
  - `launchctl print system/<label>`: any user. Read on 2026-12-21 as an ordinary user (macOS
    15.7): a loaded system service answers with exit 0 and the lines `state = running` and
    `pid = <n>`; `system/works.egon.vm` on a Mac without it answers exit 113, "Could not find
    service". `man launchctl` says of `print`: "This output is NOT API in any sense at all".
    Not checked: the same question as a project's core user below its LaunchDaemon.
  - The project's Docker daemon: its agent only (`agent/docker-vm`, "Only the project's agent
    reaches its daemon"), and the core through `sudo -u <agent>`, as `docker info` goes today.
    The Docker API has no call for the free space of the daemon's disk or for the VM's mounts;
    a container can read both, and a container needs an image.
  - The night's report (`/var/egon/_vm/state/status.json`): every user of the Mac.
- The night measures the disk in the VM with `df -Pk /home` (`templates/egon-vm.sh` 147 to
  148): total and free in KiB. The daemons' roots lie below `/home`. A tenth is `VM_LOW_SHARE`
  (`vmLow`, `core/vm.ts` 142).
- `test/live/docker-agent-check.sh`, A4, runs `docker run --rm alpine` without a bind mount and
  looks for `/Users`, `/var/egon` and `/Volumes` in the container: a container sees its image's
  files there whatever the VM mounts, so A4 passes on a VM with a mount too.
- Lima's mount types are `reverse-sshfs`, `9p` and `virtiofs` (lima-vm.io, "Filesystem mounts");
  in the VM they show as the filesystem types `fuse.sshfs`, `9p` and `virtiofs`. Not checked
  live: that a container of a rootless daemon with the VM's `/` bound read-only lists the VM's
  mounts below it in its `/proc/mounts`. Docker binds recursively by default (Docker Docs, "Bind
  mounts").
- The core's doctor decides whether an autonomous daemon loads (ADR-010, the table of `egon host`: `install` and
  `start` load it only once it passes). An error here keeps the daemon out; a warning does not.
- Tests: `test/doctor.test.ts` 150 to 185 calls `testEnvChecks` with a throwaway host root, a
  file as the socket, a script `docker` on the PATH and a written `status.json`; `ctx.runShell`
  can be replaced (`test/agent.test.ts` 91).

## Scope

- `vmChecks` in `core/doctor.ts`: the question to launchd, the one container that reads the
  mounts and the disk, and the night's report as the fallback for the disk.
- What parses the two answers, where the builder puts it (`core/vm.ts` has the night's report).
- `test/live/docker-agent-check.sh`, A4: the check doctor now does, so the script proves what
  its line says.
- ADR-010 §2.12, where it says what doctor checks.

## Out of scope

- A sudo rule, a service or a socket that lets the core ask `limactl`: not added. See the
  review record.
- `egon doctor --autonomous` in a person's checkout, `egon host list` and the run's notice of
  the night (`vmNews`): unchanged.
- The nightly prune and its report: unchanged; the prune still decides by its own measurement.
- Changing a VM that has a mount: doctor names it, a person acts.
- An attended project's Docker.

## Requirements

### R1: doctor checks the project's Docker

Spec: agent/docker-vm, changed

`egon doctor` in an autonomous project with `local` reports, under the test stages:

| What it finds                                                  | Level   | What it says                                                                          |
| -------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------- |
| no `instance` in the profile                                   | ok      | `up` runs as a plain process, without Docker                                          |
| launchd does not have the VM's service                         | error   | how to load it, and `egon host install --yes` for a VM never set up                   |
| launchd has the service, and it is not running                 | error   | its state as launchd names it, and the command that starts it                         |
| the service runs, and the project's socket is not there        | error   | the VM still starts, or the project is not set up in it; `egon host install --yes`    |
| the daemon does not answer the agent                           | error   | Docker's last line; `egon host install --yes` sets it up again                        |
| the daemon answers the agent                                   | ok      | the Docker version and the instance's CPUs, memory and disk                           |
| the VM mounts a file of the Mac                                | error   | each mount point with its type; the VM was changed outside egon, and how to go on     |
| the VM mounts no file of the Mac                               | ok      | so, in one line together with the free share                                          |
| now less than a tenth of the disk free                         | warning | the free share now; a larger `instance.disk`, then install                            |
| the VM could not be asked                                      | warning | the first line of why; the mounts are not checked, the disk is the last report's      |
| not asked, the last report: less than a tenth of the disk free | warning | the free share, when the prune ran and how many hours ago                             |
| not asked, and no report or none with the disk                 | ok      | the free space is not known                                                           |
| the last report: the prune failed for this project             | warning | the failed steps, and the log that has the output                                     |
| no night's report yet                                          | ok      | the nightly prune has not run yet                                                     |

It asks launchd for the service `works.egon.vm` with `launchctl print`, as the user doctor runs
as, without sudo. An end other than 0 means launchd does not have the service. A state other
than `running` is an error; where the answer names no state, doctor reports nothing for the
service and goes on to the socket. The service's errors end the Docker checks there, and so does
a missing socket or a daemon that does not answer.

It asks the VM once, as the agent, through the project's socket: one container of the image
`busybox`, without a network, removed when it ends, with the VM's root mounted read-only. The
container prints the mounts it sees and the total and free space of the filesystem below `/home`
of the VM, which the night measures too. A mount below the VM's root with the type `virtiofs`,
`9p` or `fuse.sshfs` is a file of the Mac. Less than a tenth free is the same threshold as the
night's. The VM could not be asked where the container does not end with 0 within a minute, or
its output names no mount of the VM's root or no two numbers for the disk; doctor never takes
such an answer as "no mount".

A failed prune of the last night is reported on its own, whatever the disk says.

#### R1.1: launchd does not have the service

- **WHEN** the profile has `instance` and `launchctl print system/works.egon.vm` ends with 113
- **THEN** `egon doctor` reports an error whose fix names
  `sudo launchctl bootstrap system /Library/LaunchDaemons/works.egon.vm.plist` and
  `egon host install --yes`, and asks Docker nothing

#### R1.2: The service is not running

- **WHEN** launchd answers for the service with a state other than `running`, and the
  project's socket is there
- **THEN** `egon doctor` reports an error that names the state and
  `sudo launchctl kickstart system/works.egon.vm`, and asks Docker nothing

#### R1.3: Running without the socket

- **WHEN** launchd says the service is running and the project's socket is not there
- **THEN** `egon doctor` reports an error that names the socket and `egon host install --yes`,
  and does not say that the VM is stopped

#### R1.4: launchd's answer names no state

- **WHEN** `launchctl print` ends with 0 and its output has no line with a state, and the
  daemon answers the agent
- **THEN** `egon doctor` reports no finding for the service and goes on with the daemon

#### R1.5: A mount of the Mac

- **WHEN** the container's output lists a mount of the type `virtiofs` at `/Users/someone`
  below the VM's root
- **THEN** `egon doctor` reports an error that names `/Users/someone` and `virtiofs`

#### R1.6: A disk that filled today

- **WHEN** the container reports 5 % of the disk free, and the last night's report says 40 %
- **THEN** `egon doctor` reports a warning with 5 %, which names a larger `instance.disk` and
  install, and no line with 40 %

#### R1.7: All well

- **WHEN** the service runs, the daemon answers the agent, the container lists no mount of the
  Mac and 40 % free, and the last report has nothing failed for this project
- **THEN** `egon doctor` reports no error and no warning for Docker, and one line says that the
  VM mounts no file of the Mac and has 40 % of its disk free

#### R1.8: The VM cannot be asked, and the report is low

- **WHEN** the container ends with 125 and "pull access denied", and a report written 30 hours
  ago says 5 % free
- **THEN** `egon doctor` reports no error; one warning has Docker's line and says that the
  mounts are not checked, and one names 5 %, the time of the prune and 30 hours

#### R1.9: An answer without the VM's root

- **WHEN** the container ends with 0 and its output lists no mount of the VM's root
- **THEN** `egon doctor` warns that the VM could not be asked, and does not say that it mounts
  no file of the Mac

#### R1.10: A failed prune beside a full disk

- **WHEN** the container reports 5 % free and the last report names a failed step for this
  project
- **THEN** `egon doctor` reports two warnings, one for each

### R2: The test stages and the project's tools are checked

Spec: maintenance/doctor, changed

Doctor says which test stages the profile names and with which commands, and checks what they
need:

- with the stage `local`, attended: which Docker endpoint the commands get, from the person's
  current Docker context;
- with the stage `local`, autonomous, and an instance in the profile: that launchd runs the
  service of egon's VM and that the project's own Docker daemon in it answers the agent (an
  error where one does not), that the VM mounts no file of the Mac (an error where it does), how
  much of the VM's disk is free now (a warning under a tenth; the last night's report with its
  age where the VM cannot be asked), and whether the last nightly prune failed for this project
  (a warning);
- with the stage `remote`: that every secret the profile names for `uat` is stored (an error per
  missing one, with the command that stores it);
- for a project with Bun's lockfile on the base: that `bun` is on the PATH (an error), and,
  attended, that the person's global Bun configuration holds no registry credential (a warning
  per line);
- for a project with local env files: that each can be read with the names the profile allows and
  is ignored by git (errors), and a warning for each cloud or registry credential the profile
  lets sessions use;
- attended, for a project that keeps a design: that the project's own Playwright and its browser
  are installed (a warning).

#### R2.1: A uat secret is not stored

- **WHEN** the profile names `TEST_PASSWORD` for `uat` on the stage `remote` and it is not stored
- **THEN** doctor reports an error that names `TEST_PASSWORD` and the command to store it

#### R2.2: No stages

- **WHEN** the profile names no test stage
- **THEN** doctor says so in one line, and checks no Docker

#### R2.3: An env file git does not ignore

- **WHEN** the profile names `.env` as a local env file and `.gitignore` does not cover it
- **THEN** doctor reports an error and says to add it through a pull request

### R3: Doctor only reads

Spec: maintenance/doctor, changed

`egon doctor` without `--fix` changes nothing on the machine, in the repository or on GitHub. It
may run inside a session of egon. In an autonomous project it fetches origin first, so that its
checks read what GitHub has now. One thing it leaves behind, in an autonomous project with an
instance: the image `busybox` in the project's own Docker daemon, pulled without a login when
the daemon does not have it, for the one container that reads the VM; the container itself is
gone when it ends.

#### R3.1: A missing worktree, only named

- **WHEN** an FR in progress has no worktree and a person runs `egon doctor`
- **THEN** the error names the FR and `egon doctor --fix`, and the worktree is still missing

#### R3.2: The container is removed

- **WHEN** doctor asks the VM of an autonomous project with an instance
- **THEN** it runs Docker once for it, as the agent, with `run --rm`, no network and the VM's
  root read-only, and starts nothing else in the daemon

### R4: The live check and the ADR say what doctor does

Spec: none

`test/live/docker-agent-check.sh`, A4, asks the VM as doctor does (the VM's root bound
read-only, the mounts by their type) and no longer looks for folders in a container without a
bind mount. ADR-010 §2.12 says that doctor asks launchd for the VM's service, checks the mounts
and reads the disk through the project's daemon, falling back to the night's report, and why it
does not ask `limactl`: nobody but the VM's owner may. No command tests this; the review decides
it by reading both against R1 to R3.

## Stop conditions

- Where the check cannot be built without a new sudo rule, a new file that `egon host install`
  writes, or a change to `templates/egon-vm.sh` or `templates/host-level`: stop, do not add it.

## Owner checklist

- Before the merge, on an autonomous Mac with a project that has `instance`, from the FR's
  branch: run the core's `egon doctor` (as `egon host install` runs it, as the core user) and
  see the line with the free share and "mounts no file of the Mac"; compare the share with
  `df -Pk /home` in the VM. This is the first live run of the container with the VM's root bound
  in a rootless daemon, and of `launchctl print` as the core user.
- Before the merge, on the same Mac: `sudo launchctl bootout system/works.egon.vm`, run doctor
  and see the error of R1.1; `sudo launchctl bootstrap system
  /Library/LaunchDaemons/works.egon.vm.plist` and see it pass once the VM is up.
- After the merge: `sudo bash test/live/docker-agent-check.sh <project>` once, for the new A4.

## Implementation notes

```metrics
duration_minutes: 56
fix_rounds: 2
tokens: 9332686
cost_usd: 10.27
session_seconds: 2118
stopped: 0
```

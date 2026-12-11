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
  - core/i18n.ts
  - templates/
  - test/
  - CLAUDE.md
  - README.md
  - docs/whats-next.md
new_dependencies: ["colima (Homebrew), on a Mac with an autonomous project that uses Docker"]
---

## Goal

An autonomous project whose `up` uses Docker runs its local tests on the Mac mini as it does
attended, while the agent reaches no file of the Mac and none of a person's Docker.

## Context

ADR-010 §2.12 (added 2026-12-11, open until checked live) is the measure: one Docker VM for egon
per Mac, a Colima profile `egon` that mounts nothing of the Mac; the agent users in a group that
may use its socket; never a person's Docker. ADR-004 §2.2: the stage `local`, no registry login.
ADR-010 §2.11: what `install` sets up as root has a level.

The open points of §2.12 come first, checked live on the Mac mini by a probe like
`test/live/host-probe.sh`: who owns and starts the VM under launchd without a login session,
where its socket lies so that the agents reach it while every home stays closed, that a container
sees no file of the Mac, and that two projects' runs with `docker compose -p egon-<id>` don't
collide. Colima is on the Mac mini already (`/etc/sudoers.d/colima`, CLAUDE.md).

## Scope

- The probe and its results in CLAUDE.md, before anything is built.
- `egon host install`: the VM, its launchd job, the group, the agents in it; the host level.
- `DOCKER_HOST` for the agent's sessions and profile commands; `DOCKER_CONFIG` stays egon's own.
- `egon doctor` and `egon host absent`.

## Out of scope

- A person's Docker, attended or not.
- Images that need a registry login (ADR-004 §2.2).

## Requirements

### R1: Checked live first

The probe answers each open point of ADR-010 §2.12 on the Mac mini, and CLAUDE.md records what it
found. Where a point fails, the FR stops (see Stop conditions).

#### R1.1: The probe's record

- **WHEN** the probe has run on the Mac mini
- **THEN** CLAUDE.md names, for each open point of §2.12, what was checked and what came out

### R2: install sets up the VM

`egon host install` sets up, once per Mac, the Colima profile `egon` without mounts and a launchd
job that keeps it running; a group whose members may use its socket; and every agent of a project
whose profile has `local` in `test_env` in that group. The host level goes up by one.

#### R2.1: The VM is there

- **WHEN** `egon host install --yes` ran for a project with `local`
- **THEN** the VM `egon` runs, its agent is in the group, and the VM has no mount

### R3: The agent's commands reach it

Sessions and profile commands of the agent get `DOCKER_HOST` at the VM's socket. `DOCKER_CONFIG`
stays egon's own, so no registry login is reachable.

#### R3.1: docker as the agent

- **WHEN** a profile command of the agent runs `docker info`
- **THEN** it answers from the VM `egon`

#### R3.2: No file of the Mac

- **WHEN** the agent runs a container that lists `/Users` and `/var/egon`
- **THEN** it finds neither

### R4: doctor and absent

`egon doctor`, autonomous, checks the VM, the socket as the agent and the missing mounts, each
with its fix. `egon host absent` removes the VM once no project of the Mac uses it.

#### R4.1: doctor finds a stopped VM

- **WHEN** the VM `egon` is stopped
- **THEN** `egon doctor` as the core reports an error that names it and how to start it

## Stop conditions

- The probe shows that a point of ADR-010 §2.12 does not hold (the VM can't run without a login
  session, the socket can't be reached with every home closed, a container sees a file of the
  Mac): stop and ask; §2.12 changes first.

## Owner checklist

- Before the merge: the probe's results read, and one autonomous run in the sandbox with
  `docker compose up --build` as `up`.

## Review record

- Decided with Boris on 2026-12-11 (ADR-010 §2.12): one VM for egon, not one per project; never the
  person's Docker; open until checked live.

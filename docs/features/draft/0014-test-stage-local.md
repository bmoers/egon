---
id: "0014"
title: The test stage local starts an instance of the worktree and runs uat against it before the push
origin: owner
depends_on: []
touches:
  - core/
  - templates/
  - skills/setup/SKILL.md
  - skills/build/SKILL.md
  - test/
  - CLAUDE.md
  - README.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A project with `local` in `test_env` gets every FR tested against a running instance of its
worktree before the push, attended and autonomous alike. A session tests the same way while it
builds, and egon cleans up after every instance, whatever happens.

## Context

ADR-004 §2.2 (changed 2026-12-11, and again the same day after an independent review) is the
measure: the stages `local` and `remote`, the contract of `up`, `uat` and `down`, `EGON_PORT`,
`EGON_INSTANCE`, `EGON_ENV_URL`, where `down` runs, the time limits, Docker under egon's own
`DOCKER_CONFIG`. ADR-003 has the profile, ADR-010 §2.6 the LaunchDaemon. `remote` and the secrets
of `uat` are FR 0015: the local `uat` gets no secret. Docker for the agent is FR 0016.

Today `core/profile.ts` refuses every `test_env` but `none` and the commands `up`, `down`,
`env_url` and `uat` (`TEST_ENV_COMMANDS`). `egon exec` (`core/commands/exec.ts`) runs a profile
command in the FR's worktree with its time limit and the env of ADR-002 §2.5. The process
wrapper (`core/wrap/proc.ts`) starts process groups, and the core ends them on SIGINT and
SIGTERM (`killAll`). The LaunchDaemon's plist is written in `core/host/install.ts`.

We build this by hand (Boris with Claude), not with a run of egon; the live checks below are
the first step. egon keeps no specs of itself (no `docs/specs`): the requirements carry no
`Spec:` line (ADR-011 §2.2).

## Scope

- The profile: `test_env` as `none` or a list; `commands.up`, `commands.down`, `commands.uat`;
  `env_url` gone. `remote`, `deploy_environment`, `deploy_url` and `uat_secrets` stay refused
  here, naming FR 0015.
- The cycle in the core: a free port, `EGON_INSTANCE`, `up` as a process group of its own, the
  wait, `uat`, the end of the group, `down`.
- `down` wherever an instance may be left: at the start of a run, after a session, before
  `finish` and `block`, on a signal.
- The cycle in the run after `verify`, and for a session through `egon exec uat`, with a Bash
  time limit that lets it finish.
- Docker under egon's own `DOCKER_CONFIG`: `DOCKER_HOST` and the CLI plugins, attended.
- The LaunchDaemon's `ExitTimeOut`, and the host level.
- `egon doctor`, `/egon:setup`, the skill `build`, `templates/egon.md`, README, What's next.

## Out of scope

- The stage `remote`, and the secrets of `uat`: FR 0015.
- Docker for the agent of an autonomous project: FR 0016. Until then an autonomous project's `up`
  runs without Docker.
- Design and `EGON_SHOTS`: FR 0017 and FR 0018.
- An instance whose worktree is gone, after a crash in the middle of `finish`: open in
  ADR-004 §2.2.
- A command that keeps an instance up for a person to look at: nobody needs to see it (Boris,
  2026-12-11).

## Requirements

### R1: The profile takes the stage local

`test_env` is `none` or a list of `local` and `remote`, in this order. With `local`, the profile
needs `commands.up` and `commands.uat`; `commands.down` is optional. `commands.env_url` is no
longer a command: the profile names it as gone. Until FR 0015, `remote`, `deploy_environment`,
`deploy_url` and `uat_secrets` are refused with a message that names it.

#### R1.1: A profile with local

- **WHEN** the profile has `test_env: [local]`, `commands.up` and `commands.uat`
- **THEN** reading it reports no problem

#### R1.2: up is missing

- **WHEN** the profile has `test_env: [local]` and no `commands.up`
- **THEN** reading it reports a problem that names `commands.up`

#### R1.3: env_url is gone

- **WHEN** the profile names `commands.env_url`
- **THEN** reading it reports a problem saying the URL now comes from the stage (ADR-004 §2.2)

#### R1.4: The order of the stages

- **WHEN** the profile has `test_env: [remote, local]`
- **THEN** reading it reports a problem that names the order `local`, `remote`

### R2: The cycle

The core picks a free port on `127.0.0.1` and starts `up` in the FR's worktree as a process group
of its own, with `EGON_PORT`, `EGON_INSTANCE` (`egon-<project>-<id>`, the project's name as in
ADR-010 §2.1), `EGON_FR` and `EGON_WORKTREE` in the env of ADR-002 §2.5. It waits until
`http://127.0.0.1:$EGON_PORT` answers with a status below 500, within `limits.command_minutes`.
An `up` that ends with 0 before that has detached, and the wait goes on; one that ends with
another code is red. Then the core runs `uat` with `EGON_ENV_URL`, under the same limit counted
anew, and with no secret. Then it ends the process group (TERM, then KILL after 10 seconds) and
runs `down`, always: after a red `uat`, an error, a time limit and a stop too. `up` has no
time limit of its own.

#### R2.1: Green

- **WHEN** `up` serves HTTP on `$EGON_PORT` and `uat` exits 0
- **THEN** the cycle is green, `uat` saw `EGON_ENV_URL=http://127.0.0.1:<port>`, `up` saw
  `EGON_INSTANCE=egon-<project>-<id>`, `down` ran, and no process of `up` is left

#### R2.2: The instance never answers

- **WHEN** nothing answers on `$EGON_PORT` within the limit
- **THEN** the cycle is red with the limit named and the end of `up`'s output, `uat` did not run,
  and `down` ran

#### R2.3: A 502 is no answer

- **WHEN** `$EGON_PORT` answers 502 first and 200 a moment later
- **THEN** `uat` starts only after the 200

#### R2.4: up ends with an error

- **WHEN** `up` exits with a code other than 0 before the instance answers
- **THEN** the cycle is red at once with the end of `up`'s output, `uat` did not run, and `down`
  ran

#### R2.5: up detaches

- **WHEN** `up` exits 0 and the instance answers afterwards
- **THEN** the cycle goes on with `uat`

#### R2.6: uat is red

- **WHEN** `uat` exits with a code other than 0
- **THEN** the cycle is red with the end of `uat`'s output, and `down` ran

### R3: down wherever an instance may be left

`down` is idempotent, and the core runs it more often than `up`: after every cycle; at the start
of a run for an FR that is open, before anything else is done with it; after every session of a
project with `local`; before `finish` and `block` remove the worktree. On SIGINT and SIGTERM the
core ends the group and runs `down` with a limit of 60 seconds before it ends itself. A red
`down` is a notice and never a fix round; the result of `uat` stands.

#### R3.1: After a crash

- **WHEN** a run starts and the run state has an open FR of a project with `local`
- **THEN** `down` runs in that FR's worktree before any session or command of the FR

#### R3.2: After a session

- **WHEN** a build session of a project with `local` ends, however it ended
- **THEN** `down` ran after it

#### R3.3: Ended from outside

- **WHEN** the run gets SIGTERM while `uat` runs
- **THEN** no process of `up` is left, and `down` ran before the run ended

#### R3.4: A red down

- **WHEN** `uat` exits 0 and `down` exits with a code other than 0
- **THEN** the cycle is green, and a notice names `down` and the end of its output

### R4: In the run

With `local` in `test_env`, the run runs the cycle after a green `verify` (ADR-004 §2.4 no. 3),
and again wherever `verify` runs again: after a fix round and after catching up with the base
(ADR-006 §2.1). Red is a finding for a fix round, as a red `verify` is: the brief holds at most
the last 200 lines of the output, marked as a quote. Green goes on to `finalize`.

#### R4.1: Red goes to a fix round

- **WHEN** the cycle is red in a run
- **THEN** the next build session's brief holds the end of `uat`'s output as a quote, and the
  round counts against `limits.fix_rounds`

#### R4.2: Green goes on

- **WHEN** the cycle is green in a run
- **THEN** the FR goes on to `finalize` and the review

### R5: A session runs the cycle

`egon exec uat` runs the whole cycle against the current worktree. `egon exec up` and
`egon exec down` are refused and name `egon exec uat`; in a project without `local`,
`egon exec uat` is refused too. With `local`, every session's env has `BASH_MAX_TIMEOUT_MS` for a
whole cycle, twice `limits.command_minutes` and five minutes, in milliseconds; it leaves
`BASH_DEFAULT_TIMEOUT_MS` alone. The skill `build` tells the
session to test against the instance with `egon exec uat` and to pass that as the command's
timeout: Claude Code stops a Bash command at two minutes by default and ten at most
(ADR-004 §2.2).

#### R5.1: exec uat

- **WHEN** a session runs `egon exec uat`
- **THEN** the cycle of R2 runs and its result is the command's exit code and output

#### R5.2: exec up is refused

- **WHEN** a session runs `egon exec up`
- **THEN** it is refused with a message that names `egon exec uat`

#### R5.3: No stage local

- **WHEN** a session runs `egon exec uat` and `test_env` is `[remote]`
- **THEN** it is refused with a message saying there is no instance before the push

#### R5.4: The session's time limit

- **WHEN** the core starts a session of a project with `local` and `limits.command_minutes: 30`
- **THEN** the session's env has `BASH_MAX_TIMEOUT_MS=3900000` and no `BASH_DEFAULT_TIMEOUT_MS`

### R6: Docker under egon's own DOCKER_CONFIG

Profile commands and sessions run with egon's own `DOCKER_CONFIG` (ADR-002 §2.5), where the
person's Docker context is missing. Attended and with `local`, the core reads the endpoint of
the person's current context once at the start of the run, in the person's own environment
(`docker context inspect`), and passes it as `DOCKER_HOST`. Without Docker or without a context
there is no `DOCKER_HOST`, and that is no error: `up` may need no Docker. egon's `config.json`
names the folders of the CLI plugins (`cliPluginsExtraDirs`), the person's and Homebrew's, so
`docker compose` is found. Autonomous, FR 0016 sets `DOCKER_HOST`.

#### R6.1: The person's endpoint

- **WHEN** the person's current context has the endpoint `unix:///tmp/d/docker.sock`
- **THEN** `up` sees `DOCKER_HOST=unix:///tmp/d/docker.sock`, and its `DOCKER_CONFIG` is still
  egon's own

#### R6.2: No Docker

- **WHEN** no `docker` is on the PATH
- **THEN** `up` has no `DOCKER_HOST`, and the cycle runs

### R7: The LaunchDaemon lets down finish

The LaunchDaemon of an autonomous project has `ExitTimeOut` 90: 10 seconds for the end of the
group, the 60 seconds `down` has on a signal, and 20 to spare (ADR-010 §2.6). The host level goes
up by one.

#### R7.1: The plist

- **WHEN** `egon host install` writes a project's LaunchDaemon
- **THEN** the plist has `ExitTimeOut` 90, and `templates/host-level` is one above the release
  before

### R8: doctor and setup

`egon doctor` shows the stages and checks their commands; attended and with `local` it shows the
Docker endpoint the commands get, or says there is none. `/egon:setup` asks for the stages and
proposes `up`, `uat` and `down` from the project (a compose file, the scripts): `up` with
`-p "$EGON_INSTANCE"` and the entry point mapped to loopback (`127.0.0.1:${EGON_PORT}:<port>`),
`down` with `-p "$EGON_INSTANCE" down -v --remove-orphans`. It says that `up` builds what it runs
into the image, without a bind mount of the worktree, that the local seed is small and comes
from the worktree (ADR-004 §2.8), and that an autonomous project runs `up` without Docker until
FR 0016. `templates/egon.md` names the new settings.

#### R8.1: doctor shows the stage

- **WHEN** `egon doctor` runs with `test_env: [local]`
- **THEN** its output names the stage `local` and the commands `up` and `uat`

## Stop conditions

- A requirement here contradicts ADR-004 §2.2: stop and name it; the ADR is changed first.
- A live check of the owner checklist comes out other than ADR-004 §2.2 assumes: stop and name
  it; the ADR is changed first.

## Owner checklist

- Before the merge, checked live and recorded in CLAUDE.md:
  - a session's `egon exec uat` that takes longer than ten minutes runs to its end with
    `BASH_MAX_TIMEOUT_MS` set and the timeout passed, and what Claude Code does at the limit
    without it;
  - `docker info` and `docker compose version` answer in a profile command under egon's
    `DOCKER_CONFIG`, with Docker Desktop and with Colima as the person's Docker.
- Before the merge: run the cycle once by hand in the sandbox with a small web app and
  `docker compose up --build` as `up`, attended.

## Review record

- Decided with Boris on 2026-12-11 (ADR-004 §2.2): both stages in one project, `up` kept running
  by the core, one port for the entry point, no registry login locally, `env_url` gone.
- An independent review on 2026-12-11, and what Boris decided on it:
  - The secrets of `uat` moved to FR 0015: only the core reads them, only for the remote `uat`.
    A first draft had them here, readable by the agent in `secrets/uat/`, against ADR-010 §2.3
    and `core/secret.ts`.
  - `EGON_INSTANCE` instead of `egon-$EGON_FR`: IDs are unique per repository, Docker is per Mac.
  - `down` at the start of a run, after a session, before `finish` and `block`, and on a signal
    with `ExitTimeOut`; the Bash time limit of a session; a status below 500 instead of any
    answer; an `up` that ends early.
  - `DOCKER_HOST` and the CLI plugins under egon's own `DOCKER_CONFIG`.
  - Loopback stays the proposal, unchecked by the core; nobody needs to look at the instance.
- On a second read the same day (Boris): 10 seconds from TERM to KILL, so `ExitTimeOut` 90 is
  10, 60 and 20 to spare; `BASH_MAX_TIMEOUT_MS` five minutes above twice the command limit, for
  `down`, and no `BASH_DEFAULT_TIMEOUT_MS`; an instance without a worktree named as open.
- `touches` names `CLAUDE.md`, which `core/fr.ts` reports as agent configuration: kept on purpose
  (Boris, 2026-12-11), since a person builds this FR and records the live checks there.

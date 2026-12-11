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
  - README.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A project with `local` in `test_env` gets every FR tested against a running instance of its
worktree before the push, attended and autonomous alike. A session tests the same way while it
builds, and egon cleans up after every instance, whatever happens.

## Context

ADR-004 §2.2 (changed 2026-12-11) is the measure: the stages `local` and `remote`, the contract
of `up`, `uat` and `down`, `EGON_PORT`, `EGON_FR`, `EGON_ENV_URL`, the secrets of `uat`.
ADR-003 has the profile, ADR-010 §2.3 the secrets of `uat` as files. `remote` is FR 0015, Docker
for the agent FR 0016.

Today `core/profile.ts` refuses every `test_env` but `none` and the commands `up`, `down`,
`env_url` and `uat` (`TEST_ENV_COMMANDS`). `egon exec` (`core/commands/exec.ts`) runs a profile
command in the FR's worktree with its time limit and the env of ADR-002 §2.5. The process
wrapper (`core/wrap/proc.ts`) starts process groups, and the core ends them on SIGINT and
SIGTERM (`killAll`).

egon keeps no specs of itself (no `docs/specs`): the requirements carry no `Spec:` line
(ADR-011 §2.2).

## Scope

- The profile: `test_env` as `none` or a list; `commands.up`, `commands.down`, `commands.uat`;
  `uat_secrets`; `env_url` gone. `remote` stays refused here, naming FR 0015.
- The cycle in the core: a free port, `up` as a process group of its own, the wait, `uat`, the
  end of the group, `down`.
- The cycle in the run after `verify`, and for a session through `egon exec uat`.
- The secrets of `uat`: `egon secret uat <NAME>`, `egon host secret uat <NAME>`,
  `secrets/uat/` of an autonomous project, the host level.
- `egon doctor`, `/egon:setup`, the skill `build`, `templates/egon.md`, README, What's next.

## Out of scope

- The stage `remote`: FR 0015.
- Docker for the agent of an autonomous project: FR 0016. Until then an autonomous project's `up`
  runs without Docker.
- Design and `EGON_SHOTS`: FR 0017 and FR 0018.

## Requirements

### R1: The profile takes the stage local

`test_env` is `none` or a list of `local` and `remote`, in this order. With `local`, the profile
needs `commands.up` and `commands.uat`; `commands.down` is optional. `uat_secrets` is a list of
names of environment variables. `commands.env_url` is no longer a command: the profile names it
as gone. Until FR 0015, `remote` is refused with a message that names it.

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
of its own, with `EGON_PORT`, `EGON_FR` and `EGON_WORKTREE` in the env of ADR-002 §2.5. It waits
until `http://127.0.0.1:$EGON_PORT` answers with any HTTP response, within
`limits.command_minutes`. Then it runs `uat` with `EGON_ENV_URL` and the secrets of `uat`. Then it
ends the process group (TERM, then KILL after a grace period) and runs `down`, always: after a
red `uat`, an error, a time limit and a stop too.

#### R2.1: Green

- **WHEN** `up` serves HTTP on `$EGON_PORT` and `uat` exits 0
- **THEN** the cycle is green, `uat` saw `EGON_ENV_URL=http://127.0.0.1:<port>`, `down` ran, and
  no process of `up` is left

#### R2.2: The instance never answers

- **WHEN** nothing answers on `$EGON_PORT` within the limit
- **THEN** the cycle is red with the limit named and the end of `up`'s output, `uat` did not run,
  and `down` ran

#### R2.3: uat is red

- **WHEN** `uat` exits with a code other than 0
- **THEN** the cycle is red with the end of `uat`'s output, and `down` ran

#### R2.4: Ended from outside

- **WHEN** the run gets SIGTERM while `uat` runs
- **THEN** no process of `up` is left, and `down` ran before the run ended

### R3: In the run

With `local` in `test_env`, the run runs the cycle after a green `verify` (ADR-004 §2.4 no. 3).
Red is a finding for a fix round, as a red `verify` is: the brief holds the end of the output.
Green goes on to `finalize`.

#### R3.1: Red goes to a fix round

- **WHEN** the cycle is red in a run
- **THEN** the next build session's brief holds the end of `uat`'s output, and the round counts
  against `limits.fix_rounds`

#### R3.2: Green goes on

- **WHEN** the cycle is green in a run
- **THEN** the FR goes on to `finalize` and the review

### R4: A session runs the cycle

`egon exec uat` runs the whole cycle against the current worktree. `egon exec up` and
`egon exec down` are refused and name `egon exec uat`. The skill `build` tells the session to
test against the instance with `egon exec uat`.

#### R4.1: exec uat

- **WHEN** a session runs `egon exec uat`
- **THEN** the cycle of R2 runs and its result is the command's exit code and output

#### R4.2: exec up is refused

- **WHEN** a session runs `egon exec up`
- **THEN** it is refused with a message that names `egon exec uat`

### R5: The secrets of uat

`egon secret uat <NAME>` stores a value from stdin in the Keychain; `egon host secret uat <NAME>`
stores it in `secrets/uat/<NAME>` of an autonomous project, owned by the core user, mode 0640 for
the project's group (ADR-010 §2.3). The core puts the values of `uat_secrets` into the env of
`uat` and of no other command. `egon doctor` names each one missing with the command that stores
it. `egon host install` makes `secrets/uat/`, and the host level goes up by one.

#### R5.1: Only uat sees them

- **WHEN** `uat_secrets` is `[TEST_PASSWORD]` and the value is stored
- **THEN** `uat` sees `TEST_PASSWORD`, and `up`, `down` and `verify` don't

#### R5.2: A missing secret

- **WHEN** `uat_secrets` names a secret that is not stored
- **THEN** `egon doctor` reports an error that names it and the command that stores it

#### R5.3: The agent reads them, autonomous

- **WHEN** `egon host install --yes` set up a project
- **THEN** `secrets/uat/` exists with mode 0750 for the project's group, and its files are
  readable by the agent and by no other user

### R6: doctor and setup

`egon doctor` shows the stages and checks their commands. `/egon:setup` asks for the stages,
proposes `up` and `uat` from the project (a compose file, the scripts), and says that an
autonomous project runs `up` without Docker until FR 0016. `templates/egon.md` names the new
settings.

#### R6.1: doctor shows the stage

- **WHEN** `egon doctor` runs with `test_env: [local]`
- **THEN** its output names the stage `local` and the commands `up` and `uat`

## Stop conditions

- A requirement here contradicts ADR-004 §2.2: stop and name it; the ADR is changed first.

## Owner checklist

- Before the merge: run the cycle once by hand in the sandbox with a small web app and
  `docker compose up --build` as `up`, attended.

## Review record

- Decided with Boris on 2026-12-11 (ADR-004 §2.2): both stages in one project, `up` kept running
  by the core, one port for the entry point, no registry login locally, `env_url` gone.

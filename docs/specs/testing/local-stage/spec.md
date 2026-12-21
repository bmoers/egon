# The test stage local

## Purpose

A project with `local` in `test_env` gets every FR tested against a running instance of its
working copy before anything is pushed. egon starts the instance with the project's command
`up`, runs the acceptance tests `uat` against it, and cleans up with `down`, whatever happens. A
build session tests the same way while it builds.

The instance is there for `uat`, not for a person to look at. egon knows no test framework and
no Docker: it knows the three commands of the profile, their exit codes, a port and a name. The
stage `remote`, which tests on a deployed test system after the push, is a capability of its
own. On an autonomous Mac the commands reach a Docker of the project's own; how that is set up
is not part of this capability.

## Requirements

### Requirement: The profile names the stage and its commands

`test_env` is `none` or a list of the stages `local` and `remote`, in this order, each at most
once. With `local`, the profile needs `commands.up` and `commands.uat`; `commands.down` is
optional. Without `local`, `commands.up` and `commands.down` are refused, and with `test_env:
none` so is `commands.uat`. `commands.env_url` is no longer a command: a value there is refused
with a message that the URL now comes from the stage; an empty one is ignored.

#### Scenario: A profile with local

- **WHEN** the profile has `test_env: [local]`, `commands.up` and `commands.uat`
- **THEN** reading it reports no problem

#### Scenario: up is missing

- **WHEN** the profile has `test_env: [local]` and no `commands.up`
- **THEN** reading it reports a problem that names `commands.up`

#### Scenario: up without the stage

- **WHEN** the profile has `test_env: none` and a `commands.up`
- **THEN** reading it reports a problem saying that `commands.up` needs `local` in `test_env`

#### Scenario: env_url is gone

- **WHEN** the profile has a value for `commands.env_url`
- **THEN** reading it reports a problem saying the URL of a test system now comes from its stage

#### Scenario: An empty env_url

- **WHEN** the profile has `env_url: ""` under `commands`
- **THEN** reading it reports no problem

#### Scenario: The order of the stages

- **WHEN** the profile has `test_env: [remote, local]`
- **THEN** reading it reports a problem that names the order `local`, `remote`

### Requirement: An instance has a port and a name of its own

For every cycle egon picks a port on `127.0.0.1` that is free at that moment and hands it to
the commands as `EGON_PORT`. It hands them `EGON_INSTANCE`, `egon-<project>-<id>`, the name for
what the instance starts, so that two FRs, or the same FR ID in two projects on one machine,
never share an instance. `<project>` is the name of the autonomous project; attended it is the
owner and name of the repository on GitHub, joined by `-`, in lower case; where origin is no
GitHub repository it is the name of the checkout's folder. The commands also get `EGON_FR` and
`EGON_WORKTREE`, as every profile command does. egon does not check where `up` binds.

#### Scenario: What up sees

- **WHEN** a cycle starts for FR 0014 of the repository `acme/shop`, attended
- **THEN** `up` sees `EGON_INSTANCE=egon-acme-shop-0014` and an `EGON_PORT` that was free on
  `127.0.0.1`

#### Scenario: The name stays, the port does not

- **WHEN** two cycles run for the same FR one after the other
- **THEN** both have the same `EGON_INSTANCE`, and each has a port picked anew

### Requirement: The cycle is up, wait, uat, end, down

egon starts `up` in the FR's working copy as a process group of its own and keeps it running;
`up` need not detach and has no time limit of its own. egon waits until
`http://127.0.0.1:$EGON_PORT` answers with a status below 500, within `limits.command_minutes`.
An `up` that ends with 0 before that has detached, and the wait goes on; one that ends with
another code makes the cycle red at once. Once the instance answers, egon runs `uat` with
`EGON_ENV_URL` set to that URL, under the same limit counted anew, and with no secret of `uat`.
Then it ends the group of `up` (TERM, and KILL after 10 seconds) and runs `down`, always: after
a red `uat`, an `up` that failed, and a wait that ran out too. A red cycle names where it went
red and carries the output that explains it: that of `up` when `up` failed or nothing answered,
that of `uat` when `uat` was red.

#### Scenario: Green

- **WHEN** `up` serves HTTP on `$EGON_PORT` and `uat` exits 0
- **THEN** the cycle is green, `uat` saw `EGON_ENV_URL=http://127.0.0.1:<port>`, `down` ran, and
  no process of `up` is left

#### Scenario: The instance never answers

- **WHEN** nothing answers on `$EGON_PORT` within the limit
- **THEN** the cycle is red, names the limit and `limits.command_minutes`, and carries the end
  of `up`'s output
- **AND** `uat` did not run, and `down` ran

#### Scenario: A 502 is no answer

- **WHEN** `$EGON_PORT` answers 502 first and 200 a moment later
- **THEN** `uat` starts only after the 200

#### Scenario: up ends with an error

- **WHEN** `up` exits with a code other than 0 before the instance answers
- **THEN** the cycle is red at once with `up`'s output, `uat` did not run, and `down` ran

#### Scenario: up detaches

- **WHEN** `up` exits 0 and the instance answers afterwards
- **THEN** the cycle goes on with `uat`, and what `up` left running in its group is ended after
  it

#### Scenario: uat is red

- **WHEN** `uat` exits with a code other than 0
- **THEN** the cycle is red with `uat`'s output, and `down` ran

#### Scenario: No down in the profile

- **WHEN** the profile has no `commands.down`
- **THEN** the cycle still ends the group of `up`, and no process of it is left

### Requirement: A red down never changes the result

`down` cleans up after the instance and is idempotent. Where it ends with another code than 0,
runs into its time limit or cannot run at all, that is a notice to the person ("down failed for
the local instance (…); the uat result stands", with the end of its output) and an entry in the
event log. It is never a finding and never a fix round, the result of `uat` stands, and the
step that `down` came before runs all the same. At the end of a cycle `down` has four minutes;
elsewhere it has `limits.command_minutes`.

#### Scenario: uat green, down red

- **WHEN** `uat` exits 0 and `down` exits with a code other than 0
- **THEN** the cycle is green, and a notice names `down` and how it ended

#### Scenario: down cannot run before a block

- **WHEN** an FR is blocked and its `down` cannot be run
- **THEN** a notice says so, and the FR is blocked all the same

### Requirement: The run tests every commit before the push

With `local` in `test_env`, a run runs the cycle after a green `verify` on exactly the commit
`verify` passed, and again for every new commit of the FR: after a fix round and after catching
up with the base. A commit whose cycle was green is not tested again. A red cycle is a finding
for a fix round, as a red `verify` is: the next build session's brief holds what went red and
at most the last 200 lines of the output, marked as a quote, and the round counts against
`limits.fix_rounds`. A green cycle goes on to the finalizing commit, the review and the push;
the finalizing commit, which egon makes itself, counts as tested.

#### Scenario: Red goes to a fix round

- **WHEN** the cycle is red in a run
- **THEN** the next build session's brief holds the end of the output as a quote under a title
  that names the stage local, and nothing was pushed for that commit

#### Scenario: Green goes on

- **WHEN** the cycle is green in a run
- **THEN** the FR goes on to finalize and the review, and the cycle does not run again for the
  finalizing commit

#### Scenario: After a fix round

- **WHEN** a fix round made a new commit and `verify` is green on it
- **THEN** the cycle runs again on that commit

#### Scenario: Without the stage

- **WHEN** `test_env` is `none` or `[remote]`
- **THEN** no cycle runs before the push

### Requirement: A session runs the same cycle with egon exec uat

`egon exec uat` runs the whole cycle against the working copy it is called in, as it is then:
`up`, the wait, `uat`, the end of the group, `down`. It prints at most the last 400 lines of
the output that explains the result, a line `uat: passed` or `uat: FAILED` with what happened
and the log, and a line for a red `down`. It ends with 0 when the cycle is green, with 1 when
it is red, and with 3 when `uat` ran into its time limit. A session never starts or stops an
instance on its own: `egon exec up` and `egon exec down` are refused and name `egon exec uat`,
and in a project without `local` `egon exec uat` is refused, since there is no instance before
the push. A session's own cycles are for the session: the run does not take their result and
runs the cycle itself afterwards. For an FR built in a conversation, `egon implement exec <id>
uat` runs the same cycle.

#### Scenario: exec uat

- **WHEN** a build session runs `egon exec uat` and the instance answers and `uat` exits 0
- **THEN** the output ends with a line that starts `uat: passed`, the exit code is 0, and `down`
  ran

#### Scenario: exec up is refused

- **WHEN** a session runs `egon exec up` or `egon exec down`
- **THEN** it is refused with a message saying that `egon exec uat` runs the whole cycle, and
  nothing ran

#### Scenario: No stage local

- **WHEN** a session runs `egon exec uat` and `test_env` has no `local`
- **THEN** it is refused with a message saying that without the stage there is no instance
  before the push

### Requirement: A session's Bash commands may last a whole cycle

Claude Code stops a Bash command after two minutes by default and after ten at most, and a
cycle with an image build takes longer. With `local`, egon gives every session
`BASH_MAX_TIMEOUT_MS` for a whole cycle: twice `limits.command_minutes`, for the wait and
`uat`, and five minutes more for the end of the group and `down`, in milliseconds. It does not
set `BASH_DEFAULT_TIMEOUT_MS`, so any other command keeps Claude Code's default. The build
session's brief lists `uat` among its profile commands and names the same value as "Timeout for
egon exec uat", and the build skill tells the session to pass it as the timeout of that one
call. A session of an FR also gets the FR's `EGON_INSTANCE` and, where there is one, its
`DOCKER_HOST`.

#### Scenario: The session's time limit

- **WHEN** egon starts a session of a project with `local` and `limits.command_minutes: 30`
- **THEN** the session's environment has `BASH_MAX_TIMEOUT_MS=3900000` and no
  `BASH_DEFAULT_TIMEOUT_MS`

#### Scenario: The brief

- **WHEN** egon writes the brief of a build session in a project with `local`
- **THEN** it has the line `Timeout for egon exec uat: <milliseconds> ms`, with the same value

#### Scenario: Without the stage

- **WHEN** egon starts a session of a project without `local`
- **THEN** it sets no `BASH_MAX_TIMEOUT_MS`, and the brief does not list `uat`

### Requirement: down runs wherever an instance may be left

egon runs `down` more often than `up`: after every cycle; once per run for every FR that is in
work when the run comes to it, before anything else is done with that FR; after every session
of an FR in a project with `local`, however the session ended; and before the FR's working copy
is removed, at the finish after a merge and before a block. These calls need the FR's working
copy: an FR without one gets no `down`. An FR that is complete, failed or blocked is not opened
for it.

#### Scenario: After a crash

- **WHEN** a run starts and an FR of a project with `local` is in work, with its working copy
  there
- **THEN** `down` runs in that working copy before any session or command of the FR

#### Scenario: Once per run

- **WHEN** the run comes back to the same FR later in the same run
- **THEN** that first `down` does not run a second time

#### Scenario: After a session

- **WHEN** a build or review session of the FR ends, with a status or without one
- **THEN** `down` ran after it

#### Scenario: Before the working copy goes

- **WHEN** the FR is finished after its merge, or blocked
- **THEN** `down` ran before the working copy was removed

### Requirement: A stop by a signal cleans up first

On SIGINT and SIGTERM egon starts nothing new, ends every process group it started, and, where
an instance may be up, says "stopping (<signal>); cleaning up first, at most 60 s" and runs the
instance's `down` before it ends itself, with a limit of 60 seconds for all such cleanups
together; what still runs then is killed. The `down` is prepared before `up` starts, so
stopping needs nothing new. This holds for the whole time a run works on an FR in work, not
only during a cycle. egon then ends with 130 after SIGINT and 143 after SIGTERM. A command or
session the signal ended counts as no result: no fix round, no failed session, nothing written
to the run state, and the next run takes the FR up where it was. A second SIGINT or SIGTERM
ends egon at once.

#### Scenario: Stopped while uat runs

- **WHEN** the run gets SIGTERM while `uat` runs
- **THEN** no process of `up` is left, `down` ran before the run ended, and the exit code is 143

#### Scenario: Nothing counted

- **WHEN** a run was stopped by SIGINT while its instance was up, and a new run starts
- **THEN** the FR has no fix round and no failed session from the stop, and the new run runs
  `down` and the cycle again

#### Scenario: A down that hangs

- **WHEN** `down` does not end within 60 seconds after the signal
- **THEN** it is killed, and egon ends

#### Scenario: Stopped while waiting for the instance

- **WHEN** egon is stopped while it waits for the instance to answer
- **THEN** the cycle has no result, neither green nor red

### Requirement: Attended, the commands reach the person's Docker

Profile commands and sessions run with a Docker configuration of egon's own, without the
person's registry logins and without their Docker context. Attended and with `local`, egon
reads the endpoint of the person's current Docker context once per run, in the person's own
environment, and hands it to `up`, `uat`, `down` and the sessions as `DOCKER_HOST`. Without
Docker, without a context, or with an endpoint that is no `unix`, `tcp`, `ssh` or `npipe`
address, there is no `DOCKER_HOST`, and that is no error: `up` may need no Docker. egon's own
Docker configuration names the folders of the CLI plugins, the person's and Homebrew's, so
`docker compose` is found. Base images come from public registries: an image only a login
reaches is not pulled locally.

#### Scenario: The person's endpoint

- **WHEN** the person's current context has the endpoint `unix:///tmp/d/docker.sock`
- **THEN** `up` sees `DOCKER_HOST=unix:///tmp/d/docker.sock`, and its `DOCKER_CONFIG` is egon's
  own

#### Scenario: No Docker

- **WHEN** no `docker` is on the PATH
- **THEN** `up` has no `DOCKER_HOST`, and the cycle runs

### Requirement: doctor shows the stage

`egon doctor` shows the stages of `test_env` with their commands: with `local`, `up`, `uat` and
`down`, or "no down". With `test_env: none` it says that there is no instance and no `uat`.
Attended and with `local` it shows the `DOCKER_HOST` the commands get, from the person's
current Docker context, or says that none was found and that this is fine for an `up` without
Docker.

#### Scenario: A project with local

- **WHEN** `egon doctor` runs with `test_env: [local]`
- **THEN** its output names the stage `local` and the commands `up` and `uat`

#### Scenario: No Docker context

- **WHEN** `egon doctor` runs attended with `test_env: [local]` and no Docker context is found
- **THEN** it says that the commands get no `DOCKER_HOST`, and reports no error for it

### Requirement: The setup proposes the commands

`/egon:setup` asks for the stages and, with `local`, proposes `up`, `uat` and `down` from what
the project has. With a compose file: `up` as `docker compose -p "$EGON_INSTANCE" up --build`
with the entry point mapped to loopback, `127.0.0.1:${EGON_PORT}:<port>`, and `down` as `docker
compose -p "$EGON_INSTANCE" down -v --remove-orphans`. It says that `up` builds what it runs
into the image, without a bind mount of the working copy.

#### Scenario: A project with a compose file

- **WHEN** a person chooses `local` in `/egon:setup` in a project with a compose file
- **THEN** the proposed `up` and `down` name the Compose project `$EGON_INSTANCE`, and the
  proposed port mapping starts with `127.0.0.1:${EGON_PORT}`

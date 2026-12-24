---
id: "0044"
title: an autonomous run says while it is busy
origin: owner
depends_on: []
touches:
  - core/tools.ts
  - core/run.ts
  - core/commands/run.ts
  - core/host/tools.ts
  - core/host/install.ts
  - core/host/absent.ts
  - templates/host-level
  - test/
  - docs/architecture/ADR-010-autonomous-operation.md
new_dependencies: []
build: { model: opus, effort: high }
ready_by: bmoers
---

## Goal

The run of an autonomous project says, in a place every user of the Mac can read, while it is
busy with an FR, and `egon host install` gives each project that place. Nothing reads it yet:
this is the first of two steps, and FR 0048 makes the night's update of the tools wait while a
project says so.

## Context

- What led to this. In a client project that runs autonomously (v0.49.0), on 2026-12-22, times
  in UTC: an FR was reserved at 02:27:56 and its build session started at 02:28:06. At 02:30:12
  the night's job ran `brew upgrade` for `git`, 2.56.1 to 2.98.0, and brew's cleanup removed the
  old version's folder at once. So a tool was replaced two minutes into a build session, the
  version it started on was taken away under it, and build, verify and review of one FR ran on
  different versions. An hour later the run failed at its first fetch with the new `git`; it is
  not shown that the update caused that.
- The owner decided on 2026-12-22 that the night's update waits while a project is busy. That
  takes two things: a run that says when it is busy, and a job that reads it. This FR is the
  first. The job cannot find it out by itself: it is one per Mac, runs as the owner of
  Homebrew's prefix, imports nothing but Node's own modules (`templates/egon-tools.mjs`, lines 3
  to 13), and a project's folder `/var/egon/<project>/` is root's and the project's group's with
  mode 0750 (`core/host/install.ts`, line 486; ADR-010 §2.1). So it cannot read the run's lock,
  which already holds the run's process ID and since when (`LockInfo` and `acquireLock`,
  `core/runstate.ts`, lines 12 to 70).
- The decision in the ADR stays as it is in this FR.
  `docs/architecture/ADR-010-autonomous-operation.md` §2.10 says "Nothing stops for it" (lines
  376 to 379), which stays true until FR 0048 makes the job wait and rewrites that bullet. This
  FR adds to the ADR only what the claim is and where it lies (R4).
- It serves `docs/mission-vision.md`, "Our mission": an FR becomes merged code "without a human
  having to step in along the way". An FR that fails in its middle because a tool changed under
  it needs a human.
- Who owns what beside the job (`toolsInstallItems`, `core/host/tools.ts`, lines 67 to 109): the
  folder `/var/egon/_tools` is root's, 0755 (line 75); the script in it is root's, 0755; the
  folder `state` with the reports is Homebrew's owner's, 0755 (line 85). `toolsLayout`
  (`core/tools.ts`, lines 31 to 46) names these paths for the core.
- How install makes such things: a folder with its owner and mode through `folder`
  (`core/host/install.ts`, lines 200 to 208: made where missing, owner and mode set again where
  it is there, then shown under `Kept`); a file as root, never through a link, with an owner,
  through `writeSafely` (`core/host/system.ts`, lines 204 to 216). The owner string of a
  project's core user is `core` in line 483. One thing per project in a folder of root's that
  all projects share exists already: the VM's record `projects/<project>.json`
  (`core/host/vm.ts`, lines 382 and 392 to 405), which `egon host absent` removes for its
  project (line 565). The Mac's last project takes the whole folder `_tools` with it
  (`toolsAbsentItems`, `core/host/tools.ts`, line 121; `core/host/absent.ts`, lines 54 to 55).
  Every item of a plan has a title of at most 48 characters, and an install with everything in
  place makes nothing (spec `terminal/form`, "A block is a title and its details" and the
  scenario "Nothing to make").
- The run's loop is `work` in `core/run.ts` (lines 358 to 694). A look is one pass of the loop
  that starts in line 476. It takes up work in two places: it drives each FR that is open
  (lines 584 to 597), and, with none open and one to take, it verifies the base (line 656),
  chooses (line 672) and reserves (line 678). It stops working in three ways. It pauses until
  the next look in `pause` (lines 381 to 390, where `setWatch` and `clearWatch` frame the
  sleep), which `settle` (lines 432 to 436) and the wait on a halt or a `Failed` FR (lines 392
  to 401) call. Inside an FR it waits for a person's answer in `awaitAnswer` (lines 1052 to
  1072), for up to `limits.answer_hours`. And it ends: by a result or an error (`runQueue`,
  lines 251 to 290), or by a signal, where no `finally` runs and the cleanup of
  `core/commands/run.ts` (lines 66 to 69) removes the watch and the lock before the process
  exits (`core/shutdown.ts`, lines 59 to 69). At its start `work` clears what an earlier run
  left (`clearWatch`, line 369). The waits for CI (line 1227), for a deployment (line 1264),
  the merge (line 1275) and `post_merge` (`afterMerge`, line 1798) are the run's own work, not
  a wait for a person. All of the tools' part of the run is autonomous only
  (`if (autonomous && deps.tools)`, line 517), and a run knows its project's name from where
  its repository lies (`hostProject`, `core/agent.ts`, lines 89 to 93).
- How a reader tells a live claim from a stale one, which is why the claim holds a process ID:
  the core asks with signal 0, and `EPERM` means that the process exists and belongs to someone
  else (`processAlive`, `core/runstate.ts`, lines 23 to 31). Checked on macOS 15.7.4 with Node
  24.19 on 2026-12-22, as a user who is not root: `process.kill(pid, 0)` throws `EPERM` for a
  live process of root, of a system account and of a user of an egon project, `ESRCH` for a
  process that is gone, and nothing for a process of the same user.
- The specs. The tools of an autonomous Mac have no spec yet, though the night's job, its
  report and the check of a new `claude` are built (ADR-010 §2.10; only
  `project/package-managers` has one requirement about `bun` in the night). This FR starts
  `maintenance/tool-updates` with what it adds; FR 0048 and FR 0045 add to it.
- The level. What install sets up as root has a level, 8 on the base when this FR was written
  (`templates/host-level`). `test/host-level.test.ts` holds a fingerprint of the texts install
  writes as root, with the level beside it (line 27), and compares both (lines 45 to 50). A
  folder and a file with their owners and modes are in none of these texts: "What it does not
  cover (users, folders and their modes) raises the level by hand" (ADR-010 §2.11, lines 408 to
  411). A Mac below the level of the release it runs is told so and nothing more: the daemon
  says it once over its channels and at every start (`core/run.ts`, line 380, and `behindOf` and
  `tellTools`, lines 706 to 743), every `egon host` command but `install` says it first
  (`core/commands/host.ts`, lines 114 to 115), and `egon update` names it as a step. No run and
  no command refuses for it.
- The tests there are: `test/autonomous.test.ts` runs the queue in a world laid out as install
  lays a project out, with `hostRoot` in a folder of the test (lines 35 to 47);
  `test/host.test.ts` runs install and absent against a stand-in for the system that records
  every `chown` (lines 552 to 555 and 958 to 968), and holds the level in the markers it
  expects (line 1040).
- FRs around this one. FR 0048 builds on this FR: the job waits while a claim counts, and the
  person hears of a night that upgraded nothing. FR 0045 builds on FR 0048: a new `git` is
  checked before egon goes on with it.
  `docs/features/draft/0040-the-night-reports-a-record-it-cannot-read.md` raises the same level
  for the VM's night; whichever is built later catches up with the base and raises again.

## Scope

- The run of an autonomous project sets and clears its claim (`core/run.ts`,
  `core/commands/run.ts`), in a file whose path the tools' layout names (`core/tools.ts`).
- `egon host install` makes the folder of the claims and the project's file, and
  `egon host absent` removes the project's file (`core/host/`).
- The host level goes up by one.
- ADR-010 §2.10: what the claim is and where it lies.
- The tests of all of it.

## Out of scope

- Reading the claim. In this FR no job, no command and no other run looks at it: the night's
  job upgrades as before, whatever a claim says. FR 0048 makes the job wait, reports a night it
  gave up, and changes the decision in ADR-010 §2.10.
- The job's script and its LaunchDaemon: neither changes here.
- An FR in work whose run is not running (ended unexpectedly, stopped by a person) or waits for
  a person's answer: it claims nothing.
- What a look does before it takes up an FR (the fetch, following a pin, the check of a new
  `claude`): not claimed.
- `egon doctor`, `egon status`, `egon host list` and the local page: they say nothing of the
  claim.
- The README and What's next: nothing a person sees changes before FR 0048.

## Approach

- The run says it itself: the claim is a file that the run's own process writes as the
  project's core user. No rule for sudo, no helper as root, and nothing in the project's run
  state that another user would have to read.
- No folder is writable by more than its owner: the folder of the claims is root's, and each
  project's file in it is that project's core user's. The run therefore writes its file in
  place, since it may not make or rename a file in root's folder, and an empty file is the
  state without a claim.
- The claim is what the run's lock already holds, a process ID and since when, so that a reader
  that is another user can tell a live claim from one a killed run left, without the core's
  help.

## New specs

### maintenance/tool-updates

An autonomous Mac runs egon on tools nobody updates by hand: Claude Code, git, Node and, for a
Bun project, Bun, all from Homebrew. This capability keeps them current without a person and
without surprising a run. A job of the night upgrades them as the owner of Homebrew, never as
root, and writes a report; each project's run says while it is busy with an FR, so that the
night's upgrades can wait for it, tells its person what the night did, and takes up no FR with a
new version of a tool it cannot work without until that version has passed a check.

It is for whoever runs an autonomous Mac: they hear how each night went, and act only where a
new major or a failure waits for them. `egon host` sets it up with the Mac's first project,
shows the last night and takes it away with the last project. What egon knows of Bun, and what
egon's Docker VM does in its own night, are other capabilities.

## Requirements

### R1: A run says while it is busy

Spec: maintenance/tool-updates, added

The run of an autonomous project keeps a claim where every user of the Mac can read it: the file
`busy/<project>` in the folder of the tools' job, `/var/egon/_tools/busy/<project>`. A claim is
one JSON object with the run's process ID as `pid` and the time the claim was set as `since`.
The run sets it by writing it into the file, and clears it by leaving the file empty.

The run sets the claim when a look takes up work: before it drives an FR that is open, and
before it verifies the base for a new one, so that choosing and reserving that FR are covered.
It clears the claim before it pauses until its next look, for as long as it waits for a person's
answer to a question, when it starts, and when it ends, whatever ends it: an end of its own, an
error, or a signal. Everything between counts as busy: the sessions, the project's commands, the
waits for CI and for a deployment, the merge and `post_merge`. So a run that only waits, with
nothing to take, with an FR that waits for an approval or is `Failed`, with the queue halted or
with a question open, leaves the file empty between its looks. A run that is killed cannot clear
its claim: such a claim names a process that is gone, by which a reader tells it from a live
one, and the next start clears it.

Where the file is not there or cannot be written, the run works as before: it does not fail, it
makes no file, and it sends no notice for it. An attended run claims nothing.

#### R1.1: During the work on an FR

- **WHEN** an autonomous run takes one FR from `ready/` to its merge
- **THEN** while `verify` runs on the base and while the build session runs, the project's file
  holds this process's ID as `pid` and a date as `since`, and when the run pauses with nothing
  left to take, the file is empty

#### R1.2: An open question

- **WHEN** the build session asks a question and the run waits for the answer
- **THEN** the file is empty while the run waits, and holds the claim again while the session
  goes on with the answer

#### R1.3: A run that only waits

- **WHEN** an FR waits for a person's approval and the run pauses until its next look
- **THEN** the file is empty during the pause

#### R1.4: An unexpected end

- **WHEN** the run ends with an error while it drives an FR
- **THEN** the file is empty afterwards

#### R1.5: A signal

- **WHEN** the cleanup the run registers for SIGINT and SIGTERM runs while the file holds this
  run's claim
- **THEN** the file is empty

#### R1.6: No file

- **WHEN** an autonomous run has an FR to build and the Mac has no folder `busy`
- **THEN** the FR is built and merged as before, no folder and no file are made, and no notice
  names the claim

### R2: egon host gives each project its claim file and takes it away

Spec: maintenance/tool-updates, added

`egon host install` makes the folder `busy` beside the job's script, root's, with mode 0755, and
in it the file of the project it runs for: empty, that project's core user's, with mode 0644, so
that only that project's run writes it and every user of the Mac reads it. A file that is there
keeps its content; its owner and mode are set again, and it is kept as install keeps a folder
that is there. Nothing install makes for this is writable by more than its owner. The plan names
the folder and the file as it names every thing it makes.

`egon host absent` of a project removes that project's file and leaves the folder and the other
projects' files; with the Mac's last project the folder goes with the job's.

#### R2.1: Install

- **WHEN** `egon host install --yes` runs for the project `o-r`
- **THEN** `_tools/busy` is a folder with mode 0755 whose owner install set to `root:wheel`, and
  `_tools/busy/o-r` is an empty file with mode 0644 whose owner install set to the project's
  core user

#### R2.2: A claim stays

- **WHEN** `egon host install --yes` runs again while the project's file holds a claim
- **THEN** the file holds the same claim afterwards, and it is among what install kept

#### R2.3: Absent of one of two

- **WHEN** `egon host absent --yes` runs for one of two projects of the Mac
- **THEN** that project's file is gone, and the folder `busy` and the other project's file are
  there

### R3: The level goes up for what install now makes

Spec: none

The level of what install sets up as root is one above the base's when this FR is built, in
`templates/host-level` and beside the fingerprint in `test/host-level.test.ts`. It is raised by
hand: the folder and the file are in none of the texts the fingerprint covers, and this FR
changes none of those texts, so the recorded sha256 stays the base's. A Mac set up before is
then told to run `egon host install --yes` once, by the rules that exist.

#### R3.1: The level

- **WHEN** the release's level is read from `templates/host-level`
- **THEN** it is one above the base's, and it is the level `test/host-level.test.ts` records
  beside the fingerprint of what install writes as root

### R4: The documents

Spec: none

ADR-010 §2.10 says, in its bullet "Its script is root's", what lies beside the script and the
reports since this FR: the folder of the claims, root's with mode 0755, and in it one file per
project that is that project's core user's with mode 0644, made by install and removed by
absent; what a claim holds (the run's process ID and since when); and when a run sets and clears
it, as R1 says. It names the date, 2026-12-22, and what the claim is for: a job that is not the
project's can tell whether the project is busy.

No other bullet changes: "Nothing stops for it" and "Not chosen" stay as they are, since nothing
reads the claim yet. The review decides this by reading the ADR against R1 and R2.

## Stop conditions

- The claim cannot be kept without a folder that more than one user can write, without a rule
  for sudo, or without a change to how a session or a profile command is started: stop and name
  it.
- `templates/egon-tools.mjs`, the job's LaunchDaemon or anything that reads the night's report
  would have to change: stop and name why. Nothing reads the claim in this FR.

## Owner checklist

- After the merge and the release: on each autonomous Mac, run `egon host install --yes` once in
  the checkout of each of its projects, after `egon update` there. It makes the folder and the
  project's file; until it ran, that project's run claims nothing and works as before.
- This install may wait for the release of FR 0048, which raises the level once more: one
  `egon host install --yes` per project then brings both. Until then the daemon and every
  `egon host` command say that the Mac is below the level, and nothing refuses for it.

## Implementation notes

```metrics
duration_minutes: 51
fix_rounds: 1
tokens: 5773105
cost_usd: 4.71
session_seconds: 1963
stopped: 0
```

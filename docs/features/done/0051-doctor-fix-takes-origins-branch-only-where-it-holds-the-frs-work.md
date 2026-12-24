---
id: "0051"
title: doctor --fix takes origin's branch for a missing worktree only where it holds the FR's work
origin: owner
depends_on: []
touches:
  - core/doctor.ts
  - core/frctx.ts
  - core/worktree.ts
  - test/doctor.test.ts
  - test/run.test.ts
  - docs/whats-next.md
new_dependencies: []
build: { model: sonnet, effort: high }
ready_by: bmoers
---

## Goal

Where an FR in progress has lost its worktree and its local branch, `egon doctor --fix`
recreates the worktree from origin's branch only where the run state shows no work of the FR
that this branch cannot be shown to hold. Otherwise it recreates nothing, says why, and names
the kept branch `fr/<id>-blocked-<n>` the work may be on, where there is one. The error of a
command that misses the worktree names `egon doctor --fix` only where that repair exists.

## Context

- `egon doctor` checks, for every FR that is `running`, `waiting_input` or `waiting_approval`,
  that its worktree is there (`IN_PROGRESS`, `core/doctor.ts`, line 937; the check, lines 799 to
  808). `worktreeTrouble` (lines 957 to 994) decides what is wrong and whether `--fix` can help:
  with the local branch `fr/<id>` it names that branch as the source, and with the local branch
  gone and `origin/fr/<id>` there it says "egon doctor --fix recreates it from origin/fr/<id>"
  (lines 979 to 993), whatever that branch holds. `repairRunState` (lines 1001 to 1025) then
  creates `fr/<id>` at origin's commit and the worktree on it (lines 1017 to 1019). The spec is
  `maintenance/doctor`, requirement "--fix recreates the missing worktree of an FR in progress",
  scenario "Only origin has the branch"; it came with FR 0012
  (`docs/features/done/0012-doctor-fix.md`).
- A command that needs the worktree and finds none ends in `openFr` with "FR <id> has no
  worktree at …" and, for every FR in progress, the step "Recreate it from fr/<id>: egon doctor
  --fix" (`core/frctx.ts`, lines 103 to 106), also where no such branch is left.
- Origin's branch equals the local one only right after a push. The core pushes `fr/<id>` in
  step 10, after a clean review (`core/run.ts`, lines 1209 to 1220); until then origin's branch
  is the reservation commit alone, and after a push it lacks whatever a later fix round built.
- How an FR in progress loses its local branch today: a block renames it to
  `fr/<id>-blocked-<n>` (`keepWork`, `core/steps/block.ts`, lines 85 to 88, with the next free
  number, lines 92 to 96, also where nothing was built), and does so before the steps that need
  the network (line 113, before lines 116 to 154). A block cut off in between leaves an FR that
  is `running`, without worktree and without `fr/<id>`. An FR of its own changes that order (FR
  0043); this FR does not depend on it: the run states that earlier releases left stay, and a
  person can delete a branch too.
- This happened in a client project that runs autonomously, on v0.49.0, on 2026-12-22. After
  the cut the FR was `running` with a finalized and a reviewed commit in its run state, its
  commits on `fr/<id>-blocked-1`, and `origin/fr/<id>` at the reservation commit. `egon doctor`
  offered the repair from `origin/fr/<id>`, and the run's error named `egon doctor --fix`. The
  person renamed the branch back by hand and ran `egon doctor --fix` after that.
- What follows a repair from a branch without the FR's commits: `verifyFr` reports "the branch
  has no commits" and a tests commit that is gone (`core/checks/commits.ts`, line 26;
  `core/checks/verify.ts`, lines 59 to 72). That is a fix round, a build session on a branch
  without the implementation, or, with the rounds used up, stop 7 at once, with evidence that
  names only the check (`core/run.ts`, lines 1109 to 1123 and 1624 to 1637). The work built
  before stays on `fr/<id>-blocked-<n>`, and nothing names it.
- What the run state knows of an FR's work (`core/state.ts`):
  - Four fields name commits of the branch, and the driver compares them with the worktree's
    head: `testsCommit`, `verified.sha`, `finalized.sha` and `reviewed.sha` (lines 244 to 257).
    `verifyFr` sets the first two, and only when it finds nothing (`core/checks/verify.ts`,
    lines 105 to 111); step 7 sets `verified` and `finalized` (`core/run.ts`, line 1165);
    `saveReview` sets `reviewed` (`core/review-result.ts`, line 12). `verified` carries the
    time, `at`.
  - A build session's record has its `kind` and, once it ended, `endedAt` (lines 57 to 64;
    `end`, `core/session-run.ts`, lines 254 to 265), whatever its outcome. What it committed
    comes to the core's worktree whatever its status says (lines 271 to 280; `takeWork`,
    `core/work.ts`, lines 127 to 144), and no field names that commit. So an FR that was built
    and never verified green names no commit at all, and a fix round's commits are named only
    once `verify` was green on them.
  - An FR built in a person's conversation has no build session (`core/run.ts`, lines 1101 to
    1104; ADR-012 §2.4, `docs/architecture/ADR-012-building-in-conversation.md`). Its hand-over
    is recorded as `conversation.handedIn`, with the round, the commit the clone and the
    worktree were both at, and the time (line 316; `handIn`, `core/steps/implement.ts`, lines
    152 to 160; `prepareWork`, `core/work.ts`, lines 79 to 94). It is written at the first
    hand-over of a round and kept for that round.
  - `commands[].sha` names the head a command ran on, which may be a commit of a session's
    clone that the session still rewrites; `dropped[].sha` names what the branch lost on
    purpose.
  - `reservation.sha` is the commit this instance reserved the FR with (line 227;
    `core/steps/reserve.ts`, line 112); the FR's branch starts at it. An FR that comes back
    from `blocked/` is reserved anew, with a new commit (ADR-005 §2.2; spec
    `instances/reservation`, "The reservation is a commit that names its instance"), so a kept
    branch of an earlier try does not descend from it. A run state of a release from before the
    reservation commit names none.
- Doctor reads origin's branches as the checkout knows them; it fetches origin first only in an
  autonomous project (`core/doctor.ts`, lines 188 to 190; spec `maintenance/doctor`, "Doctor
  only reads").
- The other requirements of `maintenance/doctor` this touches and leaves as they are: "--fix
  decides nothing for a person", "--fix says what it did, then checks again" (`fixed: …`,
  `not fixed: …` with the reason), "The run state is checked" (`egon doctor --fix` is the fix
  "where `--fix` can repair it"), and "Every check has a level, and every finding a way on".
  Doctor names a git command in a fix elsewhere too (line 777).
- `core/doctor.ts` imports `core/run.ts`, and `core/run.ts` imports `core/frctx.ts`; both
  `core/doctor.ts` and `core/frctx.ts` import `core/worktree.ts`, which imports neither.
- Tests: `test/doctor.test.ts`, "T1" to "T4" of `--fix`, on the helper `frInProgress` (lines
  831 to 928), which writes a run state without a reservation, a session or a named commit;
  `test/run.test.ts`, "T10 (FR 0012): an FR in progress whose worktree is gone: run names egon
  doctor --fix" (lines 343 to 356).
- The part of the goal this serves: `docs/mission-vision.md`, "Our mission": verified, merged
  code "without a human having to step in along the way". Where a human does step in, the
  repair egon names must not cost the work.

## Scope

- One rule for whether the missing worktree of an FR in progress can be recreated, and from
  which branch, used by doctor's check, by `--fix` and by `openFr`.
- What the finding and the `not fixed:` line say where it cannot, with the kept branch and the
  way on.
- What the error of `openFr` names.
- The tests in `test/doctor.test.ts` and `test/run.test.ts`.
- What's next, and the header comment of `core/doctor.ts`.

## Out of scope

- The order of a block and what a block that was cut off does at the next look: FRs of their
  own (0043, 0050).
- Renaming `fr/<id>-blocked-<n>` back, or choosing a branch for a person: never `--fix`'s.
- A new field in the run state for the commit a build session left: the rule reads the run
  state as it is.
- The agent's clone as a source for the worktree.
- A worktree on the wrong branch, a folder in the way, and the other repairs of `--fix`: as they
  are.
- Fetching origin before the check in attended operation.

## Approach

- **One function decides** whether a missing worktree can be recreated and from which branch,
  and why not. Doctor's check, `--fix` and `openFr` all use it, so the three cannot disagree. It
  must not import `core/run.ts` or `core/doctor.ts`.
- **The local branch is never judged.** It is the FR's branch, and there is no better one: a
  worktree is recreated from it as today.
- **The rule reads the run state as it is** (`core/state.ts` is not touched): the four commits,
  the hand-over of an FR built in conversation, the build sessions' `endedAt`, `verified.at`
  and `reservation.sha`.
- **"Contains" is git's ancestry:** the commit is the branch's head or an ancestor of it. A
  commit git does not know is not contained.
- **Where the rule cannot tell, it refuses:** a time that cannot be read counts as a build
  session that ended since the last verify. A refusal costs a person a decision; a wrong repair
  costs a build.
- The texts are doctor's own English, like those beside them. No new command and no new option.

## Requirements

### R1: --fix recreates the missing worktree of an FR in progress

Spec: maintenance/doctor, changed

`egon doctor --fix` recreates the missing worktree of every FR that is `running`, `waiting_input`
or `waiting_approval`, at the path its run state names and on `fr/<id>`: from the local branch,
or, where only origin has the branch, from origin's, creating the local branch at that commit. A
folder in the way that git does not list is removed first only when it holds nothing but macOS's
own files.

It takes origin's branch only where the run state shows no work of the FR that this branch
cannot be shown to hold. The run state shows work in two ways. It names commits: the FR's tests
commit, the commits the FR was last verified, finalized and reviewed on, and, for an FR built in
a person's conversation, the commit of the hand-over it records. And it records a build session
of the FR that ended after the FR was last verified, or that ended at all where the FR never
was: what such a session committed, no commit in the run state names. Origin's branch is taken
where it contains every one of those commits and no such session ended. An FR whose run state
shows no work, one that is only reserved or whose first build has not ended, is recreated from
origin's branch as it is.

Not repaired, and left as an error with the reason: a folder in the way with files of its own,
an FR with no branch here or on origin, a worktree on the wrong branch, and an FR whose local
branch is gone while its run state shows work that origin's branch cannot be shown to hold. For
the last, the reason says what that work is: a commit origin's branch lacks, by its first seven
characters, or else a build session that ended since the last verify. Where an FR is left without a
branch to recreate its worktree from, and a local branch `fr/<id>-blocked-<n>` descends from the
reservation the run state names and contains every commit it names, the reason names that
branch, the one with the highest number, as where the FR's work may be, and the fix names the
way on with it: `git branch -m fr/<id>-blocked-<n> fr/<id>`, then `egon doctor --fix`. In each
of these cases the fix says that a person decides which branch holds the FR's work. `--fix`
itself never renames a branch. `egon doctor` without `--fix` reports the same reason and the
same fix, and says of no worktree that `--fix` recreates it where `--fix` would not.

#### R1.1: From the local branch

- **WHEN** FR 0001 is `waiting_approval`, its worktree is gone and `fr/0001` exists locally
- **THEN** after `egon doctor --fix` git lists the worktree on `fr/0001`, and the checks report no
  error for FR 0001

#### R1.2: Only origin has the branch

- **WHEN** the local branch is gone too, origin has `fr/0001`, and the run state shows no work
  of the FR: it names no commit, and no build session ended
- **THEN** `--fix` creates `fr/0001` at origin's commit and the worktree on it

#### R1.3: A folder with a file of its own in the way

- **WHEN** a folder with `notes.txt` lies at the worktree's path
- **THEN** nothing changes, and the error names `notes.txt`

#### R1.4: No branch anywhere

- **WHEN** neither a local `fr/0001` nor origin's exists
- **THEN** nothing changes, and the error stays with the reason

#### R1.5: Origin's branch holds the work

- **WHEN** the local branch is gone, the run state names a reviewed commit that origin's
  `fr/0001` contains, and the last build session ended before the FR was last verified
- **THEN** `--fix` creates `fr/0001` at origin's commit and the worktree on it

#### R1.6: Origin has the reservation alone, and the work is on a kept branch

- **WHEN** the run state of FR 0001 names its reservation and a finalized commit, the local
  `fr/0001` is gone, origin's `fr/0001` is at the reservation commit, and `fr/0001-blocked-1`
  descends from the reservation and contains the finalized commit
- **THEN** `egon doctor --fix` creates neither a branch nor a worktree, and prints a line
  `not fixed: FR 0001: …` that names the first seven characters of the finalized commit and
  `fr/0001-blocked-1`
- **AND** the checks after it report an error for FR 0001 whose fix names
  `git branch -m fr/0001-blocked-1 fr/0001`, and the branch `fr/0001-blocked-1` is still there
- **AND** `egon doctor` without `--fix` reports the same error and nowhere says that `--fix`
  recreates the worktree

#### R1.7: Built, and never verified

- **WHEN** the run state of FR 0001 names its reservation and none of the commits, a build
  session of the FR has ended, the local `fr/0001` is gone, origin's `fr/0001` is at the
  reservation commit, and `fr/0001-blocked-1` descends from the reservation
- **THEN** `--fix` creates neither a branch nor a worktree, and the line `not fixed: FR 0001: …`
  says that a build session ended without a verify after it, and names `fr/0001-blocked-1`

#### R1.8: A fix round after the push

- **WHEN** the run state names a reviewed commit that origin's `fr/0001` contains, a build
  session of the FR ended after the FR was last verified, and the local `fr/0001` is gone
- **THEN** `--fix` creates neither a branch nor a worktree, and the reason says that a build
  session ended since the last verify

#### R1.9: A kept branch of an earlier try

- **WHEN** the run state of FR 0001 names its reservation, a build session of the FR has ended,
  the local `fr/0001` is gone, origin's `fr/0001` is at the reservation commit, and a branch
  `fr/0001-blocked-1` exists that does not descend from that reservation
- **THEN** `--fix` creates neither a branch nor a worktree, the reason names no branch
  `fr/0001-blocked-<n>`, and the fix says that a person decides

#### R1.10: A hand-over that origin lacks

- **WHEN** FR 0001 is built in a person's conversation, its run state records a hand-over at a
  commit that origin's `fr/0001` does not contain, and the local `fr/0001` is gone
- **THEN** `--fix` creates neither a branch nor a worktree, and the reason names the first seven
  characters of that commit

### R2: A missing worktree is reported with the repair that exists

Spec: maintenance/doctor, added

A command that needs the worktree of an FR and finds none ends with an error that says so. For
an FR in progress the error names `egon doctor --fix` only where `--fix` would recreate the
worktree, by the rule it goes by; where it would not, the error names `egon doctor`, which
reports why and how to go on. For an FR that is not in progress the error names neither.

#### R2.1: The repair exists

- **WHEN** the worktree of FR 0001, which waits for an approval, is gone, its local branch
  `fr/0001` is there, and `egon run` starts
- **THEN** the run ends with "FR 0001 has no worktree at …" and a step that names
  `egon doctor --fix`

#### R2.2: The repair does not exist

- **WHEN** the worktree and the local branch of FR 0001, which is in progress, are gone, the run
  state names a finalized commit, origin's `fr/0001` is at the reservation commit, and
  `egon run` starts
- **THEN** the run ends with "FR 0001 has no worktree at …" and a step that names `egon doctor`,
  and the error nowhere names `egon doctor --fix`

### R3: The documents

Spec: none

What's next says, where it describes the repairs, that `egon doctor --fix` takes origin's
branch for a missing worktree only where the run state shows no work that branch lacks, and
names a kept branch instead of deciding. The header comment of `core/doctor.ts` says the same of
what `--fix` repairs. The review decides this by reading them against R1 and R2.

## Stop conditions

- The rule cannot be decided from the run state as it is and would need a new field
  (`core/state.ts`): stop and name what is missing.
- Another requirement of the spec `maintenance/doctor` than the one R1 changes would have to
  change: stop and name it.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 24
fix_rounds: 0
tokens: 4227673
cost_usd: 1.98
session_seconds: 1114
stopped: 0
```

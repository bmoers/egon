---
id: "0050"
title: A block that was cut off takes up what its earlier try left
origin: owner
depends_on: ["0043"]
touches:
  - core/steps/block.ts
  - core/run.ts
  - core/state.ts
  - core/commands/resume.ts
  - core/commands/github.ts
  - test/block.test.ts
  - test/run.test.ts
  - test/run-ci.test.ts
  - test/run-release.test.ts
  - test/helpers/
  - docs/architecture/ADR-005-stop-conditions.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: high }
ready_by: bmoers
---

## Goal

An FR whose block was cut off after its first try had left something under the name of the
blocking branch (a worktree or local branch `fr/<id>-block`, a pushed branch, an open pull
request) is blocked by the run's next look all the same: the try takes up what is egon's own,
and the FR ends with one blocking pull request. A branch of that name that is not egon's own
stays for a person.

## Context

- This FR builds on FR 0043 (`0043-a-block-puts-the-frs-work-away-last.md`, in
  `docs/features/done/` once it is built). What that FR gives:
  - The order: a block first does what can fail for a reason outside egon (fetch, the branch
    `fr/<id>-block` with its commit, push, the blocking pull request, the run state) and touches
    the FR's own only once the run state says `blocked`; from then on putting the FR's own away
    is finished at a later look where it was cut off.
  - The record: `block()` writes the stop it carries out into the FR's run state before
    anything changes (`stopping`: condition, evidence, what it takes, since when), and the
    record goes when the run state says `blocked`.
  - The carrying out: the next look carries a recorded stop out after its looks at the FR's
    pull request and its reservation, before anything of the FR is built, checked, reviewed or
    asked again.
  - The leftovers: a block takes up nothing an earlier try left; what it meets ends it with an
    error, and a person removes it (R3 there, "What a block does not take up of an earlier try
    is left to a person").
  Line numbers below are those of the base before FR 0043, which changes
  `core/steps/block.ts`, `core/state.ts` and parts of `core/run.ts`.
- What a later try of a block still does with what a try before left, until this FR is built.
  Each of these ends the try with an error, and the run with an unexpected end (`core/run.ts`,
  lines 278 to 288), which an autonomous run says once and then once a day (`failureRecord`,
  lines 303 to 320):
  - A folder at `.egon/worktrees/<id>-block`: refused with "the worktree <path> already exists"
    (`core/steps/block.ts`, line 119), at every try until a person removes it.
  - A local branch `fr/<id>-block` without that folder: not refused; `git worktree add -B` moves
    it to `origin/<base>` (line 120).
  - A branch `fr/<id>-block` on origin: the new commit is pushed without force, git refuses it
    where it does not descend from the one on origin, and the try ends with "push of
    fr/<id>-block failed: …" (lines 126 to 132), until a person deletes the branch on origin.
  - An open pull request from that branch, where the push went through: GitHub answers 422, and
    the try ends with "GitHub POST …/pulls: HTTP 422 …" (line 133; `core/github/client.ts`,
    lines 126 to 130).
  A try leaves the folder from line 120 on, the branch on origin from the push on, and the pull
  request from line 133 on, until the run state is written (lines 141 to 154). So a block cut
  off later than its fetch leaves an FR that stays `running` with its recorded stop: every look
  ends at the folder, without a session and without a question (FR 0043, R3), until a person
  removes the folder and deletes the pushed branch.
- What a block that is carried out again can build on: `publish` takes over a pull request that
  exists for its branch (`core/steps/publish.ts`, lines 76 to 85), and `openPull` finds one
  (`core/steps/propose.ts`, lines 29 to 32); `removeWorktree` returns the changes that keep a
  worktree (`core/worktree.ts`, lines 59 to 82).
- What a blocking commit holds: the FR's file moved from `ready/` to `blocked/`, with
  `## Blocked` appended, and nothing else (`core/steps/block.ts`, lines 121 to 124); the merge
  gate refuses a blocking pull request that changes anything besides (`test/block.test.ts`,
  "the gate refuses a blocking PR that changes anything besides the FR"). The local branch
  `fr/<id>-block` is egon's own: `block()` resets it with `-B` (line 120), where a proposal's
  branch is never reset (`core/steps/propose.ts`, line 39).
- What the core keeps of a blocking pull request once the FR is blocked: its number, the commit,
  the branch and the worktree (`BlockState`, `core/steps/block.ts`, lines 160 to 167);
  `driveBlock` waits for the checks of that commit and merges with it as the head
  (`core/run.ts`, lines 1780 to 1787), and `dropBlockBranch` removes the worktree and the
  branch, here and on origin, when the pull request is merged or was closed by a person
  (`core/steps/block.ts`, lines 202 to 209).
- `block()` has three callers: `stopFr` (`core/run.ts`, lines 1741 to 1761), `egon resume <id>
  --block` (`decideClosed`, `core/commands/resume.ts`, line 176: stop 12 after a closed pull
  request, lines 171 to 175, or the stop the FR had after a closed blocking pull request, lines
  166 to 170) and `egon block` (`core/commands/github.ts`, line 124).
- What stays as it is: the push is never forced (`core/steps/block.ts`, line 126); a blocking
  state (`block.json`) is what tells the driver that an FR is blocked (`core/run.ts`, lines 855,
  964 and 980 to 981); the reservation `fr/<id>` stays on origin until the blocking pull request
  is merged (spec `instances/reservation`, "A block keeps the reservation until it is merged");
  a merged or closed pull request decides before anything local (spec `review/fix-rounds`, "An
  FR whose pull request a person closed waits for their decision").
- Tests: `test/block.test.ts` (`block` and `finishBlock`, with a local origin and the fake
  GitHub), `test/run.test.ts` and `test/run-ci.test.ts` (stops in a run, with the scenarios of
  FR 0043). The fake GitHub fails a call a test chooses (`failOn`,
  `test/helpers/fake-github.ts`) and answers 422 to a second pull request from one branch;
  origin is a local repository a test can take away or prepare.
- The part of the goal this serves: `docs/mission-vision.md`, "Our mission": egon "reports only
  when a stop condition applies". A stop it cannot carry out to its end without a person at the
  machine is a run that stands still.

## Scope

- In `core/steps/block.ts`: each step of a block takes up what an earlier try of the same stop
  left; a leftover that is not egon's own ends the block with an error that names it.
- In `core/state.ts`: the record of the stop gets the blocking commit.
- In `core/run.ts`, `core/commands/resume.ts` and `core/commands/github.ts`: only what follows
  from a changed shape of the block's functions; what the driver and these commands decide
  stays.
- The tests: those of this FR, and the tests of FR 0043's R3, which R2 here replaces: the
  folder and the pushed branch of a try before no longer end the block (R1.3, R1.5).
- ADR-005 §2.2 and What's next.

## Out of scope

- The order of a block, the record of its stop and its carrying out at the next look, and
  putting the FR's own away once the run state says `blocked`: FR 0043. They stay as they are.
- `egon doctor --fix` and the error of a command that misses an FR's worktree: FR 0051.
- `egon resume <id> --rebuild` and `--block`, `egon block`, and an FR that is let go
  (`releaseFr`): what they decide and refuse stays. An FR that is let go while its block was cut
  off keeps what that try left under the name `fr/<id>-block`; a later block of the same FR
  meets it by the rules of R1 and R2.
- What a person changes on GitHub between two tries of a block (merging or closing the blocking
  pull request by hand): the rules for a merged and a closed pull request hold as they are.
- A blocking pull request whose head is behind a base that moved: judged by the merge gate as
  today.
- The time limits of git's calls, and the wording of an error that a limit ends.
- The reservation, the merge gate of a blocking pull request, `egon cleanup` and the channels.

## Approach

- **The record of FR 0043 gets the blocking commit:** `stopping` holds it from the moment the
  commit is made, before the push.
- **A call of `block()` with the stop that is recorded takes the earlier try up.** A call with
  another stop (another condition, evidence or way on: a person's `--block` or `egon block` for
  an FR whose block was cut off) replaces the record, as FR 0043 has it, and without its commit:
  nothing on origin counts as that block's own. An FR without run state has no record: every
  leftover on origin is for a person, as today.
- **Its own earlier try is known by the noted commit alone.** Never by the branch's name, a
  commit's message or author, a local branch, or a pull request's title: each of them a person
  or another tool can produce.
- **No force push, and no branch deleted on origin** while a block is carried out.
  `dropBlockBranch` keeps deleting the branch of a blocking pull request that was merged, or
  that a person closed, as today.
- **`block.json` is written before `state.json` says `blocked`,** and the record goes in that
  write of `state.json`. A look that finds a recorded stop carries it out, also where a blocking
  state lies beside it: then the last write was cut, and the block takes its own pull request
  up.
- **The order of FR 0043 stays:** nothing of the FR's own is touched before the run state says
  `blocked`. Taking a step's result up instead of doing the step again changes no order.
- **A cut in a test** is a step that fails (the fake GitHub's `failOn`, an origin that is away,
  a push origin refuses) or the state such a cut leaves, built by the test. No test ends a
  process.
- No new command, status, kind of notice or text of a channel. The errors are the core's own
  English, like those beside them.

## Requirements

### R1: A block that was cut off is taken up where it stopped

Spec: stops/blocking, added

A block that was cut off is carried out again from its start, and each step takes up what the
try before left, so that the FR ends with one blocking pull request and nothing is done twice:

- A worktree of the blocking branch and a local branch `fr/<id>-block` that the try before left
  are egon's own and are made anew. The worktree is removed for that where its only uncommitted
  changes are the FR's own file, leaving `ready/` or arriving in `blocked/`: a commit the try
  before did not finish.
- Before it pushes, egon notes the blocking commit in the run state, with the recorded stop.
  That commit is how egon knows its own earlier try: where origin has `fr/<id>-block` at exactly
  that commit, nothing is pushed, and that commit stays the head of the blocking pull request,
  also where the base has moved since. Where origin has no such branch, the blocking commit is
  made anew from the base as it is then.
- Where an open pull request from that branch exists, it is the blocking pull request, and no
  second one is opened.

#### R1.1: Cut off before the push

- **WHEN** the try before left the worktree of the blocking branch with its commit and nothing
  on origin, and the base got a commit since
- **THEN** the next try blocks the FR, `fr/0001-block` on origin is one commit ahead of the base
  as it is now, and there is one blocking pull request

#### R1.2: A commit that was not finished

- **WHEN** the worktree the try before left holds the FR's file moved to `blocked/`, staged and
  not committed
- **THEN** the next try blocks the FR, and there is one blocking pull request

#### R1.3: Pushed, no pull request yet

- **WHEN** the try before pushed `fr/0001-block` and was cut off before the pull request was
  opened, and the base got a commit since
- **THEN** the next try leaves `fr/0001-block` on origin at the commit it was at, opens the
  blocking pull request with that commit as its head, and there is one blocking pull request

#### R1.4: The pull request is open already

- **WHEN** an open pull request from `fr/0001-block` exists, the branch is at the commit the run
  state notes, and the run state does not say `blocked` yet
- **THEN** the next try opens no pull request, and the run state names that pull request as the
  blocking one

#### R1.5: In a run, after a session's stop

- **WHEN** a build session ended with stop condition 4, and the block was cut off after the
  worktree of the blocking branch was made
- **THEN** at the next run no session starts and no question goes out, the FR is blocked with
  stop condition 4, and there is one blocking pull request

### R2: What a block does not take up of an earlier try is left to a person

Spec: stops/blocking, changed

A block takes up what is egon's own of an earlier try, and nothing else. egon never pushes over
a branch `fr/<id>-block` on origin, and never takes one as its own by its name: where origin has
that branch at a commit the FR's run state does not note as this block's, the block ends with an
error that names the branch and says that a person needs to look at it and remove it. A worktree
of the blocking branch that holds an uncommitted change other than the FR's own file stays as it
is, and the error names up to ten of its files. A person removes what was left. Because the
stop is recorded, nothing of the FR runs before such an end: no session starts, no check runs
and nothing is asked. Nothing is pushed and no pull request is opened, the FR's own stays as it
was, the stop stays recorded, and every later look ends the same way until the leftover is gone;
the look after that blocks the FR.

#### R2.1: A branch of that name from elsewhere

- **WHEN** origin has `fr/0001-block` at a commit the run state of FR 0001 does not note, and
  FR 0001 is blocked
- **THEN** the block ends with an error that names `fr/0001-block`, the branch on origin is at
  the commit it was at, and no pull request was opened
- **AND** the run state is not `blocked` and still holds the stop, and the FR's worktree and its
  local branch `fr/0001` are as before

#### R2.2: After a person removed it

- **WHEN** a person deleted that branch on origin, and the run looks at FR 0001 again
- **THEN** no session starts, and the FR is blocked with the recorded stop

#### R2.3: Someone's file in the worktree

- **WHEN** the worktree of the blocking branch that the try before left holds an untracked
  `notes.txt`
- **THEN** the block ends with an error that names `notes.txt`, the file is still there, and
  nothing was pushed

### R3: The documents

Spec: none

ADR-005 §2.2 says that a block which was cut off takes up its own earlier try, known by the
commit noted in the run state, so that the FR ends with one blocking pull request, and that it
leaves any other branch `fr/<id>-block` on origin to a person, without a force push; what FR
0043 wrote there about a later try that takes nothing up is replaced by it. What's next says the
same where it describes what a stop triggers. The header comment of `core/steps/block.ts` says
what the code does. The review decides this by reading them against R1 and R2.

## Stop conditions

- A block cannot be taken up without a force push, or without deleting on origin a branch the
  run state does not note as this block's: stop and name the case.
- A requirement of the specs `instances/reservation`, `review/fix-rounds` or `channels/notices`
  would have to change, or another one of `stops/blocking` than the one R2 changes, or how the
  merge gate judges a blocking pull request (`core/steps/gate.ts`, `core/steps/merge.ts`): stop
  and name it.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 52
fix_rounds: 1
tokens: 9040370
cost_usd: 10.10
session_seconds: 2112
stopped: 0
```

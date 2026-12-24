---
id: "0043"
title: A block records its stop and puts the FR's work away last, so the next look can go on with it
origin: owner
depends_on: []
touches:
  - core/steps/block.ts
  - core/steps/release.ts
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

A block that is cut off before the FR is blocked (a fetch that hangs, GitHub that refuses, a run
that is stopped) leaves the FR as it was: its worktree, the agent's clone, its local branch and
its pull request are untouched. The stop it was carrying out is in the run state, and the run's
next look carries that stop out again, without a session, a check or a question run again. A
block that is cut off after the FR is blocked is finished at the next look: the FR's own is put
away, once, and the notice `stopped` is sent once.

## Context

- When a stop condition holds for an FR, the core blocks it (ADR-005 §2.2,
  `docs/architecture/ADR-005-stop-conditions.md`). `stopFr` (`core/run.ts`, lines 1741 to 1761)
  calls `block()` (`core/steps/block.ts`, lines 98 to 157), sends the notice `stopped` and goes
  on with the blocking pull request in `driveBlock` (lines 1764 to 1795). Two commands of a
  person call `block()` too: `egon resume <id> --block` (`decideClosed`,
  `core/commands/resume.ts`, line 176: stop 12 after a closed pull request, lines 171 to 175, or
  the stop the FR had after a closed blocking pull request, lines 166 to 170) and `egon block`
  (`core/commands/github.ts`, line 124).
- The order in `block()` today: comment on the FR's pull request and close it (lines 104 to
  107); `keepWork` (line 113; lines 65 to 89: the worktree and the agent's clone are removed
  when clean, the local branch `fr/<id>` is renamed to `fr/<id>-blocked-<n>`); `fetchOrigin`
  (line 116); the branch `fr/<id>-block` and its worktree from `origin/<base>` (lines 117 to
  120); the commit (lines 121 to 125); the push, never forced (lines 126 to 132); the blocking
  pull request (lines 133 to 139); and only then the run state: `status: 'blocked'` with `stop`
  (lines 141 to 153) and `block.json` (line 154). So the FR's work is put away before every step
  that needs the network or GitHub. `fetchOrigin` gives git 120 seconds (`core/repo.ts`, lines
  53 to 64), the push 300. A run is also cut off from outside: `egon host stop` and Ctrl-C end
  git and `gh` at once (`stopOn`, `core/shutdown.ts`, line 38).
- A block that ends between `keepWork` and the run state leaves an FR that is `running`, without
  `stop` and without its worktree. No look gets past it: `driveSteps` opens the FR with `openFr`
  before any step of its own (`core/run.ts`, line 1017), and `openFr` refuses an FR in progress
  without a worktree (`core/frctx.ts`, lines 103 to 106). `egon resume <id>` lifts `Failed` only
  (`core/commands/resume.ts`, lines 54 to 59), and `--rebuild` and `--block` refuse an FR
  without a pull request (line 155). What is left is `egon doctor --fix`, which then recreates
  the worktree from origin's branch, without the FR's commits (`core/doctor.ts`, lines 979 to
  993 and 1017 to 1019).
- This happened in a client project that runs autonomously, on v0.49.0, on 2026-12-22; the code
  named here is the same on the base today. The review after the last fix round left a `fix`
  finding, the core began stop 7, `keepWork` ran, and the fetch after it ran into its limit and
  ended with "git fetch origin failed:" and no reason. The FR stayed `running`, with no `stop`
  and no pull request, without worktree and clone, its commits on `fr/<id>-blocked-1`. Every
  start that reached the FR ended with the error of `openFr`. The person renamed the branch
  back by hand and ran `egon doctor --fix` after that.
- Putting the work away last is not enough by itself. Nothing in the run state says that a
  block was begun: `stop` is written only with `status: 'blocked'` (`core/state.ts`, lines 286
  to 291). With the work left in place, the next look would decide anew, in the driver's own
  way, and not always come back to the stop:
  - A stop the core derives from saved data comes back by itself. A review that is not clean is
    saved for its commit, and step 8 leads to `fixRound` and the same stop 7 without a session
    (`core/run.ts`, lines 1180 to 1186). A stop from a red `verify` comes back by `verify` run
    again (lines 1109 to 1123).
  - A stop a session reported does not. The session's record keeps the outcome `stop` alone
    (`core/session-run.ts`, lines 254 to 265 and 339; `SessionRecord.outcome`, `core/state.ts`,
    line 68); the report is in no state. The next look sees a round without a build that ended
    `done` and starts a build session (`core/run.ts`, lines 1096 to 1104), or a commit without
    a review and starts a review session (lines 1171 to 1179). No counter ends that: only
    sessions that `failed` are counted (line 1468). While a block keeps failing, that is a
    session at every look, in autonomous operation every few minutes.
  - A person's answer does not. The answer "block" to the core's question about a red check is
    saved into the question before the stop is carried out (`core/channels.ts`, line 262;
    `answerCi`, `core/run.ts`, lines 1605 to 1611). The next look finds no open question (line
    1053), comes to the red check again, and asks again or starts a round (lines 1245 to 1253).
  - In `handle`, `out.kind === 'stop'` (line 1465) is the core's own stop before a session
    starts, a changed agent configuration (`core/session-run.ts`, lines 140 to 155); a session's
    stop is `status.status === 'stop'` (lines 1481 to 1484).
- A stop's report in the run state has a model: the core's question about a red check keeps the
  stop a session reported (`CiQuestion.session.stop`, `core/state.ts`, line 127).
- What a later try of a block does today with what a try before left, which this FR leaves as
  it is. Each of these ends the try with an error, and the run with an unexpected end
  (`core/run.ts`, lines 278 to 288), which an autonomous run says once and then once a day
  (`failureRecord`, lines 303 to 320):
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
  With this FR, a block cut off at its fetch leaves nothing of these, and the next look blocks
  the FR. One cut off later leaves the folder, and every later look is refused there as today,
  until a person removes it. But no session runs and nothing is asked before that refusal: the
  recorded stop is carried out first. Taking the leftover up is FR 0050.
- After the run state says `blocked`, nothing puts the FR's own away today but `block()` itself,
  which has done so before: `driveBlock` looks at the blocking pull request only (`core/run.ts`,
  lines 1764 to 1795), and `finishBlock` removes the blocking branch, the reservation and the
  run state (`core/steps/block.ts`, lines 189 to 199). `releaseFr` is the model for doing it
  late: it puts away the work of an FR it lets go where a block had not, and keeps the branch a
  block kept (`core/steps/release.ts`, lines 69 to 71); `closeIfOpen` there comments and closes
  only an open pull request (lines 35 to 40). `archiveRunState` numbers the run state it moves
  aside after the kept branch (`core/steps/block.ts`, lines 216 to 224). `block.json` holds
  what the core needs for the blocking pull request (`BlockState`, lines 160 to 167), and
  `decideClosed` already writes a kept branch into it later (`core/commands/resume.ts`, lines
  177 to 180).
- What stays as it is:
  - A merged or closed pull request decides before anything local (`driveSteps`, step 1,
    `core/run.ts`, lines 994 to 1008; spec `review/fix-rounds`, "An FR whose pull request a
    person closed waits for their decision"), and so does a reservation that is lost (step 2,
    lines 1010 to 1015; spec `instances/reservation`, "An instance works only on its own
    reservation"). A block that closed the FR's pull request and was then cut off before the
    run state said `blocked` would be handed to a person by the first rule. `stopFr` reads the
    FR from `ready/` on the base (line 1751), where an FR whose pull request was merged no
    longer lies.
  - A blocking state (`block.json`) is what tells the driver that an FR is blocked
    (`core/run.ts`, lines 855, 964 and 980 to 981).
  - The reservation `fr/<id>` stays on origin until the blocking pull request is merged (spec
    `instances/reservation`, "A block keeps the reservation until it is merged"; FR 0025,
    `docs/features/done/0025-block-keeps-the-reservation.md`). Deleting it closes an open pull
    request of the FR on GitHub, without a comment.
  - The notice `stopped` means that a stop was carried out and the FR is blocked (spec
    `channels/notices`).
  - `egon cleanup` removes the worktree and the clone of a `blocked` FR, keeps its local branch
    `fr/<id>`, and never removes a branch `fr/<id>-blocked-<n>` (spec `maintenance/cleanup`).
  - An FR built in a person's conversation is never blocked (`stopFr`, lines 1743 to 1750;
    ADR-012 §2.6).
  - `block()` refuses a condition it does not know before anything changes (`blockedSection`,
    `core/steps/block.ts`, line 100), and `stopFr` runs `down` of the stage local before the
    block (`downLeft`, `core/run.ts`, line 1752; ADR-005 §2.4).
- `Status` has six values (`core/state.ts`, line 31). Doctor (`IN_PROGRESS`, `core/doctor.ts`,
  line 937), cleanup (`FINISHED`, `core/cleanup.ts`, line 30), the local page
  (`core/dashboard.ts`, lines 341 to 346) and the FR's duration (`PAUSES`, `core/state.ts`, line
  447) each read them.
- Tests: `test/block.test.ts` (`block` and `finishBlock`, with a local origin and the fake
  GitHub; "block with an open PR: closed with the reason as a comment"; "an invalid condition
  changes nothing"), `test/run.test.ts` ("a stop from the build session blocks the FR", "fix
  rounds used up: stop 7"), `test/run-ci.test.ts` (block is stop 12, with an open pull request),
  `test/run-release.test.ts` (a closed pull request; `--block`, which reads the kept branch from
  `block.json`). The fake GitHub fails a call a test chooses (`failOn`,
  `test/helpers/fake-github.ts`), and origin is a local repository a test can take away or
  prepare, also from the stub that stands for a session.
- The part of the goal this serves: `docs/mission-vision.md`, "Our mission": egon "reports only
  when a stop condition applies". A stop that costs the FR's work when it is cut off, or a
  session at every look, is no report a person can act on.

## Scope

- In `core/steps/block.ts`: the order of a block, the record of the stop that is being carried
  out, and putting the FR's own away once the run state says `blocked`, as often as it takes.
- In `core/state.ts`: the field for the recorded stop.
- In `core/run.ts`: the next look carries a recorded stop out; the run's notice `stopped` before
  anything is put away; a look at a blocked FR puts away what is left before it looks at the
  blocking pull request.
- In `core/commands/resume.ts`, `core/commands/github.ts` and `core/steps/release.ts`: only what
  follows from a changed shape of the block's functions; what these commands decide stays.
- The tests named in `touches`.
- ADR-005 §2.2 and What's next.

## Out of scope

- Taking up what an earlier try left (a worktree or branch `fr/<id>-block`, a pushed branch, an
  open pull request): FR 0050, which builds on this one. Until then a later try ends there, as
  R3 has it.
- `egon doctor --fix` and the error of a command that misses an FR's worktree: FR 0051.
- A question to a person instead of stop 7 where the review leaves findings after the last fix
  round, and the nightly update of the tools while a run is busy: FRs of their own.
- A status of its own for an FR that is being blocked, and showing a recorded stop in
  `egon status` and on the local page: a later FR, if the field proves too little.
- A cut between the two files of the run state (`state.json` and `block.json`), which no step
  outside egon lies between: as today.
- `egon resume <id> --rebuild` and `--block`, `egon block`, and an FR that is let go
  (`releaseFr`): what they decide and refuse stays.
- An FR whose block a release before this one cut off: it has no recorded stop.
- The time limits of git's calls, and the wording of an error that a limit ends.
- The reservation, the merge gate of a blocking pull request, `egon cleanup` and the channels.

## Approach

- **One order, in `block()`.** Its three callers get it without a rule of their own. Nothing of
  the FR's own is touched before the run state says `blocked`.
- **The record is a field, not a status.** `FrState` gets `stopping`: the stop's condition,
  evidence and what it takes, and since when. `Status` keeps its six values, so doctor, cleanup,
  the page and the FR's duration read an FR that is being blocked as what it was (`running`,
  `waiting_input`) until it is `blocked`. A status `blocking` is ruled out here: every reader of
  the status would need a rule for it.
- **`block()` writes the record itself**, after it has refused a condition it does not know and
  before anything else, so its three callers get it. A call with another stop than the recorded
  one (a person's `--block` or `egon block` for an FR whose block was cut off) replaces the
  record. An FR without run state (`egon block` for an FR no run started) has nowhere to
  record, as today. The record goes in the write of `state.json` that says `blocked`.
- **The driver** carries a recorded stop out in `driveSteps`, after step 1 and step 2 and before
  `advance`, on the way `stopFr` goes, so the notice and `driveBlock` follow. A merged pull
  request must stay first: `stopFr` reads the FR from `ready/` on the base.
- **What putting away needs at a later look lies in `block.json`,** which exists from the moment
  the FR is blocked: the reason's text for the comment, whether the comment was written, and
  the kept branch.
- **Putting away is one function that does only what is left.** It runs once the run state says
  `blocked`: for the run after its notice `stopped`, for a person's command right away; then
  first in every look at a blocked FR, and in `finishBlock` before the reservation goes.
  `releaseFr` keeps putting away an FR it lets go.
- **The steps that make the blocking branch, push it and open the pull request keep what they
  do with a leftover** (Context, R3): this FR moves them, it does not change them. In a test the
  later try's commit differs from the pushed one where the base moved in between; two commits
  made in the same second on the same base are the same commit.
- **A cut in a test** is a step that fails (the fake GitHub's `failOn`; an origin that is away,
  for the block's fetch alone where the test takes it away while the stub of a session or of a
  channel runs) or the state such a cut leaves, built by the test. No test ends a process.
- No new command, status, kind of notice or text of a channel.

## New specs

### stops/blocking

When a stop condition holds for an FR, egon blocks it: the FR moves from `ready/` to `blocked/`
through a pull request of its own that says why it stopped and what it takes to go on, and what
was built until then is kept for a person. This capability is how a stop is carried out, for the
people who find an FR in `blocked/`: they find its reason, its work and nothing half done, also
where the machine, the network or GitHub failed on the way.

Which conditions stop an FR, and how a person brings a blocked FR back, are decided elsewhere.
Here is what egon does from the moment a stop holds until the FR lies in `blocked/`.

## Requirements

### R1: A block touches nothing of the FR's own until the run state says blocked

Spec: stops/blocking, added

A block first does everything that makes the FR blocked and can fail for a reason outside egon:
it fetches origin, makes the branch `fr/<id>-block` from the base with the one commit that moves
the FR from `ready/` to `blocked/` and appends `## Blocked`, pushes it, opens the blocking pull
request, and writes into the run state that the FR is `blocked`, with the stop and that pull
request. Only then, in the same go, the FR's own is put away: the FR's pull request, where it
has one, gets the reason as a comment and is closed, its worktree and the agent's clone are
removed where they hold no uncommitted change, and its local branch `fr/<id>` becomes
`fr/<id>-blocked-<n>`. A block that ends before the run state says `blocked`, for whatever
reason, leaves the FR in the status it had, and its worktree, the agent's clone, the local
branch `fr/<id>` with its commits and the FR's pull request as they were. The order is the same
whoever starts the block, the run or a person's command.

#### R1.1: The fetch fails

- **WHEN** FR 0001, with commits on its local branch and no pull request, is blocked, and the
  fetch from origin fails
- **THEN** the block ends with an error, the run state of FR 0001 says `running`, git lists its
  worktree on `fr/0001`, the local branch `fr/0001` has its commits, no branch
  `fr/0001-blocked-1` exists, and no pull request was opened

#### R1.2: Blocked again after the fetch failed

- **WHEN** the fetch failed in a block of FR 0001, origin answers again, and FR 0001 is blocked
  again
- **THEN** the run state says `blocked`, there is one blocking pull request, and the FR's
  commits are on `fr/0001-blocked-1`

#### R1.3: The blocking pull request cannot be opened

- **WHEN** FR 0001 has an open pull request, and GitHub refuses to open the blocking pull
  request
- **THEN** the FR's pull request is open and has no comment that starts with `Blocked.`, and its
  worktree and its local branch `fr/0001` are as before

#### R1.4: A block that goes through

- **WHEN** FR 0001, with an open pull request and commits on `fr/0001`, is blocked and nothing
  fails
- **THEN** the run state says `blocked` and names the stop and the blocking pull request
- **AND** the FR's pull request is closed and has one comment that starts with `Blocked.`, the
  worktree is gone, and the commits are on `fr/0001-blocked-1`

### R2: A stop is recorded before it is carried out

Spec: stops/blocking, added

Before a block changes anything, egon writes the stop into the FR's run state: its condition,
its evidence and what it takes to continue, whether a session reported the stop or the core came
to it itself (the fix rounds used up, a question nobody answered, a person's answer to block).
The record goes in the step in which the run state says `blocked`. While it is there, the run
carries that stop out at its next look at the FR, right after the two looks every FR in progress
gets first, at its pull request and at its reservation on origin, which decide as they do for
every FR. Nothing of the FR is built, checked, reviewed or asked again before it is blocked: no
session starts, `verify`, `uat` and `pr` do not run, and no question goes out. The FR's
`## Blocked` then holds the recorded condition, evidence and way on. Where the block ends with
an error again, the stop stays recorded, and the next look carries it out in the same way. An
FR built in a person's conversation is never blocked and gets no record.

#### R2.1: A stop a session reported

- **WHEN** a build session ends with stop condition 4, and the block is cut off at its fetch
- **THEN** the run state holds a stop with the condition `4`, the session's evidence and what it
  takes, and the FR is not `blocked`
- **AND** at the next run no session starts, the FR is blocked, and `## Blocked` of the FR on the
  base names stop condition 4 with that evidence

#### R2.2: A stop the core came to

- **WHEN** `limits.fix_rounds` is 1, `verify` is red after the build and again after fix round
  1, and the block for stop condition 7 is cut off at its fetch
- **THEN** at the next run no session starts and `verify` does not run again, and the FR is
  blocked with stop condition 7, its evidence starting "After 1 fix round(s):"

#### R2.3: A person's answer to block

- **WHEN** a person answered egon's question about a red check with block, and the block is cut
  off at its fetch
- **THEN** at the next run no question is asked and no session starts, and the FR is blocked
  with stop condition 12

#### R2.4: A pull request closed meanwhile

- **WHEN** a stop is recorded for FR 0001, and a person closed its pull request before the next
  run
- **THEN** the run ends with "PR #1 was closed without a merge", its notice names `--rebuild`
  and `--block`, and no blocking pull request is opened

#### R2.5: The record goes

- **WHEN** a block of FR 0001 goes through
- **THEN** the run state says `blocked`, names the stop and the blocking pull request, and holds
  no stop that is still to be carried out

### R3: What a block does not take up of an earlier try is left to a person

Spec: stops/blocking, added

A block takes up nothing that an earlier try of it left under the name of the blocking branch.
Where the folder of that branch's worktree is still there, the block ends with an error that
says that the worktree already exists. Where the folder is gone and origin has the branch
`fr/<id>-block` with a commit the block's own commit does not descend from, the push, which is
never forced, is refused, and the block ends with an error that names the branch. A person
removes what was left. Because the stop is recorded, nothing of the FR runs before such an end:
no session starts, no check runs and nothing is asked. The FR's own stays as it was, the stop
stays recorded, and every later look ends the same way until the leftover is gone; the look
after that blocks the FR.

#### R3.1: The folder of the try before

- **WHEN** a build session ended with stop condition 4, and the block was cut off after the
  worktree of the blocking branch was made
- **THEN** at the next run no session starts and no question goes out, the run ends with the
  error that the worktree of the blocking branch already exists, and the run state still holds
  the stop with the condition `4`

#### R3.2: The pushed branch of the try before

- **WHEN** the try before pushed `fr/0001-block` and was cut off, a person removed the worktree
  of the blocking branch, the base got a commit since, and the run looks at FR 0001 again
- **THEN** no session starts, the run ends with an error that names `fr/0001-block`, the branch
  on origin is at the commit it was at, and the run state still holds the stop

### R4: The FR's own is put away once it is blocked

Spec: stops/blocking, added

Once the run state says `blocked`, putting the FR's own away is owed until it is done. egon does
what is left of it first at every look at the blocked FR, before it looks at the blocking pull
request, and at the latest before it removes the FR's reservation and moves the run state aside:
the FR's pull request gets the reason as a comment, once per block, and is closed where it is
open; the worktree and the agent's clone are removed where they hold no uncommitted change, and
stay, with an event, where they do; the local branch `fr/<id>` becomes `fr/<id>-blocked-<n>`,
once, and the run state names that branch. A run that blocks an FR sends its notice `stopped`
when the run state says `blocked`, before anything is put away, and not again at a later look.
When the block is finished, no local branch `fr/<id>` is left, the FR's commits are on
`fr/<id>-blocked-<n>`, and the run state moved aside carries the same number.

#### R4.1: Cut off before the work was put away

- **WHEN** the run state of FR 0001 says `blocked` and names a blocking pull request that waits
  for a person's review, while its worktree and its local branch `fr/0001` are still there
- **THEN** after the next run the worktree is gone, `fr/0001-blocked-1` holds the FR's commits,
  no branch `fr/0001` is left here, and the run state names `fr/0001-blocked-1`

#### R4.2: Closing the FR's pull request fails

- **WHEN** FR 0001 has an open pull request, and GitHub refuses to close it after the run state
  said `blocked` and the comment was written
- **THEN** the notice `stopped` was sent
- **AND** at the next run the FR's pull request is closed and has exactly one comment that
  starts with `Blocked.`, the work is on `fr/0001-blocked-1`, and no second notice `stopped` is
  sent
- **AND** a run after that, with the blocking pull request still open, adds no comment and
  makes no branch `fr/0001-blocked-2`

#### R4.3: Merged before the work was put away

- **WHEN** the blocking pull request of FR 0001 is merged while its worktree and its local
  branch `fr/0001` are still there, and the run finishes the block
- **THEN** `fr/0001` is gone here and on origin, the FR's commits are on `fr/0001-blocked-1`,
  and the run state is moved aside as `0001-blocked-1`

### R5: The documents

Spec: none

ADR-005 §2.2 says how a stop is carried out so that it can be cut off: that the stop is recorded
in the run state before anything changes and carried out again at the next look, after the
looks at the FR's pull request and its reservation; and in which order: the blocking pull
request first, and the FR's own pull request, worktree, clone and local branch put away once
the run state says `blocked`, at a later look where the block was cut off there; and that
a later try takes up nothing an earlier one left under the name `fr/<id>-block`, which a person
removes. The rows of its table say when the FR's pull request is closed, and its §2.4 still fits
where it says that `block` runs `down` before the worktree goes. What's next says the same where
it describes what a stop triggers. The header comment of `core/steps/block.ts` says what the
code does. The review decides this by reading them against R1 to R4.

## Stop conditions

- A recorded stop cannot be carried out again without taking up or removing what the try before
  left under the name `fr/<id>-block` (that is FR 0050): stop and name the case.
- A requirement of the specs `instances/reservation`, `review/fix-rounds`, `channels/notices` or
  `maintenance/cleanup` would have to change, or how the merge gate judges a blocking pull
  request (`core/steps/gate.ts`, `core/steps/merge.ts`): stop and name it.

## Owner checklist

None.

## Blocked

Stop condition 6: a path outside touches would have to change, or the branch changed the agent configuration.

Evidence:

> One existing test contradicts R1 and R4 of this FR, and its file, test/run-remote.test.ts, is not in `touches` (which name test/block.test.ts, test/run.test.ts, test/run-ci.test.ts, test/run-release.test.ts and test/helpers/).
>
> The test is at test/run-remote.test.ts:636, "remote: a block GitHub refuses halfway is carried out by the next run, without a second question". It came to main with FR 0038 (#145, 2026-12-24), two days after FR 0043 went to ready/ (#134, 2026-12-22). GitHub refuses the comment that starts with `Blocked.` in the first run, and the test expects the notice `stopped` in the second run (line 652):
>
>   assert.deepEqual(w.channel.notices.slice(before).map((n) => n.event).filter((e) => e === 'failed' || e === 'stopped'), ['stopped']);
>
> The FR asks for the opposite. R1: the comment on the FR's pull request comes only after the run state says `blocked`. R4: "A run that blocks an FR sends its notice `stopped` when the run state says `blocked`, before anything is put away, and not again at a later look." So where the comment is refused, `stopped` has already gone out in the first run and must not go out in the second. No implementation meets both.
>
> I checked this with a prototype of the approach in core/steps/block.ts, core/state.ts and core/run.ts (record of the stop, new order, notice before putting away). The whole suite gave 1050 tests, 1049 passed, 1 failed, and the type check was green. The one failure is this test, at this assertion: actual `[]`, expected `['stopped']`. Its other assertions passed. `verify` therefore cannot be green within `touches`.
>
> The prototype is discarded: nothing is committed and the working tree is clean.

To continue:

> Add `test/run-remote.test.ts` to `touches` of FR 0043 and move the FR back to ready/. In the prototype run it was the only file outside `touches` with a failing test.
>
> The change needed there is the last assertion of the test at line 636: `stopped` is expected once, in the run that broke (the notices before `before`), and not in the run after it. The FR could say so in `## Context` or `## Scope`, so that the review does not take the changed assertion for a weakened test. No requirement of FR 0043 has to change.

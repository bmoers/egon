---
id: "0058"
title: A merged FR is finished whatever its working copies hold, and the same unexpected end three times makes its FR Failed
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - docs/architecture/ADR-005-stop-conditions.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: high }
ready_by: bmoers
---

## Goal

An FR whose pull request is merged is finished and the queue goes on, also when its worktree or
the agent's clone holds uncommitted changes: such a folder stays as it is, and the person hears
once which folder, which changes and, where egon saw it, which command made them. A run that
ends three times in a row with the same unexpected error on the same FR makes that FR Failed, so
that it waits for a person instead of being started again for hours.

## Context

- What happened (a client project, an autonomous Mac, egon v0.49.0, reported on 2026-12-26):
  the FR's pull request was merged, and `finish` refused to remove the agent's clone, "the clone
  … has uncommitted changes; not removed:  D <a tracked file at the repository's root>". The run
  ended with an unexpected error, launchd started it again every five minutes, 57 times, each
  time with the same end. The FR stayed at "review / running", the next FR in `ready/` was never
  taken. The person put the file back in the clone by hand, and the next start went on.
- `finish` (`core/steps/finish.ts`, ADR-005 §2.4 in
  `docs/architecture/ADR-005-stop-conditions.md`) removes the worktree, then the clone, and
  throws a `Failure` when either has uncommitted changes (lines 31 to 37). Everything after it
  (the local branch, the reservation on origin, the person's checkout, the run state `complete`,
  the event `finished`) does not happen then, so every later run finds the FR merged and not
  finished, and ends at the same line. `finish` is called by `afterMerge` in `core/run.ts`,
  for `egon run` and for `egon implement finish` alike.
- What counts as a change: `git status --porcelain` with untracked files, macOS's own files left
  out (`workState` in `core/work.ts` for the clone, `uncommitted` and `systemFile` in
  `core/worktree.ts` for the worktree).
- Who can change the clone after the review: a review session that leaves changes in the clone
  is Failed already (`core/session-run.ts`, "the review left changes in the clone"). After it,
  the core itself runs commands of the profile in the clone (`runProfileCommand` in
  `core/exec.ts`, the branch that is not inside a session): `pr`, `uat` on the test system
  (`core/steps/remote-uat.ts`), `post_merge` (`core/steps/post-merge.ts`), `down` and the
  commands of the local cycle (`core/cycle.ts`), `verify` (`core/checks/verify.ts`), `setup`
  (`core/steps/reserve.ts`). `runProfileCommand` reads the clone's state before the command
  (`clean`) and never after it.
- An unexpected end (`runQueue` in `core/run.ts`): an error no step turned into an end of its
  own ends the run. It is said to the channels once, autonomous then once a day while it lasts
  (`failureRecord`), and kept in `last-failure.json` (`LastFailure` in `core/runstate.ts`: the
  message, the FR, since when, when said). An autonomous run otherwise never ends by itself: on
  a halt, a Failed FR or a wait it pauses and looks again in the same process (`settle`, and the
  loop on `runRefusal` at the start of `work`, which waits with the notice `waiting` for
  `failed_frs`). Only a thrown error ends the process, and launchd starts it again
  (`ThrottleInterval` 300 in `core/host/install.ts`).
- An FR is made Failed by `setFailed` in `core/run.ts`; `egon resume <id>` lifts it
  (`core/commands/resume.ts`), on an autonomous Mac `egon host do resume <id>`.
- `egon cleanup` keeps a worktree or a clone of a `complete` FR that has uncommitted changes and
  names its first ten (`docs/specs/maintenance/cleanup/spec.md`, "A worktree goes only for a
  finished FR and without changes", "The agent's clones go by the same rule, the base's never"),
  and `egon doctor` names the leftovers. Both stay as they are: this FR leaves a folder in the
  state they already know.
- A notice of the kind `info` goes to the terminal, the local page and the event log, not to
  Telegram, but for two cases (`docs/specs/channels/notices/spec.md`, "Telegram sends a message
  for the kinds a person acts on or waits for"; the code is in `core/telegram.ts` and
  `core/i18n.ts`). On an autonomous Mac Telegram is the one channel that reaches the person, so
  R6 adds what stayed as a third case. What Telegram sends is egon's own text, never the
  notice's line (the same spec, "What Telegram sends is egon's own text"): the message names no
  file of the project.
- The goal this serves (`docs/mission-vision.md`): egon stops only on a stop condition, and a
  stop nobody can act on is a stalled factory.

## Scope

- `finish` goes on past a worktree or a clone with uncommitted changes and leaves that folder
- One notice and one event for what was left, and Telegram's message for it
- The core records which of its own commands changed an FR's clone
- The third same unexpected end on one FR makes the FR Failed
- The FR's stage in the run state after the merge
- ADR-005 §2.4 and What's next

## Out of scope

- Removing, moving or resetting a folder that has uncommitted changes: a person does that, and
  `egon cleanup` removes it once it is clean.
- A command that changes the clone counting as red, or the clone being put back after it: the
  record only says what happened.
- Telegram's message for `merged`, and for any other notice of the kind `info`.
- An unexpected end without an FR (origin not reachable at a look, a profile that cannot be
  read): it is said and started again as today.
- `block` and a worktree with uncommitted changes (`core/steps/block.ts`): FR 0050 in `ready/`
  changes that file.
- `egon cleanup` and `egon doctor`.

## Approach

`finish` keeps its order and its rule "never with uncommitted changes": it still removes nothing
that holds a change. What changes is that a folder it may not remove no longer ends the step. No
folder is renamed or moved: an FR's ID is used once, so its paths stay free of the next FR, and
`egon cleanup` and `egon doctor` know a folder of a `complete` FR with changes already.

## New specs

### run/finish

Once the pull request of an FR is merged, by egon or by a person, egon finishes the FR: it
removes the working copies it made for it, deletes the FR's branches, lets the person's checkout
follow the base and tells the person what the FR's owner checklist names for after the merge.
This capability is what a person can rely on after a merge: the FR is done, the queue goes on,
and nothing that may hold work is removed.

### run/unexpected-end

A run can meet an error none of its steps expected: a file it cannot read, a command of git that
fails, a state nobody foresaw. This capability is what happens then, for the person who owns the
work: they hear it, the run state keeps it, a run that is started again by itself does not
repeat it without end, and an FR the error keeps coming back on waits for them.

## Requirements

### R1: A merged FR is finished whatever its working copies hold

Spec: run/finish, added

After the merge, egon removes the FR's worktree and the agent's clone of the FR where they have
no uncommitted changes. One that has uncommitted changes stays where it is, unchanged, and the
rest of the step happens all the same: the FR's reservation on origin goes, the person's
checkout follows the base where that is a fast-forward, the FR's run state says `complete`, and
the run goes on with the queue. The local branch `fr/<id>` is deleted, except while a worktree
that stayed still has it checked out. This holds for `egon run` and for `egon implement finish`.

#### R1.1: A tracked file deleted in the clone

- **WHEN** the pull request of FR 0001 is merged, its clone has a tracked file deleted and not
  committed, and FR 0002 is in `ready/`
- **THEN** the same run finishes FR 0001: its run state says `complete`, the event `finished` is
  recorded, and its worktree and the local branch `fr/0001` are gone
- **AND** the clone is still there with the file deleted and nothing else changed
- **AND** the run takes FR 0002

#### R1.2: An untracked file in the worktree

- **WHEN** the pull request of FR 0001 is merged and its worktree holds an untracked file that is
  not one of macOS's own
- **THEN** FR 0001 is `complete`, the worktree is still there with the file, the local branch
  `fr/0001` is still there, and the clone is gone

#### R1.3: Nothing left

- **WHEN** the pull request of FR 0001 is merged and neither its worktree nor its clone has an
  uncommitted change
- **THEN** both are removed, and no event `left` is recorded

#### R1.4: In conversation

- **WHEN** `egon implement finish 0001` reaches the merge and the clone has an uncommitted change
- **THEN** it ends with the FR merged and finished, and the clone is still there with the change

### R2: What stays is said once

Spec: run/finish, added

For every FR whose worktree or clone stayed, egon records one event `left` and sends one notice
of the kind `info`, after the notice `merged`. The notice's line names the FR, each folder that
stayed with its path, and the first ten of its uncommitted changes as git lists them; where R3
recorded a command for the clone, it names the last such command. Its next step says that
`egon cleanup` shows the folder and removes it once its changes are gone; for an autonomous
project it names `egon host do cleanup`. Nothing says it a second time: not a later look of the
same run, not a later run.

#### R2.1: The notice

- **WHEN** FR 0001 is finished and its clone stayed with `package.json` deleted
- **THEN** exactly one notice of the kind `info` for FR 0001 follows the notice `merged`; its
  line holds the clone's path and ` D package.json`, and its next step names `egon cleanup`
- **AND** one event `left` for FR 0001 is recorded

#### R2.2: A second run

- **WHEN** a run starts after FR 0001 was finished with its clone left
- **THEN** it sends no notice about that clone and records no event `left`

#### R2.3: Autonomous

- **WHEN** the project is autonomous and the clone of FR 0001 stayed
- **THEN** the notice's next step names `egon host do cleanup`

### R3: A command of the core that changes the clone is recorded

Spec: run/finish, added

When the core itself runs a command of the profile in an FR's clone, not a session's own call,
it compares the clone's uncommitted changes after the command with those before it. Changes
that were not there before are recorded as one event `clone-changed` with the FR, the command's
name and the first ten of those changes. The command's result, and what the run does with it,
are the same as without the record. The notice of R2 names the command of the last such event of
the FR.

#### R3.1: post_merge deletes a tracked file

- **WHEN** the profile's `post_merge` deletes the tracked file `package.json` in the clone of
  FR 0001 and ends with 0
- **THEN** an event `clone-changed` for FR 0001 names `post_merge` and ` D package.json`
- **AND** `post_merge` counts as passed, FR 0001 is finished, and the notice of R2 names
  `post_merge`

#### R3.2: A command that leaves the clone as it was

- **WHEN** a command of the profile the core runs in the clone changes no file git lists
- **THEN** no event `clone-changed` is recorded

#### R3.3: A change that was there before

- **WHEN** the clone has the uncommitted change ` D a.txt` before a command, and after it
  ` D a.txt` and `?? b.txt`
- **THEN** the event `clone-changed` of that command names `?? b.txt` and not ` D a.txt`

### R4: The same unexpected end three times makes its FR Failed

Spec: run/unexpected-end, added

A run that ends with an unexpected error while it works on an FR counts how often in a row it
ended so: with the same message on the same FR, and without a run in between that got as far as
waiting for work or ended in another way. At the third such end the FR is made Failed with that
message, a notice of the kind `failed` for the FR goes out whatever was said before, and its
next step names `egon resume <id>`, for an autonomous project `egon host do resume <id>`. The
next start then waits for the person as for every Failed FR, and an autonomous run stays alive
while it waits. After `egon resume <id>` the count starts at zero. An unexpected end without an
FR is not counted. This holds attended and autonomous.

#### R4.1: The third end

- **WHEN** an autonomous run ends for the third time in a row with the same unexpected error
  while it works on FR 0001
- **THEN** the run state of FR 0001 says `failed` with that error as its message
- **AND** a notice of the kind `failed` for FR 0001 is sent whose next step names
  `egon host do resume 0001`

#### R4.2: The start after it

- **WHEN** the run is started again after R4.1
- **THEN** it does not reach the step that failed, sends the notice `waiting` for the Failed FR
  0001, and does not end by itself

#### R4.3: The first and the second end

- **WHEN** a run ends for the first or the second time with an unexpected error on FR 0001
- **THEN** FR 0001 is not Failed, and the next start works on it again

#### R4.4: Another error in between

- **WHEN** a run ends twice with one unexpected error on FR 0001 and then once with another
- **THEN** FR 0001 is not Failed

#### R4.5: After a resume

- **WHEN** FR 0001 was made Failed by R4.1, a person ran `egon resume 0001`, and the next run
  ends with the same unexpected error on FR 0001
- **THEN** FR 0001 is not Failed: this end counts as the first

#### R4.6: No FR

- **WHEN** a run ends three times in a row with the same unexpected error while it works on no
  FR
- **THEN** no FR is made Failed, and the fourth start runs as the first did

### R5: A merged FR shows the stage after the merge

Spec: run/finish, added

From the moment egon knows that the pull request of an FR is merged, by itself or by a person,
the FR's run state says the stage `deploy`, also while `post_merge` and the finishing are still
to come or failed.

#### R5.1: Merged and not finished yet

- **WHEN** the pull request of FR 0001 is merged and the run ends with an unexpected error before
  the FR is finished
- **THEN** the run state of FR 0001 says the stage `deploy`, and `egon status` shows it so

### R6: Telegram sends a message for the kinds a person acts on or waits for

Spec: channels/notices, changed

| Kind               | The message says                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `started`          | that egon works on the FR, on which Mac, and the FR's title; the FR's file as the link                       |
| `stopped`          | that the FR stopped, and where the details are                                                               |
| `waiting_approval` | that the FR waits for an approval, or that it waits for a person's merge                                     |
| `failed`           | that the FR, or the run, is Failed, and where the details are                                                |
| `merged`           | that the FR is merged                                                                                        |
| `halted`           | that the queue is halted, and where the details are                                                          |
| `question`         | that the question about the FR is still open                                                                 |
| `waiting`          | what the run waits for, until when no FR starts, and where the details are                                   |
| `updated`          | that egon follows the pin and which release runs from now on                                                 |
| `tools`            | which tools were updated, what failed, what waits for a person, what a busy night left; nothing without news |
| `info`             | nothing, but for the three cases below                                                                       |

A notice of the kind `info` goes to Telegram in three cases only: a pull request of an FR was
closed without a merge (the pull request's number, the FR, the Mac, and the two commands that
rebuild or block the FR), reservations left behind, and a working copy of a finished FR that
stayed because it has uncommitted changes (the FR, the Mac, whether its worktree, the agent's
clone or both stayed, the command egon recorded as the last that changed the clone where there
is one, and the command that shows and removes what is left: `egon cleanup`, for an autonomous
project `egon host do cleanup`). A repeat of a state that waits for a person, and a reminder of
a failure that still lasts, is the message of its kind and adds, in egon's own words, since when
it is unchanged: a time, nothing of the notice's line. The title of a started FR is one line of
the FR's front matter. For a night that upgraded nothing because a project stayed busy, the
message of the kind `tools` names the tools the night left as they were and the minutes the job
waited, and says whether this project was busy, another project on this Mac, or both; it names
no other project.

#### R6.1: Nothing to take

- **WHEN** the run says, as an `info`, that there is nothing to take
- **THEN** Telegram sends nothing

#### R6.2: A start

- **WHEN** the run begins on FR 0004 "Dark mode" on a Mac named `studio`
- **THEN** the message says that egon is working on FR 0004 on `studio`, with the title, and
  the link to the FR's file on GitHub below

#### R6.3: A closed pull request

- **WHEN** pull request #12 of FR 0004 was closed without a merge
- **THEN** the message names #12, FR 0004, the Mac, and `egon resume 0004 --rebuild` and
  `egon resume 0004 --block`

#### R6.4: A repeat of an approval

- **WHEN** a repeat of the kind `waiting_approval` that needs an approval goes out for FR 0004,
  first said at 09:00 UTC, with a line that names a file, and the FR has a pull request
- **THEN** the message says that FR 0004 is waiting for approval and that this is unchanged
  since 09:00 UTC, with the pull request's link on a line of its own
- **AND** nothing of the line is in it

#### R6.5: A repeat of a halt, in German

- **WHEN** a repeat of the kind `halted` goes out and the person's language is German
- **THEN** the message is the German text of a halt with where the details are, and the German
  words for unchanged since that time

#### R6.6: A merge

- **WHEN** FR 0004 waits for a person's merge
- **THEN** the message says that it is waiting for a merge, with the pull request's link below,
  and does not name an approval, in English and in German

#### R6.7: A night that waited

- **WHEN** a notice of the kind `tools` says that the night waited 180 minutes while this
  project and one other were busy, and left `claude` and `git` as they were
- **THEN** the message names `claude`, `git` and 180 minutes, says that this project and one
  other on this Mac were busy, in German where that is the person's language, and holds nothing
  of the notice's line

#### R6.8: A clone that stayed

- **WHEN** the notice of R2 goes out for FR 0004 of an autonomous project on a Mac named
  `studio`, the agent's clone stayed with `package.json` deleted, and `post_merge` is recorded
  as the last command that changed it
- **THEN** the message names FR 0004, `studio`, the agent's clone, `post_merge` and
  `egon host do cleanup`, in German where that is the person's language
- **AND** it holds neither `package.json` nor the clone's path nor anything else of the
  notice's line

### R7: The documents

Spec: none

ADR-005 §2.4 says that a worktree or a clone with uncommitted changes stays and does not keep
the FR from being finished, that the person is told once, and that the core records which of its
own commands changed the clone; its header's date line names this FR. What's next names the
change where it lists the state of the core. The review reads both against R1 to R6.

## Stop conditions

- The requirement "Telegram sends a message for the kinds a person acts on or waits for" on the
  base differs from R6 in more than the row `info`, the first sentence of its paragraph and
  R6.8: another FR changed it since, and R6 would undo that. Stop and name the difference.
- A test asserts today that a run fails or ends when `finish` meets a worktree or a clone with
  uncommitted changes, and its case is not R1's: stop and name the test.
- Finishing the FR with a folder left would need a change to `egon cleanup`, `egon doctor` or
  their specs: stop and name it.
- The clone's state after a command cannot be read without another command as the agent that
  can itself fail the step (R3): stop and say what the cost is.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 106
fix_rounds: 2
tokens: 29824203
cost_usd: 22.66
session_seconds: 5075
stopped: 0
```

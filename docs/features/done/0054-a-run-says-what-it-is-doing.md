---
id: "0054"
title: a run says what it is doing right now, in the terminal, in egon watch and on the page
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - assets/
  - README.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: high }
ready_by: bmoers
---

## Goal

A person who looks at a run at any moment sees what egon is doing and since when: which check it
runs on `main`, which checks of which commit it waits for, which session works. This holds in the
terminal of `egon run`, in `egon watch`, in `egon status` and on the local page. A run that works
and a run that hangs no longer look the same.

## Context

- What led to this: on 2026-12-24 the owner merged a pull request and saw nothing for minutes, in
  `egon run` and in `egon watch 0039`. The run was waiting for the checks of the merge commit, and
  then ran `verify` on the new `main`. The page did not say so either; the owner asked that it
  name exactly this.
- Where a run is silent today:
  - `waitForChecks` (`core/github/ci.ts`), for the pull request's commit, for a blocking pull
    request (both in `core/run.ts`) and for the merge commit (`core/steps/post-merge.ts`);
  - `verifyBase` (`core/base-verify.ts`): `setup` and `verify` on the base;
  - the project's commands for an FR, through `execProfileCommand` (`core/exec.ts`): `setup`,
    `verify`, `uat`, `pr`, `post_merge`;
  - the deployment and the test system's answer (`core/steps/remote-uat.ts`).
- `egon watch` (`core/commands/watch.ts`) prints what sessions do. With an ID it stays silent
  while an FR is `running` without a session. Without one it says "waiting for the next FR" while
  the base is checked.
- The page's head (`core/dashboard.ts`) says Running, Watching or Halted; a card shows the running
  session and its last steps, and nothing where no session runs.
- While a run pauses between two looks it keeps why in `watch.json` (`Watch`, `setWatch`,
  `clearWatch`, `core/runstate.ts`), cleared at the start, at the end and on a signal
  (`core/commands/run.ts`). That covers the pause, not the work.
- A watching run looks every two minutes and asks GitHub for the checks of a waiting pull request
  each time; such a short look must not print a line each time.
- `core/form.ts` has the marks and `duration` (spec `terminal/form`). FR 0044 (`ready/`) lets an
  autonomous run claim that it is busy, for the night's job: a process ID and a time, not what it
  does. FR 0047 does for `egon host install` what this FR does for a run.
- It serves `docs/mission-vision.md`: a person can leave a run alone because they can see at any
  time how it stands.

## Scope

- The run keeps what it is doing now, and since when, in the run state of the checkout.
- The terminal of `egon run`, `egon watch`, `egon status` and the local page show it.

## Out of scope

- An animated indicator in the terminal of `egon run`: notices come in between.
- Notices, the desktop notification and Telegram: an activity is no notice and leaves no machine.
- The output of the project's commands while they run, and a percentage or an estimate.
- The pause between two looks: shown as today.
- `egon implement finish`, `egon host` and other commands beside `egon run`.
- Making any of these steps faster.

## Approach

- One record of the run, written where the work begins and ended where it ends, and every place
  that shows it reads that record. No reader guesses from the stage or from a log.
- Nothing decides on the record: a run whose record cannot be written works as before.

## New specs

### channels/run-activity

A run works for minutes at a time without anything a person has to do: it checks the base, waits
for CI, runs the project's commands, lets a session build or review. This capability says what a
run is doing at this moment and since when, wherever a person looks, so that they can tell work
from a standstill without reading a log.

It is information only: nothing waits for an answer, and nothing leaves the machine. What a
person has to know or do is a notice, which is another capability.

## Requirements

### R1: A run keeps what it is doing now

Spec: channels/run-activity, new

While `egon run` works, attended or autonomous, it keeps its activity in the run state: what it
is doing in egon's own English words, since when, the FR where it works on one, and the time
limit where there is one. The activities are:

| Activity                            | It names                                                  |
| ----------------------------------- | --------------------------------------------------------- |
| a command on the base               | `setup` or `verify`, the base branch and the short commit |
| a command for an FR                 | `setup`, `verify`, `uat`, `pr` or `post_merge`            |
| a session                           | pick, build or review                                     |
| a wait for a pull request's checks  | the pull request's number, the short commit               |
| a wait for the checks after a merge | the base branch, the short merge commit                   |
| a wait for a deployment             | the environment, the short commit                         |
| a wait for the test system          | that it does not answer yet                               |

A wait for checks also names the checks that have no result yet, once GitHub has listed them or
where they are required. The activity ends with the work, whatever ends it. It is empty while the
run pauses until its next look and while it waits for a person's answer, and gone when the run
ends, by itself, by an error or by a signal. A record that a killed run left counts for nobody:
it is shown only while the run that wrote it is alive.

An activity that cannot be written changes nothing else about the run.

#### R1.1: The check of the base

- **WHEN** a run checks the base `main` at commit `2eec98a` before it takes an FR
- **THEN** while `verify` runs, the activity names `verify`, `main` and `2eec98a` and since when,
  and no FR

#### R1.2: After a merge

- **WHEN** FR 0001 is merged and the required check `ci` of the merge commit is still running
- **THEN** the activity names FR 0001, the base branch, the merge commit and `ci`

#### R1.3: A pause

- **WHEN** a watching run has nothing to take and pauses
- **THEN** there is no activity

#### R1.4: An error and a signal

- **WHEN** a run ends with an error during a command, or its cleanup for SIGINT runs then
- **THEN** there is no activity afterwards

#### R1.5: A killed run

- **WHEN** the record names an activity and the process of the run that wrote it is gone
- **THEN** `egon status`, `egon watch` and the page of a new run do not show it

### R2: The terminal of a run shows what lasts

Spec: channels/run-activity, new

The terminal of `egon run` prints an activity once it has lasted five seconds: `  now: <what>`,
with `FR <id>: ` before it where it has one, and `, at most <duration>` where it has a limit.
When a printed activity ends, a line `  ✓ <what> (<duration>)` follows, or `✗` where it failed,
was red or ran into its limit. A shorter activity prints nothing, so a look of a watching run
that finds nothing new prints nothing. The lines are written whole and do not depend on a terminal, so the log of an
autonomous run has them too. Marks and durations are those of `terminal/form`.

#### R2.1: Checks that take four minutes

- **WHEN** the checks after the merge of FR 0001 take four minutes and pass
- **THEN** the terminal shows one line `now:` for them before they end, and one line with `✓`
  and `(4 min)` or the exact duration after

#### R2.2: A red base

- **WHEN** `verify` on the base runs for a minute and is red
- **THEN** its line ends with `✗` and its duration, and the notice of the red base follows

#### R2.3: Looks without news

- **WHEN** a watching run looks ten times at a pull request that waits for a person, and each
  look takes less than five seconds
- **THEN** no line `now:` is printed

### R3: egon watch and egon status show the activity

Spec: channels/run-activity, new

`egon watch <id>` prints the activity of that FR when it begins to follow and each time it
changes, for as long as no session of the FR runs; a session shows as today. `egon watch`
without an ID prints between two FRs what the run does, the check of the base for instance, and
says that the run waits for the next FR only when it does nothing. `egon status` has a line
`now: <what>` with since when, or none without an activity. All three only read.

#### R3.1: Waiting for checks

- **WHEN** a person starts `egon watch 0001` while the run waits for the checks after its merge
- **THEN** it prints a line that names these checks, and it ends when FR 0001 is finished

#### R3.2: Between two FRs

- **WHEN** `egon watch` follows without an ID and the run checks the base
- **THEN** it prints that `verify` runs on the base with its commit, and not that the run waits
  for the next FR

#### R3.3: status

- **WHEN** a run waits for the checks of pull request #7
- **THEN** `egon status` has a line `now:` that names #7 and since when

### R4: The page says what the run is doing

Spec: channels/local-page, added

While the run works, the head of the local page says what it is doing, since when, and for which
FR where there is one, in the words of the run's activity. The card of that FR says the same
where no session of it runs. While the run pauses or the queue is halted, the page shows neither
and says what it says today. The page brings itself up to date when the activity changes, as it
does for a stage. A check's name or any other text that is not egon's is shown as text, never as
markup.

#### R4.1: verify on main

- **WHEN** no FR is in work and the run checks `main` at commit `2eec98a`
- **THEN** the page's head says that `verify` runs on `main` at `2eec98a`, and since when

#### R4.2: An FR waits for its checks

- **WHEN** the run waits for the checks of FR 0001's pull request
- **THEN** the head and the card of FR 0001 say so, and name the checks still open

#### R4.3: It ends

- **WHEN** that wait is over and the run pauses
- **THEN** the page shows why it watches and no activity

#### R4.4: Markup

- **WHEN** a check is named `<b>ci</b>`
- **THEN** the page shows that name as text

### R5: The documents

Spec: none

The README says, where it describes `egon run`, `egon watch` and the page, that each shows what
the run is doing now. What's next records the change. The review decides this by reading them
against R1 to R4.

## Stop conditions

- The page cannot show the activity with the parts its design has, or needs a script it does not
  have: stop and name what is missing.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 37
fix_rounds: 1
tokens: 11181509
cost_usd: 10.63
session_seconds: 1504
stopped: 0
```

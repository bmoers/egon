---
id: "0034"
title: a state that waits for a person is said again every notify_repeat minutes
origin: owner
depends_on: []
touches:
  - core/run.ts
  - core/channels.ts
  - core/runstate.ts
  - core/i18n.ts
  - core/local-channel.ts
  - core/dashboard.ts
  - templates/egon.local.md
  - test/run.test.ts
  - test/autonomous.test.ts
  - test/telegram.test.ts
  - test/local-channel.test.ts
  - test/dashboard.test.ts
  - test/i18n.test.ts
  - docs/architecture/ADR-008-questions-and-channels.md
  - README.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: medium }
ready_by: bmoers
---

## Goal

A person who missed the first notice hears again that an FR waits for their approval or merge,
or that the queue is halted: while the state lasts and a run is there to see it, the run says it
again every `notify_repeat` minutes, marked as a repeat with since when, and stops once the
state is over. What ADR-008 §2.3 promises and what the core does are the same afterwards.

## Context

- ADR-008 §2.3 (`docs/architecture/ADR-008-questions-and-channels.md`, line 308): "As long as
  the state lasts, the core repeats the notice every `notify_repeat` minutes." The code does
  this for one case only:
  - The reminder of an open question: `awaitAnswer` in `core/channels.ts` (lines 270 to 280)
    sends a notice of the kind `question` every `repeatMinutes`, which `core/run.ts` (line
    1059) fills from `notifyRepeat`.
  - Apart from it, an autonomous run says the same unexpected end again once a day, with since
    when (`failureRecord` and `REMIND_MS` in `core/run.ts`, lines 271 to 320; the notice
    carries `since`). That is a rule of its own and not `notify_repeat`.
- `notify_repeat` is a key of the local settings `.claude/egon.local.md`, not of the profile:
  a positive whole number of minutes, by default 60 (`core/local.ts`, line 123). The template
  calls it "minutes between reminders while a question is open" (`templates/egon.local.md`,
  line 13). `egon host install` writes it into an autonomous project's settings
  (`core/host/install.ts`, line 102).
- A run that watches looks at GitHub every two minutes (`watchSeconds: 120`, `pause` and
  `settle` in `core/run.ts`, lines 381 to 436). It watches when `watch` is not `false` and it
  was not started with `--once`; an autonomous run always watches (line 430). Each look finds
  the same state and would say the same notice: `QuietRepeats` (lines 330 to 356) leaves out a
  notice the look before sent, by kind, FR and line, until this look has sent something new.
  So a watching run says "waits for approval" once, however long it waits
  (`test/run.test.ts`, "watch: merge manual waits for the merge, says so once").
- Which run is still there in each state, read in `core/run.ts`:
  - `waiting_approval` (lines 1281 to 1309, and line 1793 for a blocking pull request): the
    end `waiting_approval` is one that watching waits out (`WATCHED`, line 328). A watching
    run, attended or autonomous, lives on and finds the state at every look. A run with
    `--once` or `watch: false` ends there, and so does `egon implement finish`
    (`driveConversation`): nothing is left that could repeat.
  - `halted` (lines 1805 to 1808, and `runRefusal`, lines 231 to 241 and 392 to 401): attended,
    a halt ends the run, watching or not (`settle`, line 433, and line 607), and the next
    `egon run` says it once and ends as refused (line 398). Autonomous, the run lives on: after
    a restart it waits in the loop of line 392 and finds the halt at every look; in the run
    that halted, it looks again every two minutes too, but sends no notice there, because the
    halted FR is `failed` in the run state and `driveSteps` (line 990) returns without one.
    The halt lasts until `egon resume` (`clearHalt`, `core/commands/resume.ts`).
  - `stopped` (`stopFr`, lines 1741 to 1761): the notice goes out once, and the same call goes
    on with the blocking pull request (`driveBlock`). Merged, `finishBlock`
    (`core/steps/block.ts`) moves the FR's run state aside and the run takes the next FR: it
    holds no state of the stop any more, and no look finds it again. While the blocking pull
    request waits for a person, each look says `waiting_approval` for that FR (line 1793).
- A notice is recorded in the run's events before any channel gets it (`notifyAll`,
  `core/channels.ts`, lines 179 to 197), without `since`. The local page keeps the last 50
  notices of this run and reads the last 50 recorded ones of earlier runs
  (`core/local-channel.ts`, `MAX_NOTICES`, `readNoticeEvents` in `core/runstate.ts`).
- Telegram appends "Unchanged since <time> UTC." (`tg.sameSince`, English and German, in
  `core/i18n.ts`) to the message of any notice that carries `since` (`core/telegram.ts`, line
  317). The message itself is egon's own text per kind (`tg.notice`).
- The specs this FR keeps to: `docs/specs/channels/notices/spec.md` ("What Telegram sends is
  egon's own text", "Every channel gets every notice, and a channel that fails stops nothing",
  "A desktop notification says the kind and the FR, in the person's language"),
  `docs/specs/channels/local-page/spec.md` ("Settled notices fold away", "The page lists the
  notices of this run and of earlier runs") and `docs/specs/instances/reservation/spec.md`
  ("Each reservation left behind is named once": "There is no reminder after a time.").
- FRs it builds on and must not undo: 0003 (notices of earlier runs), 0009 (settled notices
  fold), 0029 (a reservation left behind over Telegram, once per reservation).

## Scope

- In `egon run`, for a run that watches: a notice of the kinds `waiting_approval` and `halted`
  that a look finds again is sent again once `notify_repeat` minutes have passed, as a repeat
  with since when.
- Autonomous, the run that halted says the halt again too, not only a run started after it.
- The record of a repeat in the run's events carries since when.
- On the local page, a repeat takes the place of what it repeats.
- ADR-008 §2.3, the comment in `templates/egon.local.md`, the README and What's next.

## Out of scope

- A repeat where no run lives: an attended run that ended (`--once`, `watch: false`, a halt,
  `egon implement finish`). Nothing is started to say a notice; the next `egon run` says the
  state once, as today.
- An FR that lies in `blocked/` after its blocking pull request is merged: the run holds no
  state of it, and it is not said again. `egon status`, the blocking pull request and the FR's
  file show it.
- The kinds `failed` and `waiting` (FRs on `Failed`, a red base, a pin, a local env file): said
  once per look that changes, as today; the daily reminder of an unexpected end stays as it is.
- The reminder of an open question: unchanged.
- Quiet hours, a last repeat after some time, a setting per kind or per channel.

## Requirements

### R1: A state that waits for a person is said again

Spec: channels/notices, added

A run that watches (attended with `watch` not `false` and without `--once`, and every autonomous
run) says a notice of the kind `waiting_approval` again while the state lasts: when a look finds
the same notice as before (the same kind, FR and line) and `notify_repeat` minutes of the local
settings have passed since it was last sent. The state is over when a look does not find it any
more: the pull request is merged or closed, the approval is there, or the reason is another one.
Another line is a new notice: it goes out at once, and the minutes count from it. This holds for
an FR's own pull request and for a blocking pull request that waits for a person alike; the
notice `stopped` itself is sent once.

A notice sent again while its state lasts is a repeat, whether the minutes passed or the look
sent it for another reason. A repeat carries, as data, since when: the time this run first sent
the notice. Its line is the first notice's line with egon's words that it is unchanged since
that time; its FR, next step, link and further text are the first notice's. Its record in the
run's events has that time too. A repeat is a notice of its own: it goes to every channel, also
to one that failed to send the one before, and each channel treats it as a notice of its kind.

A run that ends where the state begins repeats nothing.

#### R1.1: An FR waits for a merge

- **WHEN** the profile says `merge: manual`, `notify_repeat` is 60, a watching run's FR 0001
  waits for the merge, and the run has looked every two minutes for 62 minutes
- **THEN** the channels got two notices of the kind `waiting_approval` for FR 0001
- **AND** the second carries the time of the first as since when, holds the first one's line
  and that time in its line, and has the first one's next step and link

#### R1.2: Before the time

- **WHEN** the same run has looked for 58 minutes
- **THEN** the channels got one notice of the kind `waiting_approval`

#### R1.3: Again and again

- **WHEN** the same run has looked for 122 minutes
- **THEN** the channels got three such notices, and the second and the third carry the time of
  the first

#### R1.4: The state is over

- **WHEN** a person merges the pull request after the first repeat, and the run looks for
  another 62 minutes
- **THEN** no further notice of the kind `waiting_approval` goes out, and the notice `merged`
  carries no since when

#### R1.5: Another number of minutes

- **WHEN** `notify_repeat` is 10 and the run has looked for 12 minutes
- **THEN** the channels got two notices of the kind `waiting_approval`

#### R1.6: A blocking pull request waits

- **WHEN** a stop blocks FR 0001, its blocking pull request waits for a person, and a watching
  run has looked for 62 minutes
- **THEN** the channels got one notice of the kind `stopped` and two of the kind
  `waiting_approval` for FR 0001, the second of them a repeat

#### R1.7: The record

- **WHEN** a repeat went out
- **THEN** the newest notice in the run's events is of the kind `waiting_approval` and has the
  time of the first notice as since when

#### R1.8: A run that ends

- **WHEN** `egon run --once` reaches an FR that waits for a merge
- **THEN** it sends one notice of the kind `waiting_approval` and ends

### R2: A halt is said again where the run lives on

Spec: channels/notices, added

An autonomous run says the notice of the kind `halted` again every `notify_repeat` minutes as
long as the queue is halted, as a repeat like the one of an approval: with the time this run
first said the halt as since when, and the halt's reason in its line. This holds for the run in
which the queue halted and for a run started while it is halted. After `egon resume` nothing is
said again. Attended, a halt ends the run: `egon run` says it once at each start and repeats
nothing.

#### R2.1: Started while halted

- **WHEN** the queue is halted, `notify_repeat` is 60, and an autonomous run has looked every
  two minutes for 62 minutes
- **THEN** the channels got two notices of the kind `halted`, the second with the time of the
  first as since when

#### R2.2: The run that halted

- **WHEN** an autonomous run merges FR 0001, `post_merge` fails, and the run looks for another
  62 minutes
- **THEN** the channels got two notices of the kind `halted`, the second with the time of the
  first as since when and the reason of the halt in its line

#### R2.3: Within the time

- **WHEN** the queue is halted and an autonomous run has looked for six minutes
- **THEN** the channels got one notice of the kind `halted`

#### R2.4: Attended

- **WHEN** an attended, watching run merges FR 0001 and `post_merge` fails
- **THEN** it sends one notice of the kind `halted` and ends

### R3: What is said once stays said once

Spec: channels/notices, added

Only the kinds `waiting_approval` and `halted` are said again by `notify_repeat`. A watching
run does not repeat a notice of the kinds `started`, `stopped`, `merged`, `info`, `waiting`,
`updated` or `tools` however long it looks: not that there is nothing to take, not an FR built
elsewhere, and not a reservation left behind, which is named once per reservation. The reminder
of an open question and the daily reminder of an unexpected end keep their own rules.

#### R3.1: Nothing to take

- **WHEN** a watching run has nothing to take and has looked for 62 minutes with `notify_repeat`
  at 60
- **THEN** the channels got one notice that there is nothing to take

#### R3.2: A reservation left behind

- **WHEN** another instance's reservation looks left behind and a watching run has looked for
  62 minutes
- **THEN** the channels got one notice that carries that reservation

#### R3.3: A red base

- **WHEN** `verify` is red on the base, every try is used, and a watching run has looked for
  another 62 minutes
- **THEN** no further notice of the kind `waiting` goes out

### R4: Telegram sends a message for the kinds a person acts on or waits for

Spec: channels/notices, changed

| Kind               | The message says                                                                       |
| ------------------ | -------------------------------------------------------------------------------------- |
| `started`          | that egon works on the FR, on which Mac, and the FR's title; the FR's file as the link |
| `stopped`          | that the FR stopped, and where the details are                                         |
| `waiting_approval` | that the FR waits for approval                                                         |
| `failed`           | that the FR, or the run, is Failed, and where the details are                          |
| `merged`           | that the FR is merged                                                                  |
| `halted`           | that the queue is halted, and where the details are                                    |
| `question`         | that the question about the FR is still open                                           |
| `waiting`          | what the run waits for, until when no FR starts, and where the details are             |
| `updated`          | that egon follows the pin and which release runs from now on                           |
| `tools`            | which tools were updated, what failed, what waits for a person; nothing without news   |
| `info`             | nothing, but for the two cases below                                                   |

A notice of the kind `info` goes to Telegram in two cases only: a pull request of an FR was
closed without a merge (the pull request's number, the FR, the Mac, and the two commands that
rebuild or block the FR), and reservations left behind. A repeat of a state that waits for a
person, and a reminder of a failure that still lasts, is the message of its kind and adds, in
egon's own words, since when it is unchanged: a time, nothing of the notice's line. The title of
a started FR is one line of the FR's front matter.

#### R4.1: Nothing to take

- **WHEN** the run says, as an `info`, that there is nothing to take
- **THEN** Telegram sends nothing

#### R4.2: A start

- **WHEN** the run begins on FR 0004 "Dark mode" on a Mac named `studio`
- **THEN** the message says that egon is working on FR 0004 on `studio`, with the title, and
  the link to the FR's file on GitHub below

#### R4.3: A closed pull request

- **WHEN** pull request #12 of FR 0004 was closed without a merge
- **THEN** the message names #12, FR 0004, the Mac, and `egon resume 0004 --rebuild` and
  `egon resume 0004 --block`

#### R4.4: A repeat of an approval

- **WHEN** a repeat of the kind `waiting_approval` for FR 0004 goes out, first said at 09:00
  UTC, with a line that names a file, and the FR has a pull request
- **THEN** the message says that FR 0004 is waiting for approval and that this is unchanged
  since 09:00 UTC, with the pull request's link on a line of its own
- **AND** nothing of the line is in it

#### R4.5: A repeat of a halt, in German

- **WHEN** a repeat of the kind `halted` goes out and the person's language is German
- **THEN** the message is the German text of a halt with where the details are, and the German
  words for unchanged since that time

### R5: A notice said again shows once on the page

Spec: channels/local-page, added

On the local page a repeat takes the place of the notice it repeats and of the repeats before
it: a state said several times is one notice in the list, with the newest repeat's time, line
and next step. What it replaced is neither in the list nor under "Earlier". This holds for the
notices of this run and for the recorded ones of earlier runs, so repeats never push other
notices out of the 50 the page shows.

#### R5.1: Two repeats

- **WHEN** the run said that FR 0004 needs approval and repeated it twice
- **THEN** the page's notices have one "Needs approval" for FR 0004, with the line of the
  second repeat, and no "Earlier"

#### R5.2: Then merged

- **WHEN** FR 0004 is merged after that
- **THEN** "Merged" is in the list and "Earlier (1)" holds the one "Needs approval"

#### R5.3: An earlier run that repeated for days

- **WHEN** an earlier run recorded ten notices about other FRs, then a notice that FR 0004
  needs approval and 60 repeats of it, and a new run starts
- **THEN** the page shows FR 0004's state once and the ten other notices

### R6: The documents

Spec: none

ADR-008 §2.3 says what the core does instead of its one sentence: which kinds are said again
(`waiting_approval`, `halted`, and the reminder of an open question), that only a run that
lives on can say something again (a watching run; for a halt an autonomous one), that a repeat
names since when, that a stop is said once and its blocking pull request repeats as an
approval, and that `info`, a reservation left behind among them, is never repeated. The comment
of `notify_repeat` in `templates/egon.local.md` names both uses. The README says in a sentence,
where it describes a run that waits, that it says so again every `notify_repeat` minutes, and
What's next records the change. The review decides this by reading them against R1 to R5.

## Stop conditions

- The run that halted cannot tell at a look that the queue is still halted without a change to
  how a halt or a `Failed` FR is kept in the run state: stop and name it.
- Recognising a repeat among the recorded notices of earlier runs needs more than one added
  field in a record of the run's events: stop and name it.

## Owner checklist

- After the merge: in the sandbox, with `merge: manual` and `notify_repeat: 3` in the local
  settings, let `egon run` take one FR and leave its pull request open for ten minutes.
  Telegram gets the message that the FR waits for approval, then about every three minutes the
  same with "Unchanged since …"; the page shows one "Needs approval"; after the merge nothing
  more comes.
- After the merge: put `notify_repeat` back.

## Implementation notes

```metrics
duration_minutes: 61
fix_rounds: 1
tokens: 10734992
cost_usd: 11.31
session_seconds: 2086
stopped: 0
```

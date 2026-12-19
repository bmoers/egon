---
id: "0028"
title: An instance waits with an FR whose touches overlap those of an FR built elsewhere, and names a reservation left behind
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - docs/architecture/
  - README.md
  - CLAUDE.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

Two instances that build at the same time do not start two FRs whose `touches` overlap, and a
reservation nobody works on any more is noticed by the people who could free it.

## Context

- ADR-013 §2.6 (overlap) and §2.7 (a reservation left behind), accepted on 2026-12-18. Built
  before this: the instance's name and the reservation commit (FR 0024), a block that keeps its
  reservation (FR 0025), `ready_by` and `take` (FR 0026).
- `core/elsewhere.ts` (`branchesElsewhere`) gives every `fr/<id>` on origin that is not open
  here, with the instance and the date of its reservation commit; the run keeps the list in the
  run state (`elsewhere.json`) and names it once.
- `core/queue.ts` (`queueView`) decides which FRs are eligible: it knows `depends_on` (waiting),
  problems (refused) and someone else's FRs (others).
- `core/touches.ts` has the form of a `touches` entry: a file, or a folder ending in `/`.
- Today two instances may reserve two FRs that both name `src/price.ts`. The second to merge is
  behind the base: the core merges the base in, and where both changed the same place, a
  conflict round follows, which is a build session and one of the FR's fix rounds.
- The review after a merge of the base that changes more than FR files runs in full
  (`core/run.ts`, step 8; ADR-004 §2.7), with or without a conflict. So the rule does not save
  that review; ADR-013 §2.6 says it does.
- Today a `fr/<id>` whose machine is gone stays for good: every other instance says "built
  elsewhere" once and never again.
- Measured on the 26 FRs in `docs/features/done/` (2026-12-19, 325 pairs): 296 pairs overlap
  when a file counts that the other FR names or has in a folder it names; counting two folders
  that contain each other adds none, since no FR names folders alone. `core/`, `test/`,
  `README.md` and `docs/whats-next.md` are each in about half of the FRs.

## Scope

- When two FRs' `touches` overlap, and the queue's rule for it.
- The notice, `egon next`, and the line for a person who names such an FR.
- A reservation elsewhere older than 24 hours without an open pull request: the notice and
  `egon doctor`.
- ADR-013's status and §2.6, the index, README, What's next.

## Out of scope

- Any takeover: an instance never frees, drives or pushes onto someone else's reservation
  (ADR-013 §2.7).
- A heartbeat, or any state beside the branch and its pull requests.
- The paths an FR really changed: only `touches` on the base are compared.
- A setting that turns the rule off or narrows it: a person who names an FR is the way past
  it (R3).

## Approach

- **One rule, folders included** (Boris, 2026-12-19). An entry covers another when both are the
  same, or when it is a folder and the other lies below it. Two FRs overlap when an entry of
  one covers an entry of the other, in either direction: the same file, a file in the other's
  folder, the same folder, a folder in the other's folder. This is ADR-013 §2.6 as written.
- The rule saves a conflict round. It is not what keeps the base correct: the gate, the
  catch-up and the review are (ADR-013 §2.6). So it may be wrong in both directions, and a
  person who names an FR is never refused by it.
- It is wide on purpose. A project whose FRs all name `src/` builds nearly one after the other
  across its instances; `egon next` says what waits for what, and finer `touches` are the way
  to more at the same time.
- The age of a reservation is its reservation commit's date. A branch without one has no age
  and is never called left behind.

## Requirements

### R1: When two FRs overlap

An entry of `touches` covers another when they are equal, or when it ends in `/` and the other
starts with it. Two FRs overlap when an entry of one covers an entry of the other. The result
names the covered entries, each once, sorted. Where people read them (`egon next`, a notice, the
line for a person who names an FR), a control character or a line break in an entry is written
out as `\uXXXX`.

#### R1.1: The same file

- **WHEN** one FR has `touches: [src/price.ts, test/price.test.ts]` and the other
  `[src/price.ts]`
- **THEN** they overlap in `src/price.ts`

#### R1.2: A file in the other's folder

- **WHEN** one FR has `[src/billing/]` and the other `[src/billing/tax.ts]`
- **THEN** they overlap in `src/billing/tax.ts`

#### R1.3: Folders

- **WHEN** one FR has `[src/, docs/a.md]` and the other `[src/billing/, docs/b.md]`
- **THEN** they overlap in `src/billing/`

#### R1.4: Nothing shared

- **WHEN** one FR has `[src/billing/, docs/a.md]` and the other `[src/bill.ts, docs/b.md]`
- **THEN** they do not overlap

### R2: The queue waits with an overlapping FR

An eligible FR whose `touches` overlap those of an FR that is reserved on origin, not open here,
and in `ready/` on the base, is not taken: it waits, named with the FR it waits for and the
entries. It is neither refused nor someone else's, and it does not hold the queue: the run takes
another FR that is free. An FR reserved elsewhere that is not in `ready/` on the base (built
from `draft/`) is not compared. The run names waiting FRs once, when the set changes.

#### R2.1: Waits

- **WHEN** FR 0015 is reserved elsewhere and names `src/price.ts`, and FR 0016 in `ready/` names
  `src/price.ts` too
- **THEN** the run does not reserve 0016, and says once that 0016 waits for 0015 because of
  `src/price.ts`

#### R2.2: Another FR is free

- **WHEN** besides that, FR 0017 names `docs/tax.md` alone
- **THEN** the run builds 0017

#### R2.3: Goes on

- **WHEN** `fr/0015` is gone from origin at the next look
- **THEN** 0016 is eligible

#### R2.4: Built from a draft elsewhere

- **WHEN** `fr/0020` is reserved elsewhere and FR 0020 is in no folder of the base
- **THEN** no FR waits for it

#### R2.5: Folders

- **WHEN** 0015 names `src/` and 0016 names `src/billing/`
- **THEN** 0016 waits for 0015 because of `src/billing/`

### R3: Shown, and never a refusal for a person

`egon next` lists such an FR as "waiting: <id> on <id> elsewhere (<entries>)". `egon implement
start <id>` and `egon reserve <id>` take the FR all the same and say in one line which FR
elsewhere overlaps it in which entries.

#### R3.1: next

- **WHEN** the situation of R2.1
- **THEN** `egon next` has the line `waiting: 0016 on 0015 elsewhere (src/price.ts)`

#### R3.2: A person names it

- **WHEN** a person runs `egon implement start 0016` in the situation of R2.1
- **THEN** it is reserved, and the output names 0015 and `src/price.ts`

### R4: A reservation left behind

A reservation elsewhere whose reservation commit is older than 24 hours, whose FR is not in
`done/` on the base, and whose FR has no open pull request (from `fr/<id>` or from
`fr/<id>-block`), is left behind. The run names it
once, with its instance, its date and the two ways on: on the machine that holds it, `egon
resume <id> --rebuild` or `egon implement cancel <id>`; where that machine is gone, deleting
`fr/<id>` on origin. `egon doctor` warns the same. Nothing is deleted, and the FR stays not
eligible.

#### R4.1: Old, no pull request

- **WHEN** `fr/0015` was reserved by `mona` 30 hours ago and has no open pull request
- **THEN** the run names it once as left behind, with `mona` and the date, and `egon doctor`
  has one warning for it

#### R4.2: Old, in review on GitHub

- **WHEN** it has an open pull request
- **THEN** it is not named as left behind

#### R4.3: Old, being blocked

- **WHEN** an open pull request from `fr/0015-block` exists
- **THEN** it is not named as left behind

#### R4.4: Young

- **WHEN** it was reserved 23 hours ago
- **THEN** GitHub is not asked for its pull requests, and it is not named as left behind

#### R4.5: Without a reservation commit

- **WHEN** the branch has no reservation commit
- **THEN** it is never named as left behind

#### R4.6: Merged

- **WHEN** it was reserved 30 hours ago, a person merged its pull request, and FR 0015 lies in
  `done/` on the base while `fr/0015` is still on origin
- **THEN** it is not named as left behind, and GitHub is not asked for its pull requests

### R5: The documents

ADR-013 §2.6 says when two FRs overlap (R1), and that the rule saves the conflict round, not
the review; its status and the index say that the ADR is built but for the run of two
instances; README and What's next say it. The review decides this by reading them against R1
to R4.

### R6: Checks

`node --test 'test/*.test.ts'`, the type check and `claude plugin validate .` pass.

## Stop conditions

- A requirement here can only be met by deleting, moving or pushing onto a `fr/<id>` this
  instance did not reserve: stop and name it (ADR-013 §2.7).

## Owner checklist

- Before the release, in the sandbox: two checkouts with two instance names, at the same time.
  The first holds an FR; the second names it as built elsewhere, waits with an FR whose
  `touches` overlap, and builds a third that is free. This is the run of two instances ADR-013
  section 5 left open.
- After the release: nothing to set. A project whose FRs often name the same file or folder
  will see its instances wait for each other; that is the rule, `egon next` says what waits
  for what, and finer `touches` let more be built at the same time.

## Review record

- Built in conversation with Boris on 2026-12-19. The draft counted files only; measured on
  the 26 finished FRs, files alone already overlap in 296 of 325 pairs and folders add none, so
  the one rule with folders was decided ("Weg 1").
- No review session ran: egon's own repository has no profile.
- `/code-review high` on the branch, 2026-12-19, in the conversation that built it: one
  important finding and three small ones, all fixed. A merged FR whose branch is still on
  origin was called left behind (now R4.6: an FR in `done/` on the base is not); control
  characters in a `touches` entry reached the terminal and the notices (now written out);
  `egon doctor` showed an error of the area `instance` where GitHub did not answer (now a
  warning); the test of R2.3 did not read origin's branches (now through `egon next`).
- `/security-review` on the branch before those fixes, by a subagent that had not seen the
  build, reading only: no finding. From below its bar: C1 control characters are written out
  too. It noted that one branch of an FR with broad `touches` now holds every overlapping FR
  of the other instances; that is the rule, and the notice after 24 hours is what answers it.
- Known and left: Telegram does not send notices of the kind `info`, so on an autonomous Mac
  the notice of a reservation left behind reaches nobody but through `egon doctor` and
  `egon status`. The page does not show "left behind" either.

## Implementation notes

- **Overlap** (R1): `overlap` in `core/touches.ts`, on `covers`, which says the same for an
  entry as for a path.
- **Queue** (R2): `queueView` has `overlapping` beside `eligible`; `overlapsElsewhere` in
  `core/queue.ts` reads the FRs reserved elsewhere from the FR set of the base, which had them
  all along. The run names the set once (`waitsForElsewhere`) and in the line of its end.
- **A person** (R3): `egon next` prints the line; `egon reserve` takes an FR that is
  `overlapping`; `startConversation` works the overlap out before it reserves, and both print
  `overlapNote`.
- **Left behind** (R4): `oldReservation` and `leftBehind` in `core/elsewhere.ts`; merged is
  `doneAt` of `core/steps/release.ts`. The run keeps GitHub's answer for 15 minutes (`judged`
  in `core/run.ts`) and writes `left-behind-unknown` where GitHub does not answer;
  `ElsewhereFr` has `left`, which `egon status` shows.
- **Tests:** `test/overlap.test.ts`, and the instance test in `test/doctor.test.ts`. Three
  tests of FR 0024 gave two FRs the same `touches`; the one reserved elsewhere has its own now.
- **Beside the FR:** the test `cycle: nothing answers in time` failed under load with a wait of
  800 ms and of 5 s; its first probe now waits until `up` has printed. And a bug of the core the
  whole suite showed once under load (Boris: in this branch): `signalGroup` in
  `core/wrap/proc.ts` threw `EPERM` from the close handler of a command it had ended, which
  macOS answers for a process group that holds only a zombie. It is no error there now, and
  `test/proc.test.ts` has a command that leaves exactly that.
- **The owner checklist** ran on 2026-12-19 in the open sandbox, with two checkouts on one Mac;
  `CLAUDE.md` has what it showed. Not run: two people on two machines.

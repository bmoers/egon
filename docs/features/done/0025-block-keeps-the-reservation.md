---
id: "0025"
title: A block keeps the FR reserved until its blocking pull request is merged, and three corrections to the instance's name
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - docs/architecture/
  - docs/whats-next.md
  - README.md
new_dependencies: []
---

## Goal

An FR that egon blocks stays reserved until it lies in `blocked/` on the base, so no other
instance takes it in between; and a person without a name for their checkout, or with GitHub
out of reach for a moment, is told what is the matter instead of something else.

## Context

- ADR-013 §2.7 has the first as an open point, found by the code review of FR 0024
  (`docs/features/done/0024-reservation-commit-and-instance.md`, review record), which also
  lists the three corrections here.
- `core/steps/block.ts`: `block()` closes the FR's pull request, deletes `fr/<id>` on origin
  (`dropOwnBranch`), keeps the work on `fr/<id>-blocked-<n>` and opens the blocking pull request;
  `finishBlock` runs once that is merged. Until then the FR lies in `ready/` on the base without
  a branch, which is what another instance takes as eligible (ADR-002 §2.3 no. 3).
- ADR-005 §2.2 has the order today: "delete the remote branch of the reservation" with the
  block.
- `core/instance.ts`: `personLogin` returns undefined for every failure of `gh api user`;
  `instanceName` then refuses with "gh has no login". `reserve` resolves the name again on its
  own. In `core/run.ts` the refusal ends the run through the handler for unexpected errors.
- `core/commands/next.ts` reads the name through `instanceName`, which reads the local settings.
- `gh` ends with 4 where a command needs a login (`gh help exit-codes`, gh 2.106.0, read
  2026-12-18).

## Scope

- The order of a block: the reservation goes with `finishBlock`, not with `block()`.
- `personLogin`: no login is told apart from a failure.
- One name per run: `reserve` takes the run's.
- `egon run` without a name ends as a refusal.
- `egon next` does not fail on the name.
- ADR-005 §2.2 and ADR-013 §2.7, What's next.

## Out of scope

- `ready_by` and `take` (ADR-013 §2.2, §2.3): the next FR.
- The page's section "Built elsewhere" against the style guide: a person's task first (the
  style guide), then a change of its own.
- Any takeover of a reservation.

## Approach

- The reservation is what keeps others away, so it stays as long as the FR is not where it
  belongs. Nothing else of a block changes: the pull request is closed, the work is kept on
  `fr/<id>-blocked-<n>`, the blocking pull request is opened from the base.
- Where the blocking pull request is closed without a merge, the ways on are the ones of
  ADR-005 §2.2 (`egon resume <id> --block` or `--rebuild`); each ends in `finishBlock` or
  `releaseFr`, and the reservation goes there.

## Requirements

### R1: The reservation outlives the block until it is merged

`block()` leaves `fr/<id>` on origin. `finishBlock` deletes it, while it is this instance's own
(`dropOwnBranch`), before it moves the run state aside. A block made by an earlier release, whose
branch is gone already, finishes as before.

#### R1.1: While the blocking pull request is open

- **WHEN** an FR was blocked and its blocking pull request is not merged yet
- **THEN** `fr/<id>` exists on origin at or after this instance's reservation, and another
  instance's `egon next` lists the FR as reserved elsewhere, not as eligible

#### R1.2: Merged

- **WHEN** the blocking pull request is merged and the run finishes the block
- **THEN** `fr/<id>` is gone on origin, the FR lies in `blocked/`, and the work is on
  `fr/<id>-blocked-<n>`

#### R1.3: Someone else's meanwhile

- **WHEN** `fr/<id>` on origin is another instance's reservation when the block finishes
- **THEN** it stays, and the event `branch-left` says so

#### R1.4: Closed, then let go

- **WHEN** the blocking pull request was closed without a merge and a person runs
  `egon resume <id> --rebuild`
- **THEN** the FR is released and `fr/<id>` is gone on origin

#### R1.5: A block from before

- **WHEN** the block state is from a release that deleted the branch at once
- **THEN** `finishBlock` finishes without a failure

### R2: No login is not a failure

`personLogin` returns no login only where `gh` says so: it ends with 4, or GitHub answers 401.
A time limit, any other end without an answer, and any other status are a failure with gh's or
GitHub's words; `instanceName` passes it on and does not speak of a login.

#### R2.1: Not logged in

- **WHEN** `gh api user` ends with 4
- **THEN** `instanceName` refuses with `gh auth login` and `instance`, as today

#### R2.2: GitHub out of reach

- **WHEN** `gh api user` ends with 1 without an answer, or its time limit is reached
- **THEN** the error says that GitHub could not be asked who the person is, with gh's words, and
  names no login

### R3: One name per run

`egon run` resolves the name once, at its start, and `reserve` uses that one; `egon reserve` and
`egon implement start` resolve it once each.

#### R3.1: A run reserves two FRs

- **WHEN** a run reserves two FRs one after the other
- **THEN** `gh api user` was asked once

### R4: Without a name, a refusal

`egon run` without a name ends as refused, with the error's steps on the terminal; nothing goes
to the channels as an unexpected error, and no last failure is recorded.

#### R4.1: No name

- **WHEN** attended, no `instance`, `gh` ends with 4
- **THEN** `egon run` ends with the exit code of a refusal, the channels got no notice, and
  `egon status` names no last failure

### R5: `egon next` shows the queue whatever the name

Where the name cannot be had (no login, local settings that do not parse, GitHub out of reach),
`egon next` lists every branch that is not open here as reserved elsewhere and none as this
instance's, and says in one line why.

#### R5.1: Local settings that do not parse

- **WHEN** `.claude/egon.local.md` has an unknown key
- **THEN** `egon next` shows the queue and ends with 0

### R6: The documents

ADR-005 §2.2 says when the reservation goes; ADR-013 §2.7 has the point decided and built;
What's next drops it from "Not yet". The review decides this by reading them against R1.

### R7: Checks

`node --test 'test/*.test.ts'`, the type check and `claude plugin validate .` pass.

## Stop conditions

- Keeping the reservation makes a step of a block fail that passes today (the closing of the
  pull request, the blocking pull request, its merge): stop and name it.

## Owner checklist

- Before the release, in the sandbox: one FR that stops (a scope stop), from the block to
  `blocked/`; `fr/<id>` is on origin while the blocking pull request is open and gone after.
  Done on 2026-12-18 (sandbox-open #14): the branch was deleted four seconds after the merge.
- The style guide for the page, so the section "Built elsewhere" can be checked against it.

## Review record

- Built in conversation with Boris on 2026-12-18, from the code review of FR 0024 (egon #99).
  The way of R1 is ADR-013 §2.7's, decided by Boris with "build".
- No review session ran: egon's own repository has no profile. `/code-review high` on the branch,
  2026-12-18, in the conversation that built it: five small findings, no important one, all
  fixed. `egon reserve` resolves the name once (no test: the command needs an origin on GitHub,
  which the test world has not); a failure to ask GitHub names `instance` as the way on; ADR-013
  §2.7 counts an open blocking pull request, so a block that waits is not "left behind"; the
  run resolves the name before it prepares or fetches anything; the time limit of `gh api user`
  has its test.

## Implementation notes

- **Block** (R1): `block()` no longer touches `fr/<id>` on origin; `finishBlock` calls
  `dropOwnBranch` with the FR's run state before it moves that aside. The other ends of a block
  (`releaseFr` through `egon resume --rebuild`, a new block through `--block`) were as they are.
- **Login** (R2): `personLogin` runs `gh api -i user` itself and reads gh's end: 4 or HTTP 401 is
  no login, a time limit, another end without an answer and any other status are a `Failure`
  "GitHub could not be asked who you are".
- **One name** (R3): `reserve` takes the name as its last argument; `egon run` passes the one of
  its start, `egon implement start` asks gh once for the record and the reservation.
- **Refusal** (R4): `NoInstanceName`, a `Refused`, which `runQueue` passes on without a notice or
  a last failure.
- **next** (R5): every `EgonError` on the way to the name leaves it empty; one line says why.
- **Tests:** `test/block.test.ts`, `test/reservation.test.ts`; the fake GitHub's `userEnd`.
- **Live:** one FR that stops, in the open sandbox, as the app (CLAUDE.md, 2026-12-18). R2 to R5
  did not run live: the tests have them.

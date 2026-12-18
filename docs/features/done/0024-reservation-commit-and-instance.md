---
id: "0024"
title: The reservation is a commit that names its instance, and an FR reserved elsewhere is named with who holds it
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - templates/egon.local.md
  - skills/setup/SKILL.md
  - skills/build/SKILL.md
  - docs/architecture/
  - README.md
  - CLAUDE.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

Every `fr/<id>` on origin says which instance of egon reserved it and when, an instance never
pushes onto a reservation that is not its own, and a person sees in the run's notice, in
`egon status`, `egon next`, `egon doctor` and on the page who builds an FR elsewhere.

## Context

- ADR-013 (`docs/architecture/ADR-013-several-instances.md`), accepted on 2026-12-18. This FR
  builds its §2.1 (the name, not the login's rules), §2.4 and §2.5; the live check of its
  section 5 is what the reservation rests on.
- Since ADR-012 was built (`core/run.ts`, `reservedElsewhere`), a run leaves a `fr/<id>`
  without run state, local branch or folder of the FR here alone and names it once. It reads
  that from what lies here, and knows neither who nor since when.
- `core/steps/reserve.ts` creates `fr/<id>` at the base commit (`POST git/refs`), for
  `egon run` and for `egon implement start` alike. `core/steps/publish.ts` (`pushBranch`) is
  the one place that pushes `fr/<id>`.
- `core/checks/range.ts` (`branchCommits`) lists the branch's own commits; `verify`, the gate
  and `egon weakening` take its first one as the tests commit (ADR-004 §2.4 no. 3).
- `egon status` and the page read the run state only, without a fetch (`core/commands/status.ts`).
- `.claude/egon.local.md` is read by `core/local.ts`; unknown keys are refused.

## Scope

- `instance` in `.claude/egon.local.md` and its default.
- `reserve`: a commit through the API, the ref at it, the commit fetched, the worktree on it,
  the reservation in the run state.
- The reservation commit is not one of the branch's own commits for any check.
- The check of the reservation before every push of `fr/<id>` and whenever a run or
  `egon implement finish` looks at an FR of its own that is not merged.
- What a `fr/<id>` on origin without run state here is, read from its reservation commit, and
  where that is shown.
- The ADRs that change with it, the template, the setup and build skills, README, What's next.

## Out of scope

- `ready_by`, `take`, and what `egon ready` and `egon implement start` do with a login
  (ADR-013 §2.2, §2.3): the next FR.
- The overlap of `touches` and the notice after 24 hours (ADR-013 §2.6, §2.7): the FR after it.
- A run of two instances in the sandbox: with the last of the three.
- A takeover of someone else's reservation, in any form (ADR-013 §2.7).

## Approach

- The name of an instance is for people. The one rule that depends on a reservation, "this
  one is mine", goes by the commit's ID in the run state, never by the name.
- What another instance wrote into a commit message is data: the core reads it by a fixed
  pattern, shows it as one line and acts on nothing in it.
- `egon status` and the page stay without a fetch: the run records what it saw on origin, with
  the time it looked.

## Requirements

### R1: An instance has a name

`instance` in `.claude/egon.local.md` names the instance: letters, digits, `.`, `_` and `-`, at
most 39 characters, starting with a letter or a digit. Without it the name is `autonomous` in
autonomous operation, and attended the GitHub login of the person's own `gh` login, also where
the core acts as the app. Attended without `instance` and without a `gh` login, nothing is
reserved: `egon run`, `egon implement start` and `egon doctor` say so and name both ways out.
`egon doctor` shows the name.

#### R1.1: The default, attended

- **WHEN** `egon.local.md` has no `instance` and `gh` answers the login `mona`
- **THEN** the instance is `mona`

#### R1.2: The default, autonomous

- **WHEN** `operation: autonomous` and no `instance`
- **THEN** the instance is `autonomous`, and `gh` is not asked

#### R1.3: A name that is not one

- **WHEN** `instance: "a b"` or one of 40 characters
- **THEN** reading the local settings fails and names the key

#### R1.4: No name to be had

- **WHEN** attended, no `instance`, and `gh` has no login
- **THEN** `reserve` is refused before any call to GitHub but the one that asks who the person
  is, with `gh auth login` and `instance` named

#### R1.5: A conversation as the app

- **WHEN** `egon implement start` runs with `identity: app`
- **THEN** the conversation is recorded with the person's own login, never asked of GitHub with
  the app's token, which names no user

### R2: The reservation is a commit

`reserve` creates a commit through the API (`POST git/commits`: the base commit as its only
parent, the base commit's tree, the message `chore(fr): reserve <id>`, an empty line and the
trailer `Egon-Instance: <name>`), then `fr/<id>` at it (`POST git/refs`). Only the 201 of the
second call is the reservation. Then it fetches that one branch, lays the worktree out on the
commit, and keeps `reservation: { sha, instance, at }` in the run state; the event `reserved`
names the commit. `baseSha` stays the base commit.

#### R2.1: Reserved

- **WHEN** an FR is reserved
- **THEN** `fr/<id>` on origin is one commit ahead of the base with no file changed, its
  message has the trailer with the instance's name, the worktree's HEAD is that commit, and the
  run state has it as `reservation.sha`

#### R2.2: Taken

- **WHEN** `POST git/refs` answers 422
- **THEN** the FR is not reserved, as before, and no run state, worktree or branch is left here

#### R2.3: The commit is refused

- **WHEN** `POST git/commits` answers anything but 201
- **THEN** `reserve` fails, `POST git/refs` is not called, and nothing is reserved

#### R2.5: The commit cannot be fetched

- **WHEN** the ref answers 201 and three tries to fetch the commit fail
- **THEN** `reserve` deletes the ref it made, fails, and leaves no run state, worktree or branch;
  where the ref cannot be deleted either, the failure names the branch for a person to remove

#### R2.4: In conversation

- **WHEN** `egon implement start <id>` reserves
- **THEN** the same commit and run state as in R2.1

### R3: The reservation is not the branch's work

Where the oldest commit of the branch has a reservation's form (one parent, that parent's tree,
a reservation's message for this FR), `verify`, the gate and `egon weakening` leave it out: the
tests commit is the first after it, and "the branch has no commits" holds for a branch with the
reservation alone. By its form, since the gate has no run state, and such a commit changes no
file whoever made it. `verify` also wants it to be the reservation of the run state. A branch
without such a commit is judged as before.

#### R3.1: Tests first

- **WHEN** the branch is the reservation, a `test` commit and a `feat` commit
- **THEN** `verify` finds no problem with the commits, and the tests commit is the `test` one

#### R3.2: Only the reservation

- **WHEN** a build session committed nothing
- **THEN** `verify` says the branch has no commits

#### R3.3: A session that amends the reservation

- **WHEN** the branch's oldest commit is not the reservation of the run state any more
- **THEN** `verify` reports a rewritten history, as it does for a changed tests commit

### R4: An instance pushes only onto its own reservation

Before every push of `fr/<id>`, and whenever a run or `egon implement finish` looks at an FR of
its own that has no merged pull request and no blocking state, the core reads `fr/<id>` on
origin. A branch that is gone, or one that does not contain the reservation of the run state,
is `Failed`: nothing is pushed, the message says which of the two and, where the branch has a
reservation commit, whose it is and since when, and the FR's commits stay where they are. For
an FR whose run state has no `reservation` (reserved by an earlier release) the commit to be
contained is `baseSha`, and a reservation commit on its branch is someone else's.

Where egon lets an FR go (a block, a release, `finish`), it deletes `fr/<id>` on origin only
while the branch is this instance's own. `egon resume <id> --rebuild` lets an FR go whose branch
is gone or not its own: the run state is moved aside, the commits stay on a kept branch, and a
branch that is someone else's stays where it is. An FR built in a conversation is let go by
`egon implement cancel <id>`, also where it is in no folder of the base. The notice, `egon
status` and the page name the command that fits the FR, never "fix the cause, then resume".

#### R4.1: The branch is gone

- **WHEN** `fr/<id>` was deleted on origin while the FR was in work
- **THEN** the FR is `Failed`, no branch is created on origin, and the local commits exist

#### R4.2: Reserved again by someone else

- **WHEN** `fr/<id>` was deleted and reserved again, with another reservation commit on the
  same base commit
- **THEN** the FR is `Failed` before any push, and the message names the other instance

#### R4.3: Its own

- **WHEN** `fr/<id>` on origin is the reservation or descends from it
- **THEN** the push goes on as before

#### R4.4: Merged, branch deleted by GitHub

- **WHEN** the FR's pull request is merged and GitHub removed the branch
- **THEN** the run goes on with what follows the merge, without this check

#### R4.5: From an earlier release

- **WHEN** the run state has no `reservation` and `fr/<id>` on origin descends from `baseSha`
- **THEN** the push goes on; with the branch gone, `Failed` as in R4.1; with a reservation
  commit on the branch, `Failed` as in R4.2, also where that reservation lies on a base commit
  this checkout has not fetched

#### R4.6: Letting go

- **WHEN** an FR is `Failed` as in R4.2 and a person runs `egon resume <id> --rebuild`
- **THEN** the FR is released here, its commits are on `fr/<id>-blocked-<n>`, and the other
  instance's `fr/<id>` on origin is as it was

### R5: A branch on origin without run state here

For every `fr/<id>` on origin that has neither run state nor a blocking state here, the run
reads the branch's reservation commit: the oldest commit of the branch that is not on the base,
if it has one parent, its parent's tree, the header `chore(fr): reserve <id>` and a trailer
`Egon-Instance` with a name of R1's form. Then:

| The branch                                                             | It is                                  |
| ---------------------------------------------------------------------- | -------------------------------------- |
| names another instance                                                 | reserved elsewhere, by that instance   |
| names this instance                                                    | this instance's, its run state lost    |
| has no reservation commit; local `fr/<id>`, worktree or clone lie here | this instance's, its run state lost    |
| has no reservation commit; nothing of the FR lies here                 | reserved elsewhere, by someone unknown |

- Reserved elsewhere: never driven, never `Failed`, not eligible, and it does not hold the
  queue. Named once when the set changes: "FR 0015 is built elsewhere: <name>, since <time>".
- This instance's, its run state lost: with a reservation commit that names this instance, the
  run names it at its start, with the two ways out (restore the run state, or delete the branch),
  and goes on with other FRs. Without a reservation commit it stays `Failed`, as today.
- The run records what it saw (FR, instance, since, when it looked) in the run state, and
  removes an entry once the branch is gone.

#### R5.1: Someone else's

- **WHEN** `fr/0015` on origin was reserved by `mona`, and this instance is `autonomous`
- **THEN** the run names it once with `mona` and the commit's date, takes the next eligible FR,
  and names it again only when the set of such FRs changes

#### R5.2: Mine, run state lost

- **WHEN** `fr/0015` names this instance and there is no run state for 0015
- **THEN** the run says so once, does not end `Failed`, and takes another FR

#### R5.3: No reservation commit, nothing here

- **WHEN** `fr/0015` is at the base commit and nothing of FR 0015 lies here
- **THEN** it is reserved elsewhere, by someone unknown

#### R5.4: No reservation commit, a local branch

- **WHEN** `fr/0015` has no reservation commit and a local branch `fr/0015` exists
- **THEN** `Failed`, "run state missing", as today

#### R5.5: A message that only looks like one

- **WHEN** the oldest commit has the header of a reservation but changes a file, or its trailer
  holds a control character or 200 characters
- **THEN** the branch has no reservation commit (R5.3 or R5.4), and nothing of the trailer is
  shown

#### R5.6: After a catch-up

- **WHEN** another instance merged the base into its `fr/0015` and pushed
- **THEN** its reservation commit is still found

### R6: Where it shows

- `egon status` and the page list FRs reserved elsewhere under a heading of their own, with
  instance, since, and when the run last looked; without a run that looked, nothing.
- `egon next` says "reserved elsewhere: 0015 (<name>, since <time>)" for such a branch, in
  `ready/` or not, and "leftover branch" only for one that is this instance's.
- `egon doctor` warns about a reservation that names this instance without run state here, with
  the two ways out; a branch reserved elsewhere is no finding.
- Both languages of the core's catalog.

#### R6.1: status

- **WHEN** a run saw `fr/0015` reserved by `mona` and ended
- **THEN** `egon status` lists it under "Reserved elsewhere" with `mona`, and `--json` has it

#### R6.2: next

- **WHEN** `fr/0015` is reserved by `mona` and FR 0015 is built from `draft/` there
- **THEN** `egon next` names it as reserved elsewhere, not as a leftover branch

#### R6.3: doctor

- **WHEN** `fr/0015` names this instance and has no run state here
- **THEN** `egon doctor` has one warning for it; for a branch of `mona`'s, none

### R7: The documents say what is built

ADR-001 §2, ADR-002 §2.3 nos. 1, 2 and 5, ADR-003 §2.2 (`instance`), ADR-004 §2.4 nos. 1 and 3
and ADR-012 §2.2 say what this FR built; ADR-013's status and the index name what of it is built
and what is left; `templates/egon.local.md`, the setup skill, README and What's next know
`instance`, and the build skill tells a session to leave the reservation commit alone. The
review decides this by reading them against R1 to R6.

### R8: Checks

`node --test 'test/*.test.ts'`, the type check and `claude plugin validate .` pass. The fake
GitHub of the tests answers `POST git/commits` with a real commit in its origin.

## Stop conditions

- A requirement here can only be met by pushing onto, deleting or moving a `fr/<id>` this
  instance did not reserve: stop and name it (ADR-013 §2.7).
- The reservation needs a call the GitHub App's permissions do not cover (ADR-006 §2.3): stop
  and name it.

## Owner checklist

- Before the release, in the sandbox, from the branch: one FR as the app from reserve to merge;
  the squash commit on `main` carries no reservation commit. Done on 2026-12-18 (sandbox-open
  #12). A full run with `identity: user` was left out: it needs the sandbox's profile changed;
  `POST git/commits` and the ref at it were checked with the person's token instead.
- After the release: a second checkout with another `instance` beside a running FR; its
  `egon run` names the FR with the first instance's name, and `egon status` lists it.
- A client project whose CI checks commit messages against a list of scopes: `chore(fr)` is
  what finalize and a block use already.

## Review record

- Built in conversation with Boris on 2026-12-18, after ADR-013 was accepted (egon #98). No
  review session ran: egon's own repository has no profile. `node --test`, the type check,
  `claude plugin validate .` and one live run in the sandbox are the checks that ran.
- Decided while building, by Claude, for Boris to confirm: attended without `instance` and
  without a `gh` login nothing is reserved (R1.4), as ADR-013 §2.1 has it for `take: mine`.

- `/code-review high` and `/security-review` on egon #99, 2026-12-18, in the conversation that
  built it; the security review by a subagent that had not seen the build. Security: no finding.
  Code: eight findings. Fixed in the pull request: a reservation whose commit cannot be fetched
  is tried again and then taken back (R2.5); the way on for a lost reservation is named by the
  kind of FR, in the notice, `egon status` and the page (R4.6); an earlier release's FR reads a
  foreign reservation from the commits between its base commit and the branch, not relative to
  `origin/<base>` (R4.5). Left: `block()` frees `fr/<id>` before its blocking pull request is
  merged, so another instance can take the FR meanwhile (there before this FR); a failure of
  `gh api user` reads as "no login"; a missing name ends `egon run` as an unexpected error;
  `egon next` fails on local settings that do not parse; the page's new section was made
  without the style guide.

## Implementation notes

- **Name** (R1): `core/instance.ts` (`instanceName`, `personLogin`), `instance` in
  `core/local.ts`. `egon run` resolves the name once at its start; `reserve` resolves it before
  anything reaches GitHub. `egon implement start` records `conversation.by` from `personLogin`:
  `GET user` with an installation token answers 403, which made `start` fail as the app.
- **Reservation** (R2): `core/steps/reserve.ts` makes the commit (`POST git/commits`), the ref at
  it, fetches the one branch and lays the worktree out on the commit; `FrState.reservation`.
  `core/reservation.ts` has the message, `instanceIn`, `reservationOf`, `workCommits` and
  `reservationProblem`.
- **Checks** (R3): `workCommits` in `verify`, the gate and `egon weakening`.
- **Own reservation** (R4): `heldBranch` asks origin (`ls-remote`); `reservationProblem` in
  `driveSteps` at each look, before `publish` (the FR is Failed there, not an unexpected end of
  the run), and once more in `pushBranch`. `dropOwnBranch` replaces the plain `DELETE` of
  `fr/<id>` in `block`, `releaseFr` and `finish`: until then egon would have deleted a branch
  someone else had reserved again. `decideClosed` (`egon resume --rebuild`) takes the case.
- **Elsewhere** (R5, R6): `core/elsewhere.ts` (`whoseBranch`, `branchesElsewhere`) for the run,
  `egon next`, `egon reserve` and `egon doctor`; `elsewhere.json` in the run state
  (`core/runstate.ts`) for `egon status` and the page. `queueView` takes the set of branches that
  are not open here; `QueueView.elsewhere`. `egon doctor` fetches before it reads a reservation,
  which is read relative to `origin/<base>`.
- **Tests:** `test/reservation.test.ts`; the fake GitHub answers `POST git/commits` with a real
  commit in its origin and `GET user` per token.
- **Live:** one run as the app in the open sandbox, and the reservation's calls with a person's
  token (CLAUDE.md, 2026-12-18). The rest of the owner checklist is for after the release.

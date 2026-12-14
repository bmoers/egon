---
id: "0023"
title: The CI log reaches the fix round, red CI egon cannot explain is a question, and an FR egon did not end is let go
origin: owner
depends_on: []
touches:
  - core/
  - skills/build/SKILL.md
  - docs/architecture/ADR-004-autonomous-testing-and-review.md
  - docs/architecture/ADR-005-stop-conditions.md
  - docs/architecture/ADR-008-questions-and-channels.md
  - test/
  - README.md
  - CLAUDE.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A red CI check reaches the build session with its log, and where egon can neither explain nor fix
it, a person decides how it goes on, with the pull request open, instead of egon blocking alone.

## Context

On 2026-12-14 two FRs of a client project (v0.38.0 and v0.38.1, autonomous) were blocked by a
red `verify` that no test failed in ("312 pass, 0 fail, 1 error": an unhandled error between the
tests, a race in the project's teardown, fixed there later):

- FR 0009 (#13): the two fix rounds were used by the review; the one red CI run was stop 7, the
  PR closed five minutes after the result, `## Blocked` said only "After 2 fix round(s): CI check
  verify: failure".
- FR 0005 (#16): a fix round whose brief said "(no output)"; the build session found everything
  green, concluded that GitHub Actions itself failed (billing, runners) and reported stop 4.

The cause of "(no output)", checked live with gh 2.106.0: since gh 2.97.0, `gh api` keeps a raw
body with terminal escape sequences back (exit 1, the headers with HTTP 200, no body), unless
asked with `--allow-escape-sequences`. Nearly every Actions log has colour codes. `request()` read
it as an empty answer, `failedJobLog` returned `""`, and the brief made "(no output)" of it.
doctor said "CI logs are readable (Actions: read)": it checked the permission, not the reading.

After both were blocked, the owner merged their work by hand from `refs/pull/<n>/head` and
closed the blocking PR of FR 0005 unmerged. The run then took FR 0005 first in every round, found
its blocking PR closed and ended ("a person decides"): the daemon took no other FR, and no command
let it go.

Besides, the build session of FR 0005 noted that its `git fetch` set `origin/main` back, and put
it right with `git update-ref`. The clone's `origin` is the core's repository, and git's refspec of
a clone maps that repository's local branches, whose `main` stays where the core's repository was
made.

## Scope

- Reading a job's log with escape sequences, without them in the text; an unread log named as
  such with its reason; `request()` failing where gh kept a body back.
- The excerpt: failures first, then the end, at most 200 lines.
- doctor: gh 2.97 or later, and a real log read.
- The core's question about red CI, its answers, and the evidence of a block.
- The build skill for a CI round it cannot reproduce; the clone's refspec.

## Out of scope

- egon re-running a job itself: a person does (ADR-006 §2.7; the app has `actions: read`).
- Logs of checks outside GitHub Actions.
- Sending log lines over a channel: they go into a comment on the PR (ADR-008 §2.2).

## Requirements

### R1: The log of a red job reaches the brief

The core asks gh for the log with `--allow-escape-sequences` and removes escape sequences, control
characters and the time before each line. A log it could not read is named so, with gh's or
GitHub's reason, in the brief and as the event `ci-log-unreadable`, never as "(no output)".
`request()` fails when gh ends with a code other than 0 and a status below 400.

#### R1.1: Escape sequences

- **WHEN** a job's log has colour codes
- **THEN** the brief quotes it without them

#### R1.2: A log gh keeps back

- **WHEN** gh ends with 1 after HTTP 200 and no body
- **THEN** the log is unreadable with gh's message, and the brief says "The core could not read
  its log", never "(no output)"

### R2: The excerpt

At most 200 lines: windows around lines that look like a failure (`##[error]`, `not ok`, `✖`,
`FAIL`, `Unhandled`, `…Error:`, `panic:`, `Traceback`), then the end; left-out parts are counted.

#### R2.1: An error in the middle

- **WHEN** an unhandled error stands in the middle of a long log whose end says "1 error"
- **THEN** both are in the excerpt

### R3: doctor reads a log

doctor wants gh 2.97 or later and reads the log of the newest finished job on the base through the
same call as the run; "CI logs are readable (Actions: read)" is gone.

### R4: Red CI egon cannot explain or fix is a question

The core asks over the channels, and the PR stays open, when a red job's log could not be read,
when the fix rounds are used up and red CI is what is left, and when a fix round for red CI alone
ended without a commit (`done` or a stop). The question names the checks, the commit and the
run's link; the comment on the PR has the log's lines and what egon tried. Options: re-run (only
for GitHub Actions; a person re-runs, the core waits for the new attempt), one more fix round
(also beyond the limit; a reply in words is one with that hint), block (stop 12). No answer: stop
11, with the same evidence.

#### R4.1: Readable log, real failure

- **WHEN** a check is red with a log that can be read
- **THEN** a fix round as before, the log in the brief, no question

#### R4.2: Each answer does what it says

- **WHEN** the person answers re-run, one more round, a hint, or block
- **THEN** the core waits for a new attempt of the same commit, starts a round (granted beyond the
  limit), starts it with the hint quoted, or blocks with stop 12 and the link and lines as evidence

### R5: The build session and the clone

The build skill says what a session reports for a CI round it cannot reproduce (`done` without a
commit, never a guess about the CI), and that it never moves a ref. A plain `git fetch` in a clone
gets what the core fetches.

### R6: An FR egon did not end itself

An FR with run state that lies in `done/` on the base, not merged by egon, is let go: open PRs
closed with a word why, worktree, clone and the blocking PR's branches removed, `fr/<id>` deleted
on origin, the local branch kept as `fr/<id>-blocked-<n>`, the run state archived beside it, one
line, and the queue goes on. With a PR or blocking PR closed and the FR in `ready/`, the notice
names `egon resume <id> --rebuild` (let it go, built anew from the base) and `--block` (a blocking
PR: stop 12, or the earlier stop after a closed blocking PR).

#### R6.1: Done by hand

- **WHEN** a person merged an FR's work by hand and closed its PR or blocking PR
- **THEN** the run lets it go and takes the next FR

#### R6.2: Closed, still in ready/

- **WHEN** a person closed the FR's PR and runs `egon resume <id> --rebuild` or `--block`
- **THEN** the next run builds it anew from the base, or a blocking PR is opened; an open or
  merged PR, or an FR elsewhere than in `ready/`, is refused

### R7: Checks

`npm test`, the type check in `dev/` and `claude plugin validate .` are green.

## Stop conditions

- A requirement here contradicts ADR-006 §2.7 (egon never re-runs a workflow): stop and name it.

## Owner checklist

- After the release: one red check in the sandbox, answered with each option once.

## Review record

- Decided with Boris on 2026-12-14: both problems in one PR; the core asks instead of blocking
  alone. Re-run stays a person's step (egon's app has `actions: read`, and `actions: write` would
  let it start any workflow); log lines go to the PR, not over Telegram (ADR-008 §2.2).

## Implementation notes

- **gh** (R1): `GitHub.request(…, { allowEscapes })` passes the flag after the path;
  `failedJobLog` returns `log`, `unreadable` or `none`; `plainLog` and `logExcerpt` in
  `core/github/ci.ts`. `QuotedRecord` has `unread` and `note`.
- **The question** (R4): `askCi` and `answerCi` in `core/run.ts`, the text in
  `core/steps/red-ci.ts`; `QuestionRecord.ci` with the session `core`; `FrState.granted` and
  `FrState.rerun`; `waitForChecks` takes `stale` check run IDs as pending. Stop 12 is the core's.
- **Clone** (R5): `remote.origin.fetch` of a clone is set to the core's two refspecs on every
  prepare.
- **Letting go** (R6): `releaseFr` in `core/steps/release.ts` with `keepWork`, `dropBlockBranch`
  and `archiveRunState` taken out of `core/steps/block.ts`; `releaseIfDone` at the start of
  `driveSteps`; `decideClosed` in `core/commands/resume.ts`. Stop 12 covers both decisions of a
  person.

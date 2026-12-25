---
id: "0045"
title: a new git is checked before egon goes on with it, and a git call ended at its limit says so
origin: owner
depends_on: ["0048"]
touches:
  - core/run.ts
  - core/tools.ts
  - core/i18n.ts
  - core/wrap/git.ts
  - core/repo.ts
  - core/reservation.ts
  - core/steps/
  - test/
  - docs/architecture/ADR-010-autonomous-operation.md
  - README.md
  - docs/whats-next.md
new_dependencies: []
build: { model: sonnet, effort: high }
ready_by: bmoers
---

## Goal

On an autonomous Mac, a run that finds another `git` than the last one that passed takes up no
FR until one fetch of origin has passed with it. It says once when the fetch does not pass and
tries again every 30 minutes, as it does for a new `claude`. And a git call the core ended at
its time limit says so, with the seconds, where today the error ends at a colon.

## Context

- What led to this. In a client project that runs autonomously (v0.49.0), on 2026-12-22, times
  in UTC: at 02:30:12 the night's job upgraded `git` from 2.56.1 to 2.98.0 while an FR was in
  work. At 03:31:40 the core made its first call to a remote since then,
  `git fetch --quiet --prune --no-tags origin`. It ran into its time limit of 120 seconds, and
  the error read "git fetch origin failed:" with nothing after the colon. Every start of the run
  after that ended at the same fetch, for ten and a half hours, said once as designed. From
  14:05:36 the fetch worked again, with nothing changed on purpose; the same fetch by hand, as
  the person, had worked with 2.98.0 all along. Why it hung is not known, and this FR does not
  find it out. What it changes: ten hours of the same silent end become one state with a name,
  and the error says what happened.
- A new `claude` is checked already. ADR-010 §2.10
  (`docs/architecture/ADR-010-autonomous-operation.md`, lines 387 to 393): "When
  `claude --version` at a look is not the last version that passed, the run takes up no FR, a
  new one or an open one, until one real session as the agent passes … A failure is said once
  and tried again every 30 minutes. An FR the run is driving between two looks goes on with the
  new `claude`." For `git` the same section says only that it "takes effect from the next
  session or command" (lines 376 to 377; FR 0048, which this FR builds on, rewrites that
  bullet).
- How that check is built, as the pattern for this one (`core/run.ts`): `claudeGate` (lines 745
  to 773) asks `ToolsDeps.claudeVersion` (lines 105 to 118; the defaults in lines 153 to 178),
  compares with `ToolsSeen.claude` in the run state's `tools.json` (`core/tools.ts`, lines 157
  to 158), and goes on at once for a version that passed. For a version that failed less than
  `CLAUDE_RETRY_MS` ago (30 minutes, `core/tools.ts`, lines 15 to 16) it returns the line of
  that failure without a new check. Else it runs `liveCheck`, records version, result, time and
  line, prints the line of a pass, and for a failure sends one notice of the kind `tools` per
  version (line 771) and returns its line. The look then waits like a refusal:
  `settle('refused', unchecked)` (lines 517 to 525). The texts are `claudeChecked`,
  `claudeCheckFailed` and `claudeCheckNext` in both catalogs (`core/i18n.ts`, lines 622 to 624
  and 838 to 840), and Telegram's sentence comes from the notice's `check` (lines 760 and 976).
  All of it runs only autonomous (line 517). The tests: `test/autonomous.test.ts`, lines 283 to
  306, and "attended, the tools of autonomous operation play no part", lines 319 to 327.
- Where the run calls origin first. At a start: `fetchOrigin(ctx, repo)` in `work`
  (`core/run.ts`, line 423), before the profile is read (line 426, which asks origin for its
  default branch, `core/repo.ts`, lines 98 to 107) and before there is a `Run` or a `settle`
  (lines 431 to 436); the wait on a halt (lines 392 to 401) shows how the run waits that early.
  At every look: `fetchOrigin(ctx, repo, await run.gh.gitEnv())` (line 477), before the pin
  (lines 480 to 506), the night's report and the check of `claude` (lines 517 to 525). A
  `Failure` from either fetch ends the run as an unexpected error (`runQueue`, lines 260 to
  289), which an autonomous run says once and then once a day (`failureRecord`, lines 303 to
  320), and launchd starts the run again five minutes later (ADR-010 §2.6).
- The fetch. `fetchOrigin` (`core/repo.ts`, lines 52 to 64) calls
  `ctx.git.run(['fetch', '--quiet', '--prune', '--no-tags', 'origin'], …)` in the core's
  repository with a limit of 120 seconds, and throws
  `` `git fetch origin failed: ${result.stderr.trim()}` `` when the code is not 0. Autonomous,
  the git wrapper asks its token source for the app's token and puts it as `GH_TOKEN` into every
  call that may reach a remote (`core/wrap/git.ts`, lines 37 to 41, 96 to 103 and 148 to 153;
  set in `core/cli.ts`, line 161; ADR-010 §2.2).
- Why the error ended at the colon. A call that reaches its limit is ended by the process
  wrapper (`core/wrap/proc.ts`, lines 205 to 210) and comes back with `timedOut: true`, a code
  that is not 0, and whatever was on stderr, which for a fetch that hangs is nothing (lines 75
  to 84 and 215 to 229). The result does not hold the limit; only the caller's options do, which
  `Git.run` gets (`core/wrap/git.ts`, lines 148 to 160). `describeEnd` (`core/wrap/proc.ts`,
  lines 241 to 245) says "time limit reached", without the seconds; `Git.out`, `Git.bytes` and
  `Git.ok` use it (`core/wrap/git.ts`, lines 163 to 187), `fetchOrigin` does not.
- The same empty text, in every place where the core calls `ctx.git.run` with a limit and words
  the failure from stderr alone:

  | Where                                           | The call                       | Limit |
  | ----------------------------------------------- | ------------------------------ | ----- |
  | `core/repo.ts`, lines 58 to 63                  | the fetch of origin            | 120 s |
  | `core/reservation.ts`, lines 128 to 129         | `ls-remote` of an FR's branch  | 60 s  |
  | `core/reservation.ts`, lines 134 to 135         | the fetch of an FR's branch    | 120 s |
  | `core/steps/reserve.ts`, lines 91 to 95         | the fetch of a reservation     | 120 s |
  | `core/steps/update.ts`, lines 255 to 256        | `ls-remote` of egon's releases | 60 s  |
  | `core/steps/block.ts`, lines 127 to 132         | the push of a block            | 300 s |
  | `core/steps/publish.ts`, lines 41 to 46         | the push of an FR              | 300 s |
  | `core/steps/propose.ts`, lines 49 to 50         | the push of a proposal         | 300 s |
  | `core/steps/propose-specs.ts`, lines 237 to 238 | the push of proposed specs     | 300 s |

- The specs. No requirement describes the check of a new `claude` or what a failed git call
  says. The check of `git` goes into `maintenance/tool-updates`, the capability FR 0044 starts
  for ADR-010 §2.10. `channels/notices`, "Telegram sends a message for the kinds a person acts
  on or waits for", says of the kind `tools` that the message names "what failed"; a `git` that
  failed its check is that, as a `claude` that failed its check is today, so the requirement
  stays as FR 0048 leaves it. "What Telegram sends is egon's own text" holds: no error goes
  out.
- Why after FR 0048, the night's update waits while a project is busy
  (`docs/features/draft/0048-the-nights-update-waits-while-a-project-is-busy.md`): both change
  the tools' part of `core/run.ts`, `core/tools.ts` and the catalogs. And with it the night
  upgrades `git` while no FR is in work, so the check at the next look comes before any FR, as
  it is meant to. FR 0048 builds in turn on FR 0044, in which a run says while it is busy.
- It serves `docs/mission-vision.md`, "Our mission": an FR becomes merged code "without a human
  having to step in along the way". Where a human does have to step in, the run has to say so
  once, in words they can act on.

## Scope

- In `core/run.ts`: the check of `git` before the run's first call to origin, at a start and at
  every look; the version and the check as `ToolsDeps`, which tests replace; the record in
  `tools.json` (`core/tools.ts`).
- The texts of the check in both catalogs, Telegram's sentence among them (`core/i18n.ts`).
- In `core/wrap/git.ts`: what a call ended at its time limit says, and with it the errors of
  the callers in the table above.
- Tests, ADR-010 §2.10, the README and What's next.

## Out of scope

- Finding out why the fetch hung that night.
- A fetch that fails with a `git` that has passed (a network that is down, GitHub out of reach):
  it stays an unexpected end of the run, said once and then once a day.
- An FR the run is driving when `git` changes: it goes on with the new `git`, as with a new
  `claude`, and a call of it that fails is what it is today. FR 0048 keeps the night from
  changing `git` then.
- A check of `node` or `bun`: `node` has its restart, and egon itself calls no `bun`.
- `describeEnd`, and what a call of `gh`, of `claude` or of a profile command says at its time
  limit; the limits themselves.
- `egon doctor`, `egon status` and `egon host list`: they do not show the check.

## Approach

- The check is the fetch the run makes anyway, `fetchOrigin`, not a command made for the check:
  a pass then means that what the run does next works.
- It follows `claudeGate`: the same record, the same 30 minutes, a notice of the same kind, the
  same wait. Where it differs is said in R1.
- The words for a time limit are made once, in `core/wrap/git.ts`, where the limit of the call
  is known, and reach every caller's error from there. No caller words a time limit of its own,
  and `core/wrap/proc.ts` stays as it is.

## Requirements

### R1: A new git is checked before egon goes on with it

Spec: maintenance/tool-updates, added

Autonomous, the run asks `git` for its version at every start and at every look, before its
first call to origin there. Where the version is not the last one that passed, the run makes one
fetch of origin as it makes every fetch of origin: through the core's git wrapper, in the core's
repository, with the app's token and the same time limit.

If the fetch passes, the version is recorded as passed in the run state, and the run goes on;
the same version is not checked again, at a later start either. If the fetch fails or is ended
at its time limit, the run takes up no FR, neither a new one nor an open one, and that is no
unexpected end of the run: it waits as it waits for a `claude` that failed its check, and checks
again once 30 minutes have passed since the last check, however often it looks in between. A
`git` that does not answer for its version has failed the check without a fetch. An FR the run
is driving between two looks goes on with the new `git`.

It differs from the check of a new `claude` in three things. It comes before the look's own
fetch, and so before the pin and the night's report are looked at, since each of them needs
origin. It comes at a start of the run too, before the run's first fetch. And it starts no
session and needs no token of Claude. Attended, nothing of it runs.

#### R1.1: A git that passes

- **WHEN** an autonomous run with an FR in `ready/` finds a version of `git` that has not
  passed, and the fetch of the check passes
- **THEN** the check is made once and before any session, the FR is built and merged, and a
  second run with the same version makes no check

#### R1.2: A git whose fetch fails

- **WHEN** the fetch of the check fails at the start of a run that has an FR in `ready/`
- **THEN** no session starts, the run does not end with an error, no notice of the kind `failed`
  goes out, and one notice of the kind `tools` says that the check failed

#### R1.3: Tried again after 30 minutes

- **WHEN** the check fails at first and passes at the next try, in a run that looks every two
  minutes
- **THEN** exactly two checks are made, at least 30 minutes apart and both before any session,
  and the FR is built after the second

#### R1.4: An open FR

- **WHEN** an FR is open, with its branch on origin and its run state not complete, and the
  check fails
- **THEN** no session and no command of that FR starts while the check has not passed

#### R1.5: No answer

- **WHEN** `git --version` does not answer
- **THEN** the check has failed, no fetch is made for it, and its reason says that `git` did not
  answer

#### R1.6: The same fetch

- **WHEN** the check is made with the run's own wiring
- **THEN** git is called with `fetch --quiet --prune --no-tags origin` in the core's repository,
  with the app's token in its environment as for the run's own fetch, and with a limit of 120
  seconds

#### R1.7: Attended

- **WHEN** an attended run starts
- **THEN** no check of `git` is made, and no notice of the kind `tools` goes out

### R2: The person hears once of a git that failed its check

Spec: maintenance/tool-updates, added

A failed check is said once per version, as a notice of the kind `tools`. Its line names `git`,
the version, that no FR continues, and the reason; for a fetch ended at its time limit the
reason says so with the seconds (R3). Its next step says that egon checks again every 30
minutes, and names `egon host do doctor` as the way to try the same fetch as the project's core
user. A further failure of the same version sends nothing. A pass sends nothing either: it is a
line of the run's output that names `git` and the version.

Telegram's message for it is egon's own text in the person's language: it names `git`, the
version, and that no FR continues until the check passes, and holds nothing of the reason. The
words are in both catalogs.

#### R2.1: Once

- **WHEN** the check of `git` 2.98.0 fails twice, 30 minutes apart
- **THEN** one notice of the kind `tools` goes out, and its line names `git`, 2.98.0 and the
  reason

#### R2.2: Telegram

- **WHEN** the notice of a failed check of `git` 2.98.0 goes out with a reason that names a
  number of seconds
- **THEN** Telegram's message names `git`, 2.98.0 and that no FR continues until the check
  passes, in German where that is the person's language, and holds nothing of the reason

#### R2.3: A pass

- **WHEN** the check of `git` 2.98.0 passes
- **THEN** no notice goes out, and the run's output has a line that names `git` and 2.98.0

### R3: A git call ended at its time limit says so

Spec: none

Where the core ended a call of `git` because it reached its time limit, the error the core
raises for it says that egon ended the call and after how many seconds. This holds wherever the
core words a failed call of `git` from what `git` said: the fetch of origin, the look at and the
fetch of an FR's branch, the fetch of a reservation, the read of egon's releases, and the pushes
of an FR, of a block and of a proposal. No such error ends at a colon or leaves its reason
empty. What `git` said before the limit stays in the text, and a call that failed by itself
reads as before.

#### R3.1: The fetch of origin

- **WHEN** the fetch of origin is ended at its limit of 120 seconds with nothing on stderr
- **THEN** the error starts with `git fetch origin failed:`, says after it that the call was
  ended at its time limit, and names `120 seconds`

#### R3.2: A push

- **WHEN** the push of `fr/0001` is ended at its limit of 300 seconds
- **THEN** the error names the push of `fr/0001`, the time limit and `300 seconds`

#### R3.3: What git said stays

- **WHEN** a fetch is ended at its limit after `git` wrote a line to stderr
- **THEN** the error holds that line and the words for the time limit

#### R3.4: A failure of git's own

- **WHEN** the fetch of origin ends with code 128 and `fatal: unable to access` on stderr
- **THEN** the error is `git fetch origin failed: ` followed by git's words, as before, and
  names no time limit

### R4: The documents

Spec: none

ADR-010 §2.10 gets, after the bullet on a new `claude`, the same for `git`, with its date,
2026-12-22, and why (a night in which the first fetch with a new `git` hung and every start of
the run ended at it): when `git --version` at a start of the run or at a look is not the last
version that passed, the run takes up no FR, a new one or an open one, until one fetch of origin
passes, made as the run makes every fetch of origin; a failure is said once and tried again
every 30 minutes; an FR the run is driving between two looks goes on with the new `git`; the
check comes before the look's own fetch, where the check of `claude` comes after it; and it does
not find out why a fetch fails.

The README's paragraph "The tools stay current", where it says that a new Claude Code passes one
real session before egon goes on with it, and What's next, where it says the same of a new
`claude`, name the check of a new `git` beside it. The review decides this by reading the three
documents against R1 and R2.

## Stop conditions

- The check cannot come before the run's first call to origin without changing what an attended
  run does at its start: stop and name it.
- A caller that words a failed call of `git` from stderr alone, with a time limit, turns up
  outside the files in `touches`: stop and name it.
- FR 0044's claim would have to be set or cleared differently for the wait of this check: stop
  and name it. A run that waits for the check is not busy.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 38
fix_rounds: 1
tokens: 10958207
cost_usd: 8.09
session_seconds: 1649
stopped: 0
```

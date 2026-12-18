---
id: "0027"
title: A fix round continues the build session, and a session's cost is counted once
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - skills/build/SKILL.md
  - docs/architecture/
  - README.md
  - CLAUDE.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A fix round starts from what the build session already knows, instead of reading the repository
again before it can fix a line; and what a session cost is what it cost, however often it was
resumed.

## Context

- ADR-004 §2.7 (Boris, 2026-12-18) decides it: findings go back to the build session, which the
  core resumes; a new session only where none can be resumed; the review stays a fresh session.
  The reason is there too: in a project's event log fix rounds took 30 % of the time from the
  start to `post_merge`.
- Today `core/run.ts` (`advance`, step 5) starts a new build session for every round
  (`launch: { kind: 'start' }`). A resume exists for two cases only: the answer to a question,
  and a session the run lost while it worked.
- A session's record (`SessionRecord` in `core/state.ts`) belongs to one round; "is this round
  built" is "a build session of this round ended with `done`". Its log is one file per session
  ID.
- Checked live on 2026-12-18 with Claude Code 2.1.350 (Haiku, `claude -p`, a one-off probe):
  - `claude -p --resume <A> --fork-session --session-id <B> "<prompt>"` starts session B with
    everything A knew; A stays as it was and can be resumed, and so can B.
  - A slash command of a plugin loaded with `--plugin-dir` works as the prompt of such a run:
    the skill ran, in the context of the earlier conversation.
  - `total_cost_usd` and `modelUsage` of a run are totals over the session's whole history:
    over every earlier resume, and for a fork over its parent's history too. `usage` is the
    run's own.
- So the core counts a resumed session too high today: `core/session-run.ts` adds every run's
  totals to the record (`(s.costUsd ?? 0) + cost`), and the second run's total holds the first
  again.
- Not checked live: the deny rules of `--settings` in a forked run. A plain resume keeps them
  only when every flag is passed again (CLAUDE.md).

## Scope

- A fix round's build session is a fork of the FR's last build session, with a record and an
  ID of its own.
- The fallback to a new session.
- A session's tokens and cost counted once, for a resume and for a fork.
- The build skill for a round that continues.
- A probe in `test/live/probes.ts`.
- ADR-004 §2.7, CLAUDE.md, README, What's next.

## Out of scope

- The review: it stays a fresh session (ADR-002 §2.1).
- CI in parallel to the review: not decided.
- An FR built in a conversation (ADR-012): it has no build session.
- The `pick` session.

## Approach

- A fork under a new session ID, not a plain resume under the old one. Every round keeps a
  record, a log and a cost of its own, and "is this round built" stays what it is. ADR-004 §2.7
  says "resumes"; the fork is how, and the ADR is updated to say so.
- The prompt stays the fixed slash command `/egon:build <id>`, as for a new session: the skill
  is read again, and it reads the round's brief.
- Every flag is passed again, as for any resume: model, effort, permission mode, settings with
  the deny rules and hooks, plugin dir, isolation.

## Requirements

### R1: A fix round continues the last build session

For a round after the first, the core starts the build session with `--resume <id of the FR's
last build session that ended with done>`, `--fork-session` and a new `--session-id`, the
prompt `/egon:build <id>`, and every flag of a new session. The round's record has the new ID
and names the session it continues. A conflict round is a fix round. The first build of an FR
is a new session, as before.

#### R1.1: Round 1

- **WHEN** the review sends an FR back and round 1 starts
- **THEN** `claude` is called with `--resume <the ID of round 0's build session>`,
  `--fork-session`, a new `--session-id` and the prompt `/egon:build <id>`, and the record of
  round 1 has `continues` set to round 0's ID

#### R1.2: Round 2

- **WHEN** round 2 starts after round 1 was built by a continued session
- **THEN** it continues round 1's session, not round 0's

#### R1.3: The flags

- **WHEN** a round continues
- **THEN** the call has the same `--model`, `--effort`, `--permission-mode`, `--settings`,
  `--plugin-dir`, `--setting-sources` and `--strict-mcp-config` as a new build session's, and
  the same environment

#### R1.4: A question in a continued round

- **WHEN** a continued session asks a question and the answer comes
- **THEN** the core resumes it by its own ID, as today

### R2: A new session where none can be continued

A round is built by a new session where no build session of the FR ended with `done`, and where
the continued session of this round ended without a status. That failure counts as the round's
first, as any failed session's does (ADR-005 §2.3), so a second one makes the FR `Failed`. The
event log says that the round fell back.

#### R2.1: The continued session fails

- **WHEN** the continued session of round 1 ends without a status
- **THEN** the event `build-continue-failed` is written, and the next attempt of round 1 is a
  new session, without `--resume`

#### R2.2: Nothing to continue

- **WHEN** round 1 starts and round 0 has no build session that ended with `done` (an FR whose
  first build was in a conversation that was cancelled, or a state from an earlier release)
- **THEN** a new session builds it

### R3: A session is counted once

A record's tokens, its tokens by kind and its cost are what that session's own runs used. The
totals Claude Code reports run on over a session's history, so the core keeps the last total it
saw per record and, for a session that continues another, the total of that one at the moment
it was continued; the record's figures are the difference. A session resumed after a question
or an interruption no longer counts its earlier runs twice. The time (`duration_ms`) is per run
and is added as before.

#### R3.1: Resumed after a question

- **WHEN** a session's first run reports a total cost of 0.10 and its resumed run 0.14
- **THEN** the record says 0.14, not 0.24, and the tokens likewise

#### R3.2: A continued round

- **WHEN** round 0's session ended at a total of 0.30 and round 1's continued session reports
  0.42
- **THEN** round 1's record says 0.12 and round 0's still 0.30, and the FR's metrics sum to
  0.42

#### R3.3: A record from before

- **WHEN** a record has figures but no total kept (written by an earlier release)
- **THEN** its figures stay as they are, and a further run adds the difference to the last
  total it can know, never a negative number

### R4: The build skill for a round that continues

`skills/build/SKILL.md` says that a fix round may continue the session that built the FR: what
it remembers of the code holds only as far as the commits say, so it looks at the branch as it
is now (the core's finalize commit, a merge of the base); the brief of this round replaces the
earlier ones; a finding is checked against the FR, not against what the session meant when it
built. The review decides this by reading the skill.

### R5: A probe

`test/live/probes.ts` has a probe that forks a build session under the core's flags and checks
that the fork knows what the first run was told, runs under its own ID, still has `gh` and
`git push` denied, and reports totals that include its parent's. It runs with the others and is
not part of `node --test`.

### R6: The documents

ADR-004 §2.7 says that the round continues by a fork, and what the fallback is; CLAUDE.md has
the facts of the probe; README and What's next say that a fix round continues the build
session. The review decides this by reading them against R1 to R3.

### R7: Checks

`node --test 'test/*.test.ts'`, the type check and `claude plugin validate .` pass.

## Stop conditions

- A forked run does not keep the deny rules or the isolation although every flag is passed
  again: stop and name it; the round must then stay a new session (ADR-002 §2.5).
- The review would have to see anything of the build session's conversation: stop and name it
  (ADR-002 §2.1).

## Owner checklist

- Before the release: `test/live/probes.ts` against the sandbox, with the new probe green. Done
  on 2026-12-18: probe 10 green in all six rows, twice; 74 of 74 in the second run, after probe
  5a learned that a session may decline a command without trying it (CLAUDE.md).
- Before the release, in the sandbox: an FR whose first build the review sends back (a
  requirement the first build is told to miss), once with this change and once with the release
  before it: the time and the cost of the fix round, and that the FR's metrics equal the sum of
  what `claude` reported.
- After the release, on the first real FR with a fix round: the same two numbers against the
  30 % of ADR-004 §2.7.

## Review record

- Built in conversation with Boris on 2026-12-18. ADR-004 §2.7 said "resumes"; the fork under
  an ID of its own is how, decided with "build" after the probe showed it works.
- No review session ran: egon's own repository has no profile.
- `/code-review high` on the branch, 2026-12-18, in the conversation that built it: four small
  findings, no important one, all fixed. A question in a continued round has its test (R1.4);
  figures that are a run's own move a kept total on; a fork that reports less than it inherited
  (a parent's record of an earlier release, counted twice) counts nothing for that run rather
  than the parent's history again; probe 5a takes a command the session declines.
- `/security-review` on the branch, by a subagent that had not seen the build: no finding. Two
  things from below its bar are in: totals in a run state that are not whole count as none,
  and a session ID that could read as a flag starts no session.
- Known and left: for an FR in work when this release arrives whose build session was resumed
  before, the figures of the round before the update stay too high.

## Implementation notes

- **Launch** (R1): `Launch` has `continue` with `from`; `claudeArgs` puts `--session-id <new>`
  first, then `--resume <from> --fork-session`. `buildLaunch` in `core/run.ts` chooses: the last
  build session that ended with `done`, unless a build of this round failed already.
- **Fallback** (R2): a failed continued session is a failed session of the round; `handle`
  writes `build-continue-failed` before the restart, and `buildLaunch` then starts anew.
- **Counting** (R3): `SessionRecord` has `continues`, `totals` and `inherited`; `counted` and
  `totalsOf` in `core/session-run.ts`. A result says whether its figures are totals
  (`cumulative`: from `modelUsage`) or the run's own (`usage`).
- **Skill, probe** (R4, R5): `skills/build/SKILL.md`; probe 10 in `test/live/probes.ts`.
- **Tests:** `test/fix-round.test.ts`.
- **Not done:** the measurement of the owner checklist: the time and cost of a fix round with
  and without this change. Nothing of the fix round itself ran live yet.

---
id: "0039"
title: egon resume runs a red uat on the test system again on the same commit
origin: owner
depends_on: []
touches:
  - core/run.ts
  - core/commands/resume.ts
  - test/run-remote.test.ts
  - docs/architecture/ADR-004-autonomous-testing-and-review.md
  - README.md
new_dependencies: []
build: { model: sonnet, effort: high }
ready_by: bmoers
---

## Goal

An FR whose `uat` on the test system was red, and whose head commit did not change after it,
is `Failed` with a message that names the `uat`, the URL and the way on; a person who then runs
`egon resume <id>` gets `uat` run once more against the deployment of that commit. Without
`egon resume`, nothing runs again by itself.

## Context

- The stage `remote` (ADR-004 §2.2, `docs/architecture/ADR-004-autonomous-testing-and-review.md`;
  spec `testing/remote-stage`) keeps the result of `uat` per head commit in the run state:
  `uatRemote: { sha, ok, url, deployment, at }` (`core/state.ts`, line 253). `core/run.ts`,
  step 11b (lines 1261 to 1270), runs the stage only while `state.uatRemote?.sha !== sha`, and
  writes the result, green or red, before it starts a fix round for a red one.
- A red `uat` with fix rounds left starts a round (`fixRound`, `core/run.ts`, line 1624). A
  round whose build session commits is fine: the new head gets its own deployment and its own
  `uat`.
- A round whose build session commits nothing (the code is fine, the test system was not: the
  build skill tells a session that sees nothing to fix to commit nothing) leaves the head as it
  was. Every step of the run that is kept per commit is then skipped, step 11b too, and the
  merge gate refuses: "no green uat on the test system for <sha> (test_env remote): it failed
  against <url>" (`core/steps/gate.ts`, lines 146 to 150). The gate's verdict `refused` makes the
  FR `Failed` with "the merge gate refused (refused): …" (`core/run.ts`, the `default` of the
  switch after step 12). Only a round for red CI alone is noticed when it ends without a commit
  (`next.ci` in `handle`, `core/run.ts`, lines 1477 to 1523); a round for a red remote `uat` is
  not.
- `egon resume <id>` (`core/commands/resume.ts`) removes `failure` and sets the status
  `running`; it leaves `uatRemote` as it is. So the next run skips step 11b again and fails at
  the gate with the same message, as often as a person resumes. Only a new commit or a merge by
  hand gets on. (Read in the code, not run.)
- The other ends of the stage do not have this problem, because they return before the result
  is written: no deployment in time, a URL outside `deploy_url`, a test system that does not
  answer, a secret that cannot be read, a deployment that came between
  (`core/steps/remote-uat.ts`). After `egon resume <id>` the stage runs again for them
  (`test/run-remote.test.ts`, "another PR took the instance during uat").
- With the fix rounds used up, a red remote `uat` is stop condition 7: `fixRound` blocks the FR
  (`core/run.ts`, lines 1625 to 1637), and `egon resume <id>` refuses a blocked FR ("not
  Failed"). The spec `review/fix-rounds`, "The fix rounds of an FR are limited", says so; only
  red CI is a question to a person there. This FR does not change that (see the review record).
- `remoteUat` (`core/steps/remote-uat.ts`) looks at the deployment anew each time it runs: the
  newest deployment of the head in `deploy_environment`, its URL against `deploy_url`, the
  answer below 500, `uat`, a deployment that came between, the comment. Running it again needs
  nothing new there.

## Scope

- In step 11b of `core/run.ts`: a red result for exactly the head commit, found when the run
  comes back to the step, makes the FR `Failed` with its own message, before the merge gate.
- In `egon resume <id>` (`core/commands/resume.ts`): lifting `Failed` forgets a red result of
  the remote `uat`, and says so.
- Tests in `test/run-remote.test.ts`.
- ADR-004 §2.2 and the README, where they say when the remote `uat` runs.

## Out of scope

- A red remote `uat` with the fix rounds used up: it stays stop condition 7. Making it a
  question to a person, as red CI is, would be an FR of its own on `review/fix-rounds`.
- Noticing a round for a red remote `uat` that ended without a commit before the review of that
  round, or sparing that round altogether.
- The merge gate (`core/steps/gate.ts`) and `egon merge-gate`: unchanged; they still refuse
  without a green result for the head.
- Running `uat` again without a person: no retry by itself, no flag of the profile.
- The stage `local`.

## Requirements

### R1: The stage runs after green CI, once per head commit

Spec: testing/remote-stage, changed

After the push the CI's checks of the pull request's head come first, and a red check, a
failed deploy job among them, is handled as in every project. Only once they are green does
the stage start. Its result is kept for the head commit: a commit whose remote `uat` ran, green
or red, is not tested again by egon itself, and after a fix round's or a catch-up's push egon
waits for the deployment of the new head. A red result is forgotten only when a person lifts
`Failed` of the FR with `egon resume <id>`; a green one is never forgotten.

#### R1.1: A fix round's push

- **WHEN** a fix round pushed a new commit and its checks are green
- **THEN** egon waits for the deployment of the new commit and runs `uat` against its URL

#### R1.2: A run without a resume

- **WHEN** the remote `uat` of the head commit was red, the FR is `Failed`, and `egon run`
  starts again without `egon resume <id>`
- **THEN** `uat` does not run, and the pull request has no new comment

### R2: A red uat is a fix round

Spec: testing/remote-stage, changed

A red `uat` on the test system starts a fix round. The next build session's brief holds, marked
as a quote, how `uat` ended, the URL and the same lines the comment holds. A green one lets the
FR go on to the merge. Where the run comes back to the stage with the head commit unchanged,
because the round's build session committed nothing, the FR is `Failed`, before the merge gate
is asked: the message names the `uat` on the test system, the URL it failed against and the
commit, says that no new commit followed, and names `egon resume <id>` as the way to run `uat`
again on that commit.

#### R2.1: Red

- **WHEN** `uat` against the deployment exits with a code other than 0
- **THEN** the comment says failed, and a fix round starts with the end of the output in its
  brief

#### R2.2: A round without a commit

- **WHEN** `uat` against the deployment of the head was red, and the build session of the fix
  round ends with `done` and no new commit
- **THEN** the FR is `Failed`, `uat` ran once, and the message names the URL, the commit and
  `egon resume 0001`, and not the merge gate

### R3: egon resume runs a red uat again

Spec: testing/remote-stage, added

`egon resume <id>` on an FR that is `Failed` forgets a red result of the remote `uat`, and its
output says that `uat` runs again on the test system. The next run then goes through the stage
anew for the head commit: it takes the newest deployment of the commit, checks its URL against
`deploy_url`, waits until the test system answers, runs `uat`, checks for a deployment that
came between, and writes a new comment; the earlier comment stays. The new result replaces the
earlier one: green lets the FR go on to the merge, red is a fix round as any red `uat`, counted
as one. A green result is kept by `egon resume <id>`, and the stage does not run again for it.

#### R3.1: Green the second time

- **WHEN** the FR is `Failed` after a red `uat` without a new commit, `uat` would pass now, and
  a person runs `egon resume 0001` and then `egon run`
- **THEN** `uat` runs against the URL of the head's deployment, the pull request has a second
  comment that says passed, and the FR is merged

#### R3.2: Red the second time

- **WHEN** the same, and `uat` is still red, with a fix round left
- **THEN** the pull request has a second comment that says failed, and a further fix round
  starts

#### R3.3: The newest deployment

- **WHEN** the head commit got a newer deployment at another URL inside `deploy_url` before the
  person ran `egon resume 0001`
- **THEN** the next run runs `uat` against the newer deployment's URL

#### R3.4: A URL outside deploy_url

- **WHEN** the newest deployment of the head names a URL outside `deploy_url` by the time of
  the run after `egon resume 0001`
- **THEN** `uat` does not run, and the FR is `Failed` with the message that names the URL and
  `deploy_url`

#### R3.5: What resume says

- **WHEN** `egon resume 0001` lifts `Failed` of an FR whose remote `uat` was red
- **THEN** its output says that `uat` runs again on the test system, and the run state has no
  result of the remote `uat`

#### R3.6: A green result stays

- **WHEN** an FR is `Failed` for another reason, its run state has a green result of the remote
  `uat` for the head commit, and a person runs `egon resume 0001` and then `egon run`
- **THEN** the result is still in the run state, and `uat` does not run again

### R4: The documents

Spec: none

ADR-004 §2.2 says, where it describes the result of the remote `uat`, that a red result holds
for its commit until a person runs `egon resume <id>`, and that egon never runs it again by
itself. The README says in its paragraph on `remote` what to do when `uat` was red and the code
is fine: `egon resume <id>`, autonomous `egon host do resume <id>`. The review decides this by
reading them against R1 to R3.

## Stop conditions

- The message of R2 cannot be given in step 11b without changing the merge gate or
  `core/steps/remote-uat.ts`: stop and name why.

## Owner checklist

- After the release: in a sandbox with `test_env: [remote]`, make `uat` fail once for a reason
  outside the code (a wrong secret of `uat`, for instance), let the round end without a commit,
  put it right, run `egon resume <id>` and `egon run`: the pull request gets a second comment,
  passed, and egon merges.

## Implementation notes

```metrics
duration_minutes: 12
fix_rounds: 0
tokens: 4487535
cost_usd: 2.39
session_seconds: 521
stopped: 0
```

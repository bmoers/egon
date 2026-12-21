---
id: "0035"
title: An inactive deployment before uat fails at once, with the way on
origin: owner
depends_on: []
touches:
  - core/github/deployments.ts
  - core/steps/remote-uat.ts
  - test/run-remote.test.ts
new_dependencies: []
build: { model: sonnet, effort: high }
ready_by: bmoers
---

## Goal

In the test stage `remote`, an FR whose own deployment is `inactive` before `uat` ran is
`Failed` at once, and the message names the way on: deploy the commit again
(`gh run rerun <run> --failed -R <repo>`), then `egon resume <id>`. Nobody waits
`limits.deploy_minutes` for a deployment that will not come back by itself.

## Context

- ADR-004 §2.2 (`docs/architecture/ADR-004-autonomous-testing-and-review.md`, "A deployment
  that came between"): a newer deployment of another commit with the same URL makes the FR
  `Failed`, naming the way on, and "Its own deployment `inactive` before `uat` counts the
  same." FR 0015 R4 (`docs/features/done/0015-test-stage-remote.md`) says the same. The ADR
  already states what this FR builds; it does not change.
- The code does otherwise. `lookAtDeployment` (`core/github/deployments.ts`, lines 67 to 77)
  reads the newest deployment of the head commit in the environment and its newest status:
  `success` with a URL is `ready`, `failure` and `error` are `failed`, and every other state,
  `inactive` among them, is `waiting` (line 76). `remoteUat` (`core/steps/remote-uat.ts`, lines
  48 to 56) polls while it is `waiting` until `limits.deploy_minutes` (default 30) are over and
  then fails with "no deployment of <commit> with a URL in the environment … within
  limits.deploy_minutes …: the deployment <id> of <commit> is inactive; that is a matter for
  the CI/CD, not for the FR". That message names neither `gh run rerun` nor `egon resume`.
- The spec has the code's behaviour: `docs/specs/testing/remote-stage/spec.md`, requirement
  "The core waits for the deployment of the head commit" ("Any other state but `failure` and
  `error` … mean waiting"). Its requirement "A deployment that came between voids the result"
  covers `inactive` only after `uat`.
- After `uat`, `cameBetween` (`core/github/deployments.ts`, lines 84 to 95) already tells the
  two cases apart, and `remoteUat` (lines 95 to 103) writes the way on: `gh run rerun <run>
  --failed -R <owner>/<repo>` with the run from the deployment's log URL (`runOfLogUrl`), "or
  its deploy job from the run's page", then `egon resume <id>`. Without a run in the log URL
  the message names only "Deploy <commit> again, then egon resume <id>".
- How a re-deploy of the same commit is told from "inactive, and nothing follows":
  `lookAtDeployment` asks GitHub for the deployments of the head commit alone, newest first,
  and takes the first. A deploy job that runs again records a new deployment of the same
  commit, which is then the newest: while it is `queued`, `in_progress` or `pending`, the look
  says `waiting` as today, whatever the older one's state. So "the newest deployment of the
  head commit is `inactive`" already means that no newer deployment of that commit exists. A
  new commit of the same pull request sets the earlier commit's deployment `inactive` once its
  own succeeds (`CLAUDE.md`, live 2026-12-11), but the stage then looks for the new head.
- The run reads the outcome in `core/run.ts` (step 11b, lines 1263 to 1265): `failed` makes the
  FR `Failed` with the message; after `egon resume <id>` the stage runs again for the head and
  takes the newest deployment of the commit.
- A status's log URL: `withStatus` (`core/github/deployments.ts`, lines 38 to 49) reads the
  newest status only (`per_page=1`). Not checked live: whether the `inactive` status GitHub
  sets carries the `log_url` of the deploy job. The `in_progress` and `success` statuses of a
  job do (`CLAUDE.md`, live 2026-12-11).
- The tests of the stage are `test/run-remote.test.ts`; its fake GitHub
  (`test/helpers/fake-github.ts`, `deploy`, `deployFor`) records deployments with any list of
  statuses and returns them all, newest first, so it needs no change.

## Scope

- `lookAtDeployment` and `remoteUat`: a newest deployment of the head whose newest status is
  `inactive` ends the stage at once, `Failed`, with the way on.
- The run for `gh run rerun`: from the newest status of that deployment that has a log URL.
- Tests for both, and for a re-deploy of the same commit that is still on its way.

## Out of scope

- A deployment that goes `inactive` while egon waits for the test system's answer or while
  `uat` runs: the check after `uat` covers it already and stays as it is.
- egon re-running a deploy job: it never does (ADR-006 §2.7).
- `queued`, `in_progress`, `pending`, a `success` without a URL, no status and no deployment:
  they wait as today.
- A live check of when GitHub sets a deployment `inactive` without a successor of the same
  commit (for example another pull request at the same URL of one shared test system): the
  rule holds whatever the cause.

## Requirements

### R1: The core waits for the deployment of the head commit

Spec: testing/remote-stage, changed

egon looks in the environment `deploy_environment` for the newest deployment of the pull
request's head commit and reads its newest status. A status `success` with an
`environment_url` goes on. A status `inactive` does not wait: it counts like a deployment that
came between. Any other state but `failure`, `error` and `inactive`, a `success` without a
URL, a deployment without a status and no deployment at all mean waiting: egon looks again
until `limits.deploy_minutes` are over. Then the FR is `Failed`, and the message names the
commit, the environment, the limit and what was last seen, and says that this is a matter for
the CI/CD, not for the FR. Only the newest deployment of the commit counts: while a newer one
is on its way, an older one that is `inactive` changes nothing. egon never triggers or re-runs
a deployment.

#### R1.1: The deployment comes

- **WHEN** the newest deployment of the head is `in_progress` first and `success` with
  `environment_url: https://pr-7.test.example.com` later, within the limit
- **THEN** egon goes on with that URL

#### R1.2: No deployment in time

- **WHEN** no deployment of the commit reaches `success` with a URL within
  `limits.deploy_minutes`
- **THEN** the FR is `Failed`, `uat` did not run, and the message names the environment, the
  commit and the limit

#### R1.3: Two deployments of the commit

- **WHEN** the commit has two deployments, because its deploy job ran again
- **THEN** egon takes the newer one

#### R1.4: The commit is being deployed again

- **WHEN** the head has an earlier deployment whose newest status is `inactive` and a newer one
  that is `in_progress`
- **THEN** egon waits for the newer one as for any deployment on its way, and the FR is not
  `Failed` for the `inactive` one: at the limit the message is that of no deployment in time
  and names `in_progress`

#### R1.5: The commit was deployed again

- **WHEN** the head has an earlier deployment whose newest status is `inactive` and a newer one
  with `success` and `environment_url: https://pr-7.test.example.com`
- **THEN** `uat` runs with `EGON_ENV_URL=https://pr-7.test.example.com`

### R2: A deployment that came between voids the result

Spec: testing/remote-stage, changed

After `uat` egon reads the environment's deployments again. Where a newer deployment of
another commit succeeded with the same URL, another pull request took the instance while `uat`
ran: the result does not count, whether green or red. The same holds where egon's own
deployment is `inactive` by then and no newer deployment of the same commit succeeded at the
same URL. The FR is `Failed`, no comment is written, and the message names the deployment that
took the URL and the way on: deploy the commit again, with `gh run rerun <run> --failed` for
the run of the deployment's log URL where it has one, then `egon resume <id>`. After the
resume egon takes the newest deployment of the commit. A newer deployment with another URL is
another instance and changes nothing, and neither does a new deployment of the same commit at
the same URL.

Before `uat` the same holds without a result: where the newest status of the head's newest
deployment is `inactive`, at the first look or at a later one, the instance is not the FR's
any more. The FR is `Failed` at once, without waiting for `limits.deploy_minutes`: `uat` does
not run, no request goes to a URL, no fix round starts and no comment is written. The message
names the deployment, the commit and the environment, says that the deployment is `inactive`
and that `uat` did not run, and names the same way on. The run for `gh run rerun` is that of
the newest status of the deployment that has a log URL, since the `inactive` status may have
none; where no status has one, the message names the way on without that command.

#### R2.1: Another pull request took the instance

- **WHEN** after `uat` a newer deployment of another commit has the same `environment_url`
- **THEN** the FR is `Failed`, and the message names that deployment and its commit,
  `gh run rerun` and `egon resume <id>`

#### R2.2: Another pull request, another instance

- **WHEN** after a green `uat` against `https://pr-7.test.example.com` a newer deployment of
  another commit has `environment_url: https://pr-8.test.example.com`
- **THEN** the result counts, and the FR goes on to the merge

#### R2.3: The same commit deployed again

- **WHEN** during `uat` the head's deploy job ran again, at the same URL, and set the earlier
  deployment `inactive`
- **THEN** the result counts

#### R2.4: After the deploy job ran again

- **WHEN** the FR was `Failed` because its instance was taken, the commit got a newer
  deployment, and a person ran `egon resume <id>`
- **THEN** the next run runs `uat` against the newer deployment's URL

#### R2.5: Inactive before uat

- **WHEN** the head's only deployment has the statuses `success` with a log URL
  `…/actions/runs/77/job/88` and then `inactive` with the same log URL, and the stage starts
- **THEN** the FR is `Failed` at the first look, without a pause for `limits.deploy_minutes`;
  `uat` did not run, no request went to the URL, the pull request has no comment of the stage,
  and the message names the deployment, `inactive`, `gh run rerun 77 --failed -R <owner>/<repo>`
  and `egon resume <id>`

#### R2.6: The inactive status has no log URL

- **WHEN** the head's only deployment has the statuses `success` with a log URL
  `…/actions/runs/77/job/88` and then `inactive` without a log URL
- **THEN** the FR is `Failed` at once, and the message names
  `gh run rerun 77 --failed -R <owner>/<repo>` and `egon resume <id>`

#### R2.7: No status has a log URL

- **WHEN** the head's only deployment has the statuses `success` and then `inactive`, neither
  with a log URL
- **THEN** the FR is `Failed` at once, and the message names `egon resume <id>` and no
  `gh run rerun`

#### R2.8: Inactive before uat, then deployed again

- **WHEN** the FR was `Failed` because its deployment was `inactive` before `uat`, the commit
  got a newer deployment with `success` and a URL, and a person ran `egon resume <id>`
- **THEN** the next run runs `uat` against the newer deployment's URL

## Stop conditions

None beyond the general ones.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 9
fix_rounds: 0
tokens: 2190651
cost_usd: 1.44
session_seconds: 375
stopped: 0
```

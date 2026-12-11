---
id: "0015"
title: The test stage remote waits for the CI's deployment and runs uat against its URL
origin: owner
depends_on: ["0014"]
touches:
  - core/
  - templates/
  - skills/setup/SKILL.md
  - test/
  - CLAUDE.md
  - README.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A project with `remote` in `test_env` gets every FR tested on the test system its CI/CD deployed
it to, after the push. egon finds the URL in GitHub's deployment, checks it against the profile,
logs in with accounts only the core reads, and writes the result into the pull request; egon's
merge waits for green.

## Context

ADR-004 §2.2 (changed 2026-12-11, and again the same day after an independent review) is the
measure: the CI/CD deploys and egon never does; the deploy job references a GitHub environment
with its URL, so GitHub Actions records a deployment with statuses that carry the state and
`environment_url`; `deploy_environment` names it and `deploy_url` says where a test system may
be; `limits.deploy_minutes`; a deployment that came between, judged by its URL; the secrets of
`uat`, read by the core alone and replaced in every output; the result as a comment; the
template. ADR-006 §2.1 and §2.3: the gate, and the app reads Deployments. ADR-010 §2.3: the
secrets of `uat` as files.

What GitHub documents (read 2026-12-11; GitHub Docs, "Workflow syntax for GitHub Actions",
"Managing environments for deployment", "Deployments and environments", "REST API endpoints for
deployments" and "… for deployment statuses"):

- A job that references an environment creates a deployment; its `url` maps to `environment_url`.
  With `deployment: false` in the environment it creates none.
- "List deployments" filters by `sha` and `environment`; the permission is Deployments: read.
- On `pull_request`, `GITHUB_SHA` is the merge commit and `GITHUB_REF` is `refs/pull/N/merge`;
  a rule for branches on an environment is matched against that ref.
- `auto_inactive` (default true in the REST API) sets earlier successful deployments of an
  environment to `inactive` when a later one succeeds.

Open, and the first step of this FR, checked live in the sandbox with
`templates/deploy-test.yml`: which commit the deployment of a workflow on `pull_request`
carries, the PR's head or GitHub's merge commit; and whether a deployment of Actions gets
`inactive` when another pull request deploys to the same environment. The results go into
CLAUDE.md, and the core matches what they say.

The app's permissions are in `core/github/app.ts` (`APP_PERMISSIONS`); `egon doctor` reports
every permission the token lacks as an error (`core/doctor.ts`, `missingPermissions`). The run
publishes in `core/steps/publish.ts` and reads the CI in `core/github/ci.ts`; the merge gate is
`core/steps/gate.ts`. A secret's file is read by `core/secret.ts`, only with mode 0600 in a
folder with 0700; `core/wrap/http.ts` replaces the Telegram token in every text it gives back.

We build this by hand (Boris with Claude), not with a run of egon. egon keeps no specs of
itself: the requirements carry no `Spec:` line (ADR-011 §2.2).

## Scope

- The live check of the deployment's commit and of `inactive`, recorded in CLAUDE.md.
- The profile: `remote` in `test_env`, alone or after `local`; `deploy_environment` (default
  `test`); `deploy_url`; `uat_secrets`; `limits.deploy_minutes` (default 30).
- The secrets of `uat`: `egon secret uat <NAME>`, `egon host secret uat <NAME>`, only the core
  reads them, only the remote `uat` gets them, replaced by their names in every output.
- After the push: the CI's checks, the deployment of the commit, its URL against `deploy_url`,
  the wait for an answer, `uat`, the check for a deployment that came between, the comment on
  the PR.
- The merge gate of a code PR waits for a green remote `uat` of the head commit.
- The app's permission Deployments: read, in `APP_PERMISSIONS`, the setup's form and checklist,
  and `egon doctor`, only with `remote`.
- `templates/deploy-test.yml`, and `/egon:setup` showing it.

## Out of scope

- Writing or changing a project's workflow: a person does it (ADR-004 §2.2).
- The seed of a test system: the project's (ADR-004 §2.8).
- A commit status for the result: a person can always merge by hand (Boris, 2026-12-11).
- A model that summarizes or anonymizes test output (ADR-004 §2.2).
- Images in the comment: text only.

## Requirements

### R1: The profile takes the stage remote

`test_env` takes `[remote]` and `[local, remote]`. With `remote`, the profile needs
`commands.uat` and `deploy_url`. `deploy_environment` is the name of a GitHub environment,
default `test`. `deploy_url` is a list of origins: `https` only, no path; `*` stands for
characters within one label, never a dot, and a label of `*` alone needs three fixed labels after
it, one with a fixed part two (ADR-003 §2.2). `uat_secrets` is a list of names of environment
variables; a name that `env_pass` would refuse, or one of the core's own (`PATH`, `HOME`,
`EGON_*`, `DOCKER_HOST` …), is refused. `limits.deploy_minutes` is a number of minutes,
default 30. Without `remote`, `deploy_url` and `uat_secrets` are refused.

#### R1.1: remote alone

- **WHEN** the profile has `test_env: [remote]`, `commands.uat` and
  `deploy_url: ["https://test.example.com"]`
- **THEN** reading it reports no problem, and `deploy_environment` is `test`

#### R1.2: deploy_url is missing

- **WHEN** the profile has `test_env: [remote]` and no `deploy_url`
- **THEN** reading it reports a problem that names `deploy_url`

#### R1.3: An origin that is none

- **WHEN** `deploy_url` has `http://test.example.com`, `https://test.example.com/app`,
  `https://*.example.com` or `https://pr-*.com`
- **THEN** reading it reports a problem for each: `https` only, no path, three fixed labels after
  a label of `*` alone, two after one with a fixed part

#### R1.4: Origins that are fine

- **WHEN** `deploy_url` has `https://*.test.example.com` and `https://pr-*.example.com`
- **THEN** reading it reports no problem, and `https://pr-7.example.com` matches the second while
  `https://www.example.com` and `https://a.b.test.example.com` match neither

#### R1.5: A name the core keeps

- **WHEN** `uat_secrets` names `GH_TOKEN` or `PATH`
- **THEN** reading it reports a problem that names it

### R2: The secrets of uat

`egon secret uat <NAME>` stores a value from stdin in the Keychain; `egon host secret uat <NAME>`
stores it in `secrets/uat/<NAME>` of an autonomous project, a file of the core user with mode
0600 in a folder with 0700, which the command makes when it is missing (ADR-010 §2.3). `<NAME>`
is the name of an environment variable (capital letters, digits and `_`), as `uat_secrets` lists
it; a value has at least eight characters. Only the core reads them, and
it puts them into the env of the remote `uat` and of nothing else: not of the local `uat`, of
`up`, `down`, `verify` or a session. `egon doctor` names each one missing with the command that
stores it, and autonomous it checks that the agent cannot read them.

#### R2.1: Only the remote uat sees them

- **WHEN** `uat_secrets` is `[TEST_PASSWORD]`, the value is stored, and `test_env` is
  `[local, remote]`
- **THEN** the remote `uat` sees `TEST_PASSWORD`, and the local `uat`, `up`, `down`, `verify` and
  a session's env don't

#### R2.2: A missing secret

- **WHEN** `uat_secrets` names a secret that is not stored
- **THEN** `egon doctor` reports an error that names it and the command that stores it

#### R2.3: A short value

- **WHEN** `egon secret uat TEST_PASSWORD` gets a value of five characters
- **THEN** it is refused, and nothing is stored

#### R2.4: A name that is no name

- **WHEN** `egon host secret uat ../claude-token` runs
- **THEN** it is refused, and no file is written

#### R2.5: The file is the core's

- **WHEN** `egon host secret uat TEST_PASSWORD` stored a value
- **THEN** `secrets/uat/TEST_PASSWORD` has mode 0600, its folder 0700, both the core user's

### R3: The deployment of the commit

After the push the CI's checks come first; red is a fix round as always. Once they are complete
the core looks in `deploy_environment` for the newest deployment of the PR's commit, the commit
as the live check found it, and waits within `limits.deploy_minutes` until its latest status is
`success`. It checks that status's `environment_url` against `deploy_url`, waits until the URL
answers with a status below 500 (`limits.command_minutes`), and runs `uat` with `EGON_ENV_URL`
set to it and with the secrets of `uat`. After a fix round's push it waits for the deployment of
the new commit.

#### R3.1: uat against the deployment's URL

- **WHEN** the deployment of the PR's commit has a status `success` with
  `environment_url: https://pr-7.test.example.com`, and `deploy_url` is
  `["https://pr-*.test.example.com"]`
- **THEN** `uat` runs with `EGON_ENV_URL=https://pr-7.test.example.com`

#### R3.2: A URL outside deploy_url

- **WHEN** the deployment's `environment_url` is `https://www.example.com`, and `deploy_url` is
  `["https://pr-*.test.example.com"]`
- **THEN** `uat` does not run, the FR is `Failed`, and the notice names the URL and `deploy_url`

#### R3.3: No deployment in time

- **WHEN** no deployment of the commit reaches `success` within `limits.deploy_minutes`
- **THEN** the FR is `Failed`, and the notice names the environment, the commit and the limit

#### R3.4: The test system does not answer

- **WHEN** the deployment is `success` and its URL answers nothing or 503 within the limit
- **THEN** `uat` does not run, the FR is `Failed`, no fix round starts, and the notice names the
  URL

#### R3.5: The deploy failed

- **WHEN** the latest status of a deployment outside Actions is `failure` or `error`
- **THEN** a fix round starts, and its brief holds the status's description and log URL, marked
  as a quote

### R4: A deployment that came between

After `uat` the core reads the environment's deployments again. When a newer one of another
commit has the same `environment_url`, the result does not count: the FR is `Failed`, and the
notice names that deployment and the way on, the deploy job to run again
(`gh run rerun <run> --failed`) and then `egon resume <id>`. Its own deployment `inactive`
before `uat` starts counts the same. A newer deployment with another URL changes nothing. After
`egon resume <id>` the core takes the newest deployment of the commit.

#### R4.1: Another PR took the instance

- **WHEN** after `uat` a newer deployment of another commit has the same `environment_url`
- **THEN** the FR is `Failed`, and the notice names that commit, `gh run rerun` and
  `egon resume <id>`

#### R4.2: Another PR, another instance

- **WHEN** after a green `uat` against `https://pr-7.test.example.com` a newer deployment of
  another commit has `environment_url: https://pr-8.test.example.com`
- **THEN** the result counts, and the FR goes on to the merge gate

#### R4.3: After the deploy job ran again

- **WHEN** the commit has two deployments and `egon resume <id>` ran
- **THEN** the core waits for the newer one and runs `uat` against its URL

### R5: The result in the pull request, without a secret

The core writes the result as a comment on the PR, as it does the review's: green or red, the
URL, the commit, and at most the last 200 lines of `uat`'s output. Red starts a fix round with
the same lines in its brief, marked as a quote. In everything the core takes from `uat` (the
log, the brief, a notice, the comment) every value of `uat_secrets` is replaced by `[<NAME>]`,
in its plain, URL-encoded and base64 form, at the one place where the output is read. Base64
also inside a longer text: the stable middle of the value's code for each of the three offsets,
as in a Basic auth header.

#### R5.1: The comment

- **WHEN** `uat` against the deployment ends
- **THEN** the PR has a comment with the result, the URL and the commit

#### R5.2: No secret anywhere

- **WHEN** `uat` prints the value of `TEST_PASSWORD`
- **THEN** the comment, the brief, the log and the notice hold `[TEST_PASSWORD]`, never the value

#### R5.3: An encoded value

- **WHEN** `uat` prints the value URL-encoded or as base64
- **THEN** the comment holds `[TEST_PASSWORD]` in its place

#### R5.4: A Basic auth header

- **WHEN** `uat` prints `Authorization: Basic <base64 of "tester:" and the value>`
- **THEN** the comment holds no stretch of that code from which the value can be read back

### R6: egon's merge waits for it

With `remote` in `test_env`, the merge gate of a code PR passes only once `uat` against the
deployment of the head commit is green. A blocking PR and a PR with egon's own FRs do not wait.
A person can always merge by hand; the core then goes on with `post_merge` and `finish`.

#### R6.1: The gate waits

- **WHEN** the CI's checks are green and the remote `uat` of the head commit has not run yet
- **THEN** `merge-gate` does not pass and names the remote `uat`

#### R6.2: A blocking PR does not wait

- **WHEN** a blocking PR's checks are green in a project with `remote`
- **THEN** `merge-gate` passes without a deployment

#### R6.3: Merged by hand

- **WHEN** a person merged the PR while the remote `uat` was red or had not run
- **THEN** the next run goes on with `post_merge` and `finish`, as after any merge by hand

### R7: The app reads deployments

`APP_PERMISSIONS` has Deployments: read. The setup's form and checklist ask for it. `egon doctor`
asks for it only with `remote` in `test_env`: there an app whose token lacks it is an error with
the steps, add the permission on the app's page, then accept it in the installation. Without
`remote` it is no error, or a project that never uses it would fail doctor, and the daemon of an
autonomous one would not load.

#### R7.1: doctor names a missing permission

- **WHEN** the installation token has no `deployments` permission and `test_env` has `remote`
- **THEN** `egon doctor` reports an error that names Deployments: read and both steps

#### R7.2: Without remote it is no error

- **WHEN** the installation token has no `deployments` permission and `test_env` is `none`
- **THEN** `egon doctor` reports no error for the app

### R8: The skeleton of the deploy job

`templates/deploy-test.yml` is a workflow with a job on `pull_request` that references the
environment `test` with its URL from the deploy step (`${{ steps.deploy.outputs.url }}`), a
`concurrency` group per pull request, minimal `permissions`, and a deploy step the project fills
in. Its comments say: the token of this environment reaches the test system only, never
production; a build job without the environment and a deploy job with it, as the stricter form;
an environment with a rule for branches allows `refs/pull/*/merge`; no `deployment: false` and
no filter by paths, since every pull request of an FR must deploy; the seed with the accounts of
`uat_secrets` is the project's. `/egon:setup` shows it when the person chooses `remote`, and
says that the accounts are stored twice, in GitHub's secrets and with `egon secret uat`.

#### R8.1: The skeleton is valid

- **WHEN** the tests parse `templates/deploy-test.yml`
- **THEN** it is valid YAML, and its job has `environment.name`, `environment.url` and
  `concurrency`, and no `environment.deployment`

## Stop conditions

- The live check shows that GitHub's deployment carries neither the PR's head nor a commit the
  core can map to it: stop and ask; ADR-004 §2.2 changes first.
- The live check shows a behaviour of `inactive` that R4 does not cover: stop and name it; ADR-004
  §2.2 changes first.

## Owner checklist

- Before the merge: the live check done and recorded in CLAUDE.md.
- Before the merge: the app's permission Deployments: read added and accepted for the sandbox.
- Before the merge: a run in the sandbox with a deploy job on the skeleton and a test system,
  green and red once each, and once with a second pull request that deploys in between.

## Review record

- Decided with Boris on 2026-12-11 (ADR-004 §2.2, ADR-006 §2.3): the URL from GitHub's
  deployment, not from a command; the result as a comment; a template, not a deploy.
- An independent review on 2026-12-11, and what Boris decided on it:
  - `deploy_url`: the URL comes out of a step that code of the branch can steer, and `uat`
    writes; without the check it could run against production.
  - The deploy job runs code of the FR with the environment's secrets: accepted, with a token
    that reaches the test system only.
  - The secrets of `uat` came here from FR 0014: only the core, only the remote `uat`. The test
    system holds test data only.
  - Replaced by exact value, not by a model.
  - A deployment that came between is judged by its URL: a first draft compared commits and
    would have failed every FR beside another open pull request with an instance of its own.
    Other pull requests do deploy to the test system.
  - The gate holds egon's merge only, and only for code PRs; a test system that is down is
    `Failed`, not a fix round.
  - doctor asks for Deployments: read only with `remote`.
- On a second read the same day (Boris): the wildcard of `deploy_url` made stricter, since
  `https://*.example.com` matched `https://www.example.com` and `https://*.vercel.app` every
  host of a shared suffix; base64 inside a longer text, for a Basic auth header.
- `touches` names `CLAUDE.md`, which `core/fr.ts` reports as agent configuration: kept on purpose
  (Boris, 2026-12-11), since a person builds this FR and records the live check there.

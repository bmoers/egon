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
it to, after the push. egon finds the URL in GitHub's deployment and writes the result into the
pull request, and the merge waits for green.

## Context

ADR-004 §2.2 (changed 2026-12-11) is the measure: the CI/CD deploys and egon never does; the deploy
job references a GitHub environment with its URL, so GitHub Actions records a deployment with
statuses that carry the state and `environment_url`; `deploy_environment` names it;
`limits.deploy_minutes`; a deployment that came between; the result as a comment; the
template. ADR-006 §2.3: the app reads Deployments.

What GitHub documents (read 2026-12-11, GitHub Docs: "Deploying to a specific environment",
"Environment deployment event"): a job that references an environment creates a deployment;
the URL maps to `environment_url` in the deployments API, and it shows as "View deployment" in the
pull request.

Open, and the first step of this FR: which commit the deployment of a workflow on `pull_request`
carries, the PR's head or GitHub's merge commit. Checked live in the sandbox with
`templates/deploy-test.yml`; the result goes into CLAUDE.md, and the core matches what it says.

The app's permissions are in `core/github/app.ts` (`APP_PERMISSIONS`); `egon doctor` checks them
against the token. The run publishes in `core/steps/publish.ts` and reads the CI in
`core/github/ci.ts`; the merge gate is `core/steps/gate.ts`.

egon keeps no specs of itself: the requirements carry no `Spec:` line (ADR-011 §2.2).

## Scope

- The live check of the deployment's commit, recorded in CLAUDE.md.
- The profile: `remote` in `test_env`, alone or after `local`; `deploy_environment`
  (default `test`); `limits.deploy_minutes` (default 30).
- After the push: the deployment of the commit, the wait, `uat` against its URL, the check for a
  deployment that came between, the comment on the PR.
- The merge gate waits for a green remote `uat` of the head commit.
- The app's permission Deployments: read, in `APP_PERMISSIONS`, the setup's form and checklist,
  and `egon doctor`.
- `templates/deploy-test.yml`, and `/egon:setup` showing it.

## Out of scope

- Writing or changing a project's workflow: a person does it (ADR-004 §2.2).
- Images in the comment: text only.

## Requirements

### R1: The profile takes the stage remote

`test_env` takes `[remote]` and `[local, remote]`. With `remote`, the profile needs
`commands.uat`. `deploy_environment` is a name of a GitHub environment, default `test`;
`limits.deploy_minutes` a number of minutes, default 30.

#### R1.1: remote alone

- **WHEN** the profile has `test_env: [remote]` and `commands.uat`
- **THEN** reading it reports no problem, and `deploy_environment` is `test`

### R2: The deployment of the commit

After the push the core looks for the deployment of the PR's commit in `deploy_environment`, the
commit as the live check found it, and waits within `limits.deploy_minutes` until its latest
status is `success`. Then it runs `uat` with `EGON_ENV_URL` set to that status's
`environment_url` and with the secrets of `uat` (FR 0014). After a fix round's push it waits for
the deployment of the new commit.

#### R2.1: uat against the deployment's URL

- **WHEN** the deployment of the PR's commit has a status `success` with
  `environment_url: https://pr-7.test.example`
- **THEN** `uat` runs with `EGON_ENV_URL=https://pr-7.test.example`

#### R2.2: No deployment in time

- **WHEN** no deployment of the commit reaches `success` within `limits.deploy_minutes`
- **THEN** the FR is `Failed`, and the notice names the environment, the commit and the limit

#### R2.3: The deploy failed

- **WHEN** the deployment's latest status is `failure` or `error`
- **THEN** a fix round starts, and its brief holds the status's description and log URL

### R3: A deployment that came between

After `uat` the core reads the environment's latest successful deployment again. When it is no
longer the PR's commit, the result does not count, and the FR is `Failed`, naming the deployment
that came between.

#### R3.1: Another PR deployed

- **WHEN** after `uat` the environment's latest successful deployment is of another commit
- **THEN** the FR is `Failed`, and the notice names that commit

### R4: The result in the pull request

The core writes the result as a comment on the PR, as it does the review's: green or red, the URL,
the commit, and the last lines of `uat`'s output, with every value of `uat_secrets` blacked out.
Red starts a fix round with the same lines in its brief.

#### R4.1: The comment

- **WHEN** `uat` against the deployment ends
- **THEN** the PR has a comment with the result, the URL and the commit

#### R4.2: No secret in the comment

- **WHEN** `uat` prints the value of a secret of `uat_secrets`
- **THEN** the comment and the brief hold it blacked out, never the value

### R5: The merge waits for it

With `remote` in `test_env`, the merge gate passes only once `uat` against the deployment of the
head commit is green.

#### R5.1: The gate waits

- **WHEN** the CI's checks are green and the remote `uat` of the head commit has not run yet
- **THEN** `merge-gate` does not pass and names the remote `uat`

### R6: The app reads deployments

`APP_PERMISSIONS` has Deployments: read. The setup's form and checklist ask for it. `egon doctor`
reports an app whose token lacks it as an error with the steps: add the permission on the app's
page, then accept it in the installation.

#### R6.1: doctor names a missing permission

- **WHEN** the installation token has no `deployments` permission and `test_env` has `remote`
- **THEN** `egon doctor` reports an error that names Deployments: read and both steps

### R7: The skeleton of the deploy job

`templates/deploy-test.yml` is a workflow with a job on `pull_request` that references the
environment `test` with its URL from the deploy step (`${{ steps.deploy.outputs.url }}`), a
`concurrency` group per pull request, minimal `permissions`, and a deploy step the project fills
in. `/egon:setup` shows it when the person chooses `remote`.

#### R7.1: The skeleton is valid

- **WHEN** the tests parse `templates/deploy-test.yml`
- **THEN** it is valid YAML, and its job has `environment.name`, `environment.url` and
  `concurrency`

## Stop conditions

- The live check shows that GitHub's deployment carries neither the PR's head nor a commit the
  core can map to it: stop and ask; ADR-004 §2.2 changes first.

## Owner checklist

- Before the merge: a run in the sandbox with a deploy job on the skeleton and a test system,
  green and red once each.

## Review record

- Decided with Boris on 2026-12-11 (ADR-004 §2.2, ADR-006 §2.3): the URL from GitHub's
  deployment, not from a command; the result as a comment; a template, not a deploy.

---
id: "0020"
title: doctor warns when a branch's code may push with the CI's token on a base without protection
origin: owner
depends_on: []
touches:
  - core/
  - skills/setup/SKILL.md
  - test/
  - README.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

On a base without protection, nothing at GitHub stops a push to `main`. Where a workflow runs a
branch's code with a token that may write the repository's contents, a test written by a build
session could push to `main` itself and pass egon's gate by. `egon doctor` names every such
workflow, so the person can limit its token before egon merges by its own gate (FR 0019).

## Context

ADR-006 §2.1: with `merge: auto-unprotected` or `auto-unprotected-codeowners` on a base without
protection, egon's gate alone decides what egon merges; a push past egon is not its gate's to
hold. FR 0019's security review named the gap: CI that runs a pull request's code with a token
that may write contents.

GitHub (docs.github.com, "Workflow syntax", `permissions`, read 2026-12-12): the token starts
with the repository's default, then the workflow's `permissions`, then the job's. Only a pull
request from a fork gets its write permissions turned to read; egon's branches are in the
repository itself. `write-all` gives every permission; naming any permission sets the others to
`none`. `actions/checkout` keeps the token in the git config by default (`persist-credentials:
true`), so later steps can push with it.

Checked live on 2026-12-12 (`bmoers/egon-sandbox-open`): `GET
repos/{owner}/{repo}/actions/permissions/workflow` answers `{"default_workflow_permissions":
"read", …}` to the owner's `gh` login and `403 Resource not accessible by integration` to egon's
GitHub App, which has `actions: read`. So the core reads the workflows themselves and asks for
the default only where a job relies on it.

egon keeps no specs of itself: the requirements carry no `Spec:` line (ADR-011 §2.2).

## Scope

- A reader of the workflows on `origin/<base>`: which run a branch's code, and with which
  permission of contents each job's token runs.
- A check of `egon doctor`, area `ci token`, with the unprotected values on a base without
  protection with a required check.
- `/egon:setup` and the README: the advice to declare `permissions: contents: read`.

## Out of scope

- `pull_request_target` and `workflow_run`: they run the base's workflow, not the branch's; a
  workflow that checks out the branch there is the project's own risk.
- Tokens other than the CI's (secrets in the workflow, deploy keys).
- Changing a project's settings or workflows: egon names, a person changes.
- `merge: auto` and `manual`, and a protected base: there GitHub refuses the push to the base.

## Requirements

### R1: The workflows that run a branch's code

A workflow is a file `.github/workflows/*.yml` or `*.yaml` on `origin/<base>`. It runs a
branch's code when its `on` names `pull_request`, `pull_request_review`,
`pull_request_review_comment` or `create`, or names `push` unless that push is limited to the
base (`branches` is exactly the base) or to tags (`tags` or `tags-ignore` without `branches` or
`branches-ignore`). `on` may be a string, a list or a map, a filter a string or a list.

#### R1.1: A pull request

- **WHEN** a workflow has `on: pull_request`
- **THEN** it runs a branch's code

#### R1.2: A push to the base

- **WHEN** a workflow has `on: { push: { branches: [main] } }` and the base is `main`
- **THEN** it does not run a branch's code

#### R1.3: Any push

- **WHEN** a workflow has `on: [push]`
- **THEN** it runs a branch's code

#### R1.4: Tags only

- **WHEN** a workflow has `on: { push: { tags: ['v*'] } }`
- **THEN** it does not run a branch's code

### R2: The token of a job

A job's permission of contents comes from its own `permissions` when it has the key, else from
the workflow's, else from the repository's default. `write-all`, or a map with `contents:
write`, writes; `read-all`, `{}`, or a map without `contents: write` does not.

#### R2.1: Read at the top

- **WHEN** a workflow has `permissions: { contents: read }` and its job none
- **THEN** the job does not write

#### R2.2: Write in the job

- **WHEN** a job has `permissions: write-all`
- **THEN** the job writes, whatever the workflow says

#### R2.3: Nowhere

- **WHEN** neither the workflow nor the job has `permissions`
- **THEN** the job runs with the repository's default

### R3: doctor names them

With `merge: auto-unprotected` or `auto-unprotected-codeowners` on a base without protection
with a required check, `egon doctor` checks each workflow that runs a branch's code. A job that
writes, or that runs with the repository's default while that default is not readable or is
`write`, is a warning in the area `ci token` that names the file and the jobs, and whose fix is
to add `permissions: contents: read` at the top of the file. A workflow that cannot be read as
YAML is a warning that names it. Otherwise one `ok`. Never an error; nothing with `auto`,
`manual` or a protected base.

#### R3.1: Every job reads

- **WHEN** the only workflow has `on: pull_request` and `permissions: { contents: read }`
- **THEN** `ci token` is one `ok`

#### R3.2: A job that writes

- **WHEN** `ci.yml` has `on: pull_request` and its job `test` has `permissions: { contents:
  write }`
- **THEN** `ci token` is a warning that names `.github/workflows/ci.yml` and `test`

#### R3.3: The default, unreadable

- **WHEN** `ci.yml` has `on: pull_request` without `permissions`, and the default answers 403
- **THEN** `ci token` is a warning that says the job relies on the repository's default, which
  egon's identity cannot read

#### R3.4: The default, read

- **WHEN** the same, and the default answers `read`
- **THEN** `ci token` is one `ok`

#### R3.5: Protected

- **WHEN** the base is protected with a required check, or the profile says `merge: auto`
- **THEN** there is no check `ci token`

### R4: setup and README

`/egon:setup`, when the person chooses an unprotected value, advises `permissions: contents:
read` at the top of each workflow that runs on pull requests or on pushes to branches, and shows
doctor's check. The README's section on a base without protection says the same.

### R5: An FR that may change the CI is not taken

GitHub runs a branch's own workflow files, so the base's files do not bound an FR that may change
them. With `merge: auto-unprotected` or `auto-unprotected-codeowners`, an FR in `draft/` or
`ready/` whose `touches` has an entry in `.github/workflows/` or `.github/actions/`, or a folder
above one of them, is a problem of the FR: `run` does not take it and names it, and `egon
validate` and `egon next` name it (added on 2026-12-12, Boris, after the code review).

#### R5.1: CI in touches

- **WHEN** the profile says `merge: auto-unprotected` and an FR in `ready/` has `touches: [src/,
  .github/workflows/ci.yml]`
- **THEN** it is not taken, and the reason names `.github/workflows/ci.yml` and the CI

#### R5.2: auto

- **WHEN** the profile says `merge: auto` and an FR has `touches: [.github/]`
- **THEN** it is taken as before

### R6: Checks

`npm test`, the type check in `dev/` and `claude plugin validate .` are green, and the PR
description maps every requirement to its evidence.

## Stop conditions

- A requirement here contradicts ADR-006 §2.1: stop and name it; R5 came with its change.

## Owner checklist

- Before the merge: in `bmoers/egon-sandbox-open`, `egon doctor` from the branch shows `ci token`
  ok; with its workflow's job set to `contents: write` on `main` for the check, the warning, and
  `main` set back afterwards.

## Review record

- Proposed on 2026-12-12 after FR 0019's security review; the app's 403 decided reading the
  workflows over reading the setting. Confirmed by Boris the same day.

## Implementation notes

- **The workflows** (R1, R2, `core/ci-token.ts`): the `.yml` and `.yaml` files directly in
  `.github/workflows/` on `origin/<base>`, read as YAML in the failsafe schema (so `on` stays a
  key, not the YAML 1.1 boolean). `runsBranchCode` takes `on` as a string, a list or a map;
  `push` limited to the base, or to tags, does not count. A job's token is its own
  `permissions`, else the workflow's, else the repository's default; `write-all` or `contents:
  write` writes. A file that is not valid YAML (an anchor included) is named, never guessed at.
- **doctor** (R3, `ciTokenChecks` in `core/doctor.ts`): inside the check of the base protection,
  only with an unprotected value on a base without protection with a required check. It asks
  for the repository's default only when a job relies on it; a 403 is "egon's identity cannot
  read". One warning per workflow, naming the jobs and the fix; otherwise one `ok`.
- **setup and README** (R4): the advice to put `permissions: contents: read` at the top of each
  workflow that runs a branch's code, and doctor's line `ci token`.
- **`/code-review` (medium)** found seven points. Taken: three more events run a branch's code
  (`pull_request_review`, `pull_request_review_comment`, `create`, which egon's push of a new
  branch fires; R1 says so since); a base missing in the checkout, or a file git cannot give, is
  named instead of read as no workflow; the check has its own area and never errs; the fix
  names a workflow of its own for a job that must write (an `if:` in the job still counts); a
  failure other than 403 names its status; a filter written as one string. And: GitHub runs the
  branch's own workflow files, so an FR whose `touches` allow `.github/workflows/` or
  `.github/actions/` would run its changed CI as soon as egon pushes it, whatever the base's
  files say (the scope check before the push keeps every other FR from changing them). Decided
  by Boris (option A): such an FR is not taken with the unprotected values; R5 and ADR-006 §2.1.
- **R5** (`touchesCi` and `CI_FOLDERS` in `core/touches.ts`, `checkFr` in `core/fr.ts`): by the
  profile, not the protection of the moment, so `egon validate` names it while the FR is
  written. `waitsForPerson` (FR 0019) takes the same folders. Along: the doc comment of
  `isAgentConfig`, which FR 0019 had left above `hasOddCharacter`, is back in its place.
- **The owner checklist** (2026-12-12, `bmoers/egon-sandbox-open`, egon from the branch):
  `ci token` was ok with the workflow's `permissions: contents: read`; with them taken out on
  `main` for the check, the warning named `.github/workflows/ci.yml`, the job `ci` and the
  default egon's app cannot read; `main` was set back right after (a revert).
  `egon validate` refused a draft whose `touches` named `.github/workflows/ci.yml` with R5's
  reason (a local file, never pushed).

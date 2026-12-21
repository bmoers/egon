---
id: "0031"
title: A red base says whether CI is green on the same commit
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - docs/whats-next.md
new_dependencies: []
---

## Goal

When `verify` is red on the base, the person learns at once whether the project's CI is green on
the same commit, and so whether the cause is more likely this machine than the code.

## Context

- `verify` on the base runs before the first build (ADR-004 §2.4, `core/base-verify.ts`); red
  holds the queue for that commit, is tried again twice by itself (`RETRY_AFTER_MS`), and the
  notice `baseRed` (`core/i18n.ts`) names the base, the commit and how it ended.
- Twice the cause was the machine, not the code, while CI was green for the same commit: a test
  that timed out on a Mac under load (2026-12-16, the reason for the tries), and a client
  project's browser tests in an autonomous run (2026-12-21), where Chromium cannot start for the
  agent (ADR-010 §2.13). In both, the notice said only "verify is red on the base", and a person
  had to find out by hand that CI was green.
- The core already reads a commit's checks (`checksOf`, `verdictOf`, `requiredChecksOf` in
  `core/github/ci.ts`), for the CI wait and `post_merge`.

## Scope

- When `verify` ends red on the base, the core reads the checks of that commit that the merge
  gate requires (the base's required checks, or `required_checks` of the profile), and the notice
  `baseRed`, `egon status` and the local page say what it found.
- Green there: the notice says that CI is green on the same commit, names the checks, and says
  that the cause is more likely this machine (its tools, its users, its domain) than the code.
- Red there: the notice says CI is red too.
- Running, none, or not readable: the notice says nothing about CI, as today.

## Out of scope

- Anything that changes what red means: a red base holds the queue whatever CI says. The FR is
  the measure, and `verify` on this machine is what the core can rely on (ADR-004 §2.4).
- Waiting for CI that is still running.
- Reading which tests failed from the log (runner-specific).
- The browser in an autonomous run itself: ADR-010 §2.13.

## Approach

- In `core/base-verify.ts`, after a red result: one call of `checksOf` for the commit and
  `verdictOf` against `requiredChecksOf(baseProtection(…), profile)`; keep the verdict and the
  check names in `BaseVerify` (`ci`), so the tries after it and `egon status` need no new call.
- A failure to read GitHub is no error of the base: the result is kept without `ci`.
- `baseRed` and the next step (`fixBase`) get the verdict; `de` and `en`.

## Requirements

### R1: CI green on the red commit

When `verify` is red on the base and every check the merge gate requires is green on that
commit, the notice and `egon status` say that CI is green on that commit, name the checks, and
say that the cause is more likely this machine than the code. The queue stays held, as before.

#### R1.1: Green CI

- **WHEN** `verify` ends red on base commit `abc1234` and the required check `verify` is green on
  `abc1234`
- **THEN** the notice names `abc1234`, says that CI is green there with `verify`, and names this
  machine as the likely cause, and no session starts

#### R1.2: The tries after it

- **WHEN** the second try on the same commit is red too
- **THEN** `egon status` still says that CI is green there, without a new call to GitHub

### R2: CI red on the red commit

When a required check is red on that commit, the notice says that CI is red too.

#### R2.1: Red CI

- **WHEN** `verify` ends red on the base and the required check `verify` is red on that commit
- **THEN** the notice says that CI is red there too, and names no machine as the cause

### R3: CI unknown

When the required checks are running, missing, or GitHub cannot be read, the notice is as today.

#### R3.1: Running

- **WHEN** `verify` ends red on the base and the required check is still running
- **THEN** the notice says nothing about CI

#### R3.2: GitHub not readable

- **WHEN** reading the checks fails
- **THEN** the base is red as before, the notice says nothing about CI, and the run goes on

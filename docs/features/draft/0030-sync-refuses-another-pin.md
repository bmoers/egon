---
id: "0030"
title: egon sync refuses while the base pins another release, so the skills stop
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - skills/
  - README.md
  - CLAUDE.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A person who uses egon only through its skills learns, before the skill's first step, that the
base pins another release than the one installed in this clone, and is told to run
`egon update`; no skill goes on with the old release.

## Context

- `egon run` refuses when the base pins another release tag than the one it runs (FR 0013,
  `pinRefusal` in `core/run.ts`); an autonomous daemon installs the pinned one itself.
  `egon doctor` reports it as an error (`core/doctor.ts`, area `plugin`).
- `egon sync` (`core/commands/sync.ts`) checks nothing of the sort. The skills `new`, `ready`,
  `design`, `specs` and `implement` run it first and go on unless it keeps the checkout from the
  base. So a person who only uses the skills works with the old release without a word.
- The probe of 2026-12-20 (`CLAUDE.md`, "A raised pin on a machine that installed the old
  one"): after a raised pin, neither `claude -p`, `claude plugin update` nor the marketplace's
  auto-update in an interactive session brought the installed plugin to the new tag; only
  `claude plugin marketplace add …@<tag>` does, which `egon update` runs (ADR-006 §2.6).
- `sync` reads the profile strictly (`loadBaseProfile` without `forPin`): a release that does
  not know a key a newer one added to the profile fails there with a profile error and never
  reaches a comparison. `run` and `update` read only what the pin needs first
  (`parseProfileForPin`, `core/profile.ts`).

## Scope

- In `egon sync`: read the base's pin first, as `run` does, and refuse while it names another
  release tag than the one installed, before anything in the checkout changes.
- In the five skills that run `egon sync` first: stop on that refusal.
- README, `CLAUDE.md` where it says what checks the pin, What's next.

## Out of scope

- `egon sync` installing the pinned release itself: `egon update` swaps the release the running
  skill session runs from, and may open a pin PR; it stays a person's command.
- Two projects on one machine that pin different tags (the registration is per machine): a later
  FR, if at all.
- `egon doctor` and `egon run`: unchanged.

## Approach

- One comparison for `run` and `sync`: the code of `pinRefusal` (`core/run.ts`) moves where
  both use it, with its rules: no check where egon runs from a working tree (no installed
  release), none for a pin that is no release tag `vX.Y.Z`.
- `sync` fetches, reads the pin from `origin/<base>` with `forPin`, compares, and only then
  reads the profile strictly and does what it does today. The refusal changes nothing in the
  checkout: no draft put back, no fast-forward.

## Requirements

### R1: sync refuses another pin

`egon sync` from an installed release ends with exit 1 (refused) while `origin/<base>` pins
another release tag. Its message names the base, the pinned tag and the running release, and as
the next steps `egon update` and a new Claude Code session. Nothing in the checkout changes: the
branch stays at its commit, and no file is put back.

#### R1.1: Another pin

- **WHEN** the installed release is `v0.45.2` and `origin/main` pins `v0.45.3`
- **THEN** `egon sync` ends with exit 1, names `main`, `v0.45.3`, `v0.45.2`, `egon update` and a
  new session, and `HEAD` and the working tree are as before

#### R1.2: The same pin

- **WHEN** `origin/main` pins the installed release
- **THEN** `egon sync` does what it does today

#### R1.3: A working tree

- **WHEN** egon runs from a working tree, not from an installed release
- **THEN** `egon sync` does not compare and does what it does today

#### R1.4: A pin that is no release tag

- **WHEN** `origin/main` pins a branch or a commit
- **THEN** `egon sync` does not compare and does what it does today

#### R1.5: A newer profile

- **WHEN** the profile on `origin/main` has a key the installed release does not know, and the
  pin names another release
- **THEN** `egon sync` refuses with the message of R1.1, not with a profile error

#### R1.6: A newer profile under the same pin

- **WHEN** the profile on `origin/main` has a key the installed release does not know, and the
  pin names the installed release
- **THEN** `egon sync` ends with the profile error, as today

### R2: The skills stop

Each skill that runs `egon sync` first (`new`, `ready`, `design`, `specs`, `implement`) stops
when it refuses: it tells the person in a sentence that the base pins another release, gives
`egon update` and a new session as the way on, and writes, commits and opens nothing. The review
decides this by reading the five `SKILL.md` against it.

### R3: The documents

The README says that the skills and `egon sync` refuse another pin and what to do, and
`CLAUDE.md` and What's next say which commands compare the pin. The review decides this by
reading them against R1 and R2.

### R4: Checks

`node --test 'test/*.test.ts'`, the type check and `claude plugin validate .` pass.

## Stop conditions

- The comparison would need to read the running release from somewhere else than `run` reads
  it today: stop and name it.

## Owner checklist

- After the release: in the sandbox, with the clone still on the release before, raise the pin
  to it; `/egon:new` stops at its first step and names `egon update`; after `egon update` and a
  new session it goes on.

## Review record

- Built in conversation with Boris on 2026-12-20, after the probe of the marketplace's
  auto-update. Refuse rather than warn (Boris: "Abbrechen"): a warning can get lost in the
  conversation, and an FR written with an old release can carry an old format. `sync` does not
  install the release itself (out of scope).
- Weighed and left: a branch `stable` that CI moves after a green `main`, with the marketplace's
  auto-update on, instead of a tag per project. It would skip the sandbox before a project gets
  a release, let clones run different releases for a while, leave `run` nothing to compare, and
  not reach the headless daemon; and in the probe the auto-update did not move the installed
  plugin at all. The tag pin stays (Boris).

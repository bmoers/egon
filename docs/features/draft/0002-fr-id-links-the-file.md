---
id: "0002"
title: FR ID on the local page links the FR file
origin: owner
depends_on: []
touches:
  - core/state.ts
  - core/steps/reserve.ts
  - core/dashboard.ts
  - test/github.test.ts
  - test/local-channel.test.ts
new_dependencies: []
design:
  - "FrCard, ID as a link (docs/design/README.md, FrCard; class id as today)"
---

## Goal

The ID on the card of an FR and on a question opens the FR file on GitHub as it was on the base
when the FR started.

## Context

Since the dashboard, `reserve` keeps the `title` in the `FrState`, but not the path. `FrState` has
`baseSha` (the commit of `origin/<base>` the FR started from), and the page knows `repoUrl`. A link
to `blob/<base>/<path>` breaks after the merge, because the FR is then in `done/`; a link to
`blob/<baseSha>/<path>` stays valid, and the text before `## Implementation notes` is the same
byte for byte from `ready/` on (ADR-003 2.3).

## Scope

- `FrState` gets an optional field `path` (the path of the FR file on the base at reservation);
  `reserve` sets it together with `title`.
- The ID on the card (`FrCard`) and on the question (`QuestionCard`) is a link to
  `<repoUrl>/blob/<baseSha>/<path>` when `path` and `repoUrl` are there; otherwise text as today.

## Out of scope

- A link to the version in `done/` or to the FR branch.
- Filling in older run states without `path` after the fact.

## Acceptance requirements

1. After `reserve`, the `FrState` contains `path`, equal to the path of the FR file in `ready/`.
2. With `path` and `repoUrl`, the ID on the card is a link to
   `<repoUrl>/blob/<baseSha>/<path>`.
3. On an open question, the ID is the same link under the same conditions.
4. Without `path` or without `repoUrl`, the ID is text as today.
5. Path and URL are escaped.
6. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
7. The PR description maps every requirement to its evidence.

## Test requirements

- T1: `reserve` on an FR `docs/features/ready/0001-a.md` → `readFrState(...).path` is
  `docs/features/ready/0001-a.md`.
- T2: Page with `repoUrl: https://github.com/o/r`, an FR with `baseSha: abc…` and `path` → the card
  contains `href="https://github.com/o/r/blob/abc…/docs/features/ready/0001-a.md"` around the ID.
- T3: As T2, with an open question of the FR → the question contains the same link.
- T4: FR without `path` → no `href` with `/blob/` in the card.
- T5: Page without `repoUrl` → no `href` with `/blob/` in the card.

## Stop conditions

None.

## Owner checklist

None.

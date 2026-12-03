---
id: "0009"
title: Settled notices fold away on the local page
origin: owner
depends_on: ["0003"]
touches:
  - core/dashboard.ts
  - core/i18n.ts
  - test/dashboard.test.ts
  - test/local-channel.test.ts
new_dependencies: []
design:
  - "NoticeItem as today, and a details element for the earlier notices (docs/design/README.md)"
---

## Goal

The notices section of the local page shows only what is current; a notice that a later one has
settled folds into "Earlier", closed by default.

## Context

The page lists every notice of the run, newest first, in its notices section (`core/dashboard.ts`);
a notice for a waiting FR is loud (`notice--loud`). On egon.works (2026-12-03) the "Needs approval"
of FR 0004 still stood loud after its merge, next to the newer notices. Boris decided on
2026-12-03: settled notices go folded under "Earlier". FR 0003 brings the notices of earlier runs
onto the page; they fold the same way.

## Scope

- A notice is settled when a newer notice exists for the same FR, or, for a notice without an FR,
  when a newer notice without an FR exists.
- The notices that are not settled show as today, newest first.
- The settled ones show below them in a `details` element "Earlier (n)", closed, newest first, never
  loud.

## Out of scope

- Deleting notices, or a limit beyond the one the page has.
- Notices on other channels.

## Acceptance requirements

1. With "Needs approval" and then "Merged" for FR 0004, only "Merged" shows outside "Earlier";
   "Needs approval" is inside, not loud.
2. Notices of two FRs: the newest of each shows outside "Earlier".
3. Two notices without an FR: only the newer one shows outside "Earlier".
4. "Earlier (n)" names the number of settled notices and is closed; without settled notices it is
   not there.
5. All values are escaped as today.
6. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
7. The PR description maps every requirement to its evidence.

## Test requirements

- T1: Requirement 1.
- T2: Requirement 2.
- T3: Requirement 3.
- T4: Requirement 4.

## Stop conditions

None beyond the general ones.

## Owner checklist

None.

## Implementation notes

Built by hand in this repository on request (Boris, 2026-12-03), not by a run of egon; checked with `npm test`, the type check and `/code-review`.

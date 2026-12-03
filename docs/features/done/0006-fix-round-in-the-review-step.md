---
id: "0006"
title: A fix round shows as part of the review on the local page
origin: owner
depends_on: []
touches:
  - core/dashboard.ts
  - core/i18n.ts
  - test/dashboard.test.ts
new_dependencies: []
design:
  - "Stepper as today (docs/design/README.md); no new icon, the sprite has no loop icon"
---

## Goal

Once an FR has reached its review, the stepper on its card on the local page never goes back to
Build: during a fix round, Review stays the current step and says which fix round runs.

## Context

After a review with findings, the core starts a fix round: a build session again, then a review
(`fixRound` in `core/run.ts`). The FR's stage is `build` again meanwhile, and the card's stepper
(`stepper` in `core/dashboard.ts`, stages build, review, deploy) shows Build as current, as if the
FR went back. Boris (2026-12-03, egon.works): confusing; the process should go on to the right or
show as a loop. The card already shows "Fix round n of m" in its meta line
(`m.page.fixRound`). The design system's icon sprite has no loop icon (`docs/design/icons.svg`),
and new icons are out of scope.

## Scope

- In `stepper`, an FR with a fix round above 0 shows Build as done and Review as the current step,
  in stage `build` and in stage `review`; the Review step's label names the fix round ("Review, fix
  round 1 of 2"), also in its screen-reader text.
- An FR that fails during a fix round shows Review as the failed step.
- Without a fix round, the stepper is as today.

## Out of scope

- The stages and statuses in the run state (`core/state.ts`).
- New icons, colours or components.

## Acceptance requirements

1. An FR in fix round 1 of 2, stage `build`, status `running`: the stepper shows Build done, Review
   current with "fix round 1 of 2" in its label, Deploy not reached.
2. The same FR in stage `review` shows the same stepper.
3. An FR in fix round 1 that is `failed` in stage `build` shows Review as the failed step.
4. An FR without a fix round shows the stepper as before (the existing tests pass unchanged).
5. The markup uses only the Stepper component's classes and the existing icons.
6. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
7. The PR description maps every requirement to its evidence.

## Test requirements

- T1: Requirement 1 on the rendered card.
- T2: Requirement 2.
- T3: Requirement 3.

## Stop conditions

None beyond the general ones.

## Owner checklist

None.

## Implementation notes

Built by hand in this repository on request (Boris, 2026-12-03), not by a run of egon; checked with `npm test`, the type check and `/code-review`.

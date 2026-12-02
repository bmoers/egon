---
id: "0007"
title: From the local page, a person makes a watching run look again at once
origin: owner
depends_on: []
touches:
  - core/local-channel.ts
  - core/dashboard.ts
  - core/run.ts
  - core/commands/run.ts
  - core/i18n.ts
  - test/local-channel.test.ts
  - test/run.test.ts
  - test/dashboard.test.ts
new_dependencies: []
design:
  - "Button and form as the answer form of a question (docs/design/README.md); label 'Look again now'"
---

## Goal

A person who has just approved or merged a pull request on GitHub makes the watching run look
again at once from the local page, instead of waiting up to two minutes for its next look.

## Context

While it watches, `egon run` pauses two minutes between looks (`watchSeconds: 120`, `settle` in
`core/run.ts`), also while an FR waits for an approval or a merge. The page shows the pause in its
banner ("Watching since …", next look at …; `core/dashboard.ts`). Boris (2026-12-03, egon.works):
after the approval one only waits; a button would end that. The page's forms are guarded by the
cookie, the Origin check and a form token (ADR-008 §2.2, `/answer` in `core/local-channel.ts`).
The page approves and merges nothing (ADR-008); the button ends only the pause.

## Scope

- While the run watches, a form with one button "Look again now" in the watch banner and on every
  card waiting for approval.
- `POST /look` with the same checks as `/answer`; it ends the run's current watch pause, and the run
  looks again as after a full pause. It answers with a redirect to the page. More than one request
  within 10 seconds counts as one.
- Without watching (`--once`, `watch: false`) there is no button, and `POST /look` answers 409.
- The form works without the page's script.

## Out of scope

- Approving, merging or answering anything from this button.
- A shorter or configurable pause.

## Acceptance requirements

1. With the run in its watch pause, a valid `POST /look` ends the pause within one second, and the
   run looks at GitHub again.
2. A `POST /look` without the cookie, with another Origin or with a wrong form token is refused
   with 403, and the pause goes on.
3. Without watching, the page has no such button, and `POST /look` answers 409.
4. Two valid requests within 10 seconds make one look.
5. The page shows the button in the watch banner and on a card waiting for approval, and nowhere
   else.
6. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
7. The PR description maps every requirement to its evidence.

## Test requirements

- T1: Requirement 1 with a run whose pause is a fake sleep that the request ends.
- T2: The three refusals of requirement 2.
- T3: Requirement 3.
- T4: Requirement 4.

## Stop conditions

None beyond the general ones.

## Owner checklist

None.

## Implementation notes

Built by hand in this repository on request (Boris, 2026-12-03), not by a run of egon; checked with `npm test`, the type check and `/code-review`.

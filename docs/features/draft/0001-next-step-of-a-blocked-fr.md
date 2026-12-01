---
id: "0001"
title: Next step of a blocked FR on the local page
origin: owner
depends_on: []
touches:
  - core/state.ts
  - core/steps/block.ts
  - core/dashboard.ts
  - core/i18n.ts
  - test/block.test.ts
  - test/local-channel.test.ts
new_dependencies: []
design:
  - "Alert with tone-blocked, built like the alert of Failed in FrCard (docs/design/README.md, FrCard)"
  - "NextStep as in the notice (docs/design/README.md, NoticeItem)"
---

## Goal

The card of a blocked FR on the local page says which stop condition applied, what a person has
to do and where the blocking PR is, as the notice `stopped` already says.

## Context

Today `block()` in `core/steps/block.ts` sets only `status: 'blocked'` in the `FrState`, and
`failure.message` to `stop condition <n>`. The stop's `needed` is in the FR section `## Blocked`
and in the notice, the blocking PR in `block.json`. So the card shows only the badge and the PR
of the FR itself (`docs/whats-next.md`, table "Open on the dashboard", row "Next step of a
`blocked` FR").

## Scope

- `FrState` gets an optional field `stop` with `condition`, `needed` and `pr` (number and URL of
  the blocking PR). `block()` writes it together with `status: 'blocked'`.
- With `status: 'blocked'` and a `stop` present, `FrCard` shows an alert with `tone-blocked`: a
  title with the number of the condition (text from the catalog, e.g. "Stopped: condition 6"),
  `needed` as the next step, a link to the blocking PR.
- Texts in en and de in the catalog `page`.

## Out of scope

- Filling in older run states without `stop` after the fact; they keep showing only the badge.
- The notice `stopped` and the section `## Blocked` stay as they are.
- The short text of the condition (`stopTitle`, English only) on the page.
- `STATE_VERSION` stays; the field is optional.

## Acceptance requirements

1. After `block()`, the `FrState` contains `stop.condition`, `stop.needed` and `stop.pr` with the
   number and URL of the blocking PR.
2. The card of an FR with `status: 'blocked'` and `stop` shows an alert with `tone-blocked`, the
   condition, `needed` and a link to the blocking PR.
3. The card of an FR with `status: 'blocked'` without `stop` looks as it does today (no alert).
4. `needed` and the condition are escaped; a long word with `/` wraps with `<wbr>` like the other
   texts.
5. The texts are in the catalog in en and de; none is fixed in the markup.
6. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
7. The PR description maps every requirement to its evidence.

## Test requirements

- T1: `block()` with `{ condition: '6', evidence: '…', needed: 'A person splits the FR.' }` on an
  FR with a run state → `readFrState(...).stop` is `{ condition: '6', needed: 'A person splits the
  FR.', pr: { number, url } }` with the PR from the stub.
- T2: Page with an FR `blocked` with `stop` → the HTML contains `tone-blocked` in an alert, the
  text of `needed` and an `href` to the URL of the blocking PR.
- T3: Page with an FR `blocked` without `stop` → no alert in the card.
- T4: `needed` with `<script>` and `"` → only escaped in the HTML.
- T5: Language de → the title of the alert comes from the German catalog.

## Stop conditions

None.

## Owner checklist

None.

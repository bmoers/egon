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
  - test/dashboard.test.ts
new_dependencies: []
---

## Goal

The card of a blocked FR on the local page says which stop condition applied, what a person has
to do and where the blocking PR is, as the notice `stopped` already says.

## Context

Today `block()` in `core/steps/block.ts` sets only `status: 'blocked'` in the `FrState`, and
`failure.message` to `stop condition <n>`. The stop's `needed` is in the FR section `## Blocked`
and in the notice, the blocking PR in `block.json`. So the card shows only the badge and the PR
of the FR itself (`docs/whats-next.md`, table "Open on the dashboard", row "Next step of a
`blocked` FR"). The notice reaches every channel (Telegram, the Mac's notification, the page's
list of notices) and stays as it is; the card keeps what it says while the FR waits.

The card has the parts already, so no screens of the design (ADR-007) are needed: an alert built
like the one of Failed in `frCard` (`core/dashboard.ts`), with the tone `tone-blocked` the page
already has for a halt, and the next step as `next()` writes it for Failed and the notices
(`docs/design/README.md`, FrCard and NoticeItem).

egon keeps no specs of itself: the requirements carry no `Spec:` line (ADR-011 §2.2).

## Scope

- `FrState` gets an optional field `stop` with `condition`, `needed` and `pr` (number and URL of
  the blocking PR). `block()` writes it together with `status: 'blocked'`.
- With `status: 'blocked'` and a `stop`, `frCard` shows an alert with `tone-blocked`: a title
  with the number of the condition, `needed` as the next step, a link to the blocking PR.
- Texts in en and de in the catalog `page`.

## Out of scope

- Filling in older run states without `stop` after the fact; they keep showing only the badge.
- The notice `stopped` and the section `## Blocked` stay as they are.
- The short text of the condition (`stopTitle`, English only) on the page.
- `STATE_VERSION` stays; the field is optional.

## Requirements

### R1: block() keeps the stop in the run state

After `block()`, the `FrState` has `stop` with the condition, what it takes to continue
(`needed`) and the number and URL of the blocking PR, besides `status: 'blocked'`.

#### R1.1: A blocked FR

- **WHEN** `block()` runs with condition `6` and `needed` "A person splits the FR." on an FR
  with a run state
- **THEN** its `FrState` has `stop` `{ condition: '6', needed: 'A person splits the FR.', pr:
  { number, url } }` with the blocking PR

### R2: The card shows the stop

The card of an FR with `status: 'blocked'` and a `stop` shows an alert with `tone-blocked`: a
title with the condition from the catalog, `needed` as the next step, and a link to the blocking
PR. Without a `stop` the card is as it is today.

#### R2.1: With a stop

- **WHEN** the page shows an FR `blocked` with a `stop`
- **THEN** its card has an alert with `tone-blocked`, the condition, the text of `needed` and a
  link to the URL of the blocking PR

#### R2.2: Without a stop

- **WHEN** the page shows an FR `blocked` without a `stop`
- **THEN** its card has no alert

#### R2.3: German

- **WHEN** the page is in German
- **THEN** the alert's title comes from the German catalog

### R3: Escaped and wrapped

`needed` and the condition are escaped; a long word with `/` wraps as in the other texts.

#### R3.1: Markup in needed

- **WHEN** `needed` holds `<script>` and `"`
- **THEN** the page has them only escaped

### R4: Checks

`npm test`, the type check in `dev/` and `claude plugin validate .` are green, and the PR
description maps every requirement to its evidence.

## Stop conditions

None beyond the general ones.

## Owner checklist

None.

## Review record

- Written on 2026-12-03 for egon to build on itself; brought into the form of FR 0019 on
  2026-12-12 (requirements with scenarios, the field `design` left out since FR 0017 means
  screens by it, and the card has the parts) and built by hand: egon has no profile of its own
  yet (Boris, 2026-12-12).

## Implementation notes

- **The run state** (R1): `FrState.stop` (`core/state.ts`) with the condition, `needed` and the
  blocking PR, written by `block()` (`core/steps/block.ts`) with `status: 'blocked'`; optional,
  so run states from before stay valid and keep showing only the badge.
- **The card** (R2, R3, `frCard` in `core/dashboard.ts`): an alert `tone-blocked` as the one of
  Failed, with the icon `blocked`, the title `stoppedBy`, the next step from `next()` and a row
  of the same form for the blocking PR, its link from `prLink`. Escaped through `e()`, long
  words wrapped through `wrapping()` (25 characters and more).
- **The texts** (R2.3): `stoppedBy` and `blockingPr` in the catalog `page`, `en` and `de`.
- **`/code-review` (medium)**: no bug; three points. Taken: What's next named the FR as still in
  `draft/`; the field says it counts only while `status` is `blocked`. Left: the card's head
  still links the FR's own PR, closed by the block, besides the blocking PR in the alert, which
  names it as such; the head was not this FR's to change.
- **Seen** (2026-12-12): the card rendered on egon's styles and icons with Playwright, at
  1280 px light in English and at 390 px dark in German, beside a Failed card: the alert has the
  badge's tone, its two rows wrap on the phone.

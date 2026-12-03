---
id: "0005"
title: The page and the terminal speak English; notifications and Telegram the person's language
origin: owner
depends_on: []
touches:
  - core/commands/run.ts
  - core/local-channel.ts
  - core/channels.ts
  - core/run.ts
  - test/local-channel.test.ts
  - test/run.test.ts
  - test/telegram.test.ts
new_dependencies: []
---

## Goal

Whatever `language` says, the local page and the terminal of `egon run` are in English, the
notices' lines and next steps included; desktop notifications and Telegram stay in the person's
language, so that a person away from the terminal understands at once what happened.

## Context

The core has an `en` and a `de` catalog (`core/i18n.ts`); `egon run` picks one by `language` in
`.claude/egon.local.md`, else by the profile's (`personMessages` in `core/commands/run.ts`), and
hands it to every channel and to the run, which writes the notices' lines and next steps with it.
On egon.works (2026-12-03, `language: de`) the terminal and the page mixed the two: a German
frame around English details ("[waiting_approval] FR 0004: a review is requested from bmoers",
"weiter: …"). Boris decided on 2026-12-03: the page and the terminal in English; notices that
reach the person elsewhere in their language, or they may not understand the question or the
problem. Telegram and desktop notifications already send only texts from the catalog and the FR
(`m.tg.notice`, `m.event`, the question's frame), never the notice's line. ADR-008 states the
split (the line "Language").

## Scope

- `egon run` uses the English catalog for the run (the notices' lines and next steps), the
  terminal channel, the terminal lines it prints itself and the local page.
- Desktop notifications of the local channel, Telegram notices and Telegram questions keep the
  person's catalog, chosen as today.

## Out of scope

- The catalogs themselves; `language` and how it is chosen.
- `language` in the profile and what it decides for the repository and GitHub (ADR-003).
- Texts from git, GitHub or sessions.

## Acceptance requirements

1. With `language: de` in `.claude/egon.local.md`, the notices `egon run` prints in the terminal
   (line, next step, the labels) and the line with the local page's address are English.
2. With `language: de`, the local page has `lang="en"`, English labels, English notices and times
   formatted in English.
3. With `language: de`, a desktop notification's text and a Telegram notice or question use the
   `de` catalog.
4. With `language: en`, nothing changes; the existing tests pass.
5. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
6. The PR description maps every requirement to its evidence.

## Test requirements

- T1: A run with `language: de` sends a notice whose line and next step are the English texts,
  and the terminal channel prints them with English labels.
- T2: The local channel with `language: de` renders its page with `lang="en"` and an English stage
  label, and signals a desktop notification with the German text of the event.
- T3: The Telegram channel with `language: de` sends the German notice text.

## Stop conditions

None beyond the general ones.

## Owner checklist

None.

## Implementation notes

Built by hand in this repository on request (Boris, 2026-12-03), not by a run of egon; checked with `npm test`, the type check and `/code-review`.

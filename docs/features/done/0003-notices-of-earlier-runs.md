---
id: "0003"
title: Notices of earlier runs on the local page
origin: owner
depends_on: []
touches:
  - core/channels.ts
  - core/runstate.ts
  - core/local-channel.ts
  - core/dashboard.ts
  - core/i18n.ts
  - test/local-channel.test.ts
  - test/runstate.test.ts
new_dependencies: []
design:
  - "NoticeItem as today (docs/design/README.md, NoticeItem)"
---

## Goal

After a run starts, the local page also shows the last notices of earlier runs, with time, line,
next step and link, as far as they are stored.

## Context

`notifyAll` in `core/channels.ts` writes every notice as `notice:<event>` with `fr` and `detail`
(the line) to `events.jsonl`; `next` and `link` are missing there. The `LocalChannel` keeps only
the notices of its own run in memory (at most 50). After a restart, the page no longer shows why
the last run ended (`docs/whats-next.md`, table "Open on the dashboard", row "Notices of earlier
runs").

## Scope

- `EventEntry` gets optional `next` and `link`; `notifyAll` writes both along when the notice has
  them.
- `LocalChannel.start()` reads the last 50 entries `notice:<event>` from `events.jsonl` and puts
  them, oldest first, below the notices of this run; time from `at`.
- Entries without `next` show no next step; entries with an unknown event show like `info`.
- A line in `events.jsonl` that is not JSON is skipped; the page starts anyway.

## Out of scope

- A separator line or an "earlier run" mark in the markup.
- Events other than `notice:*` (such as `blocked`, `channel-failed`).
- Rotating or truncating `events.jsonl`.

## Acceptance requirements

1. After `notifyAll` with `next` and `link`, the new line in `events.jsonl` contains both fields.
2. A newly started `LocalChannel` shows the notices from `events.jsonl` with their time, their
   line and, where present, `next` and `link`.
3. There are at most 50 notices on the page, the newest on top; new notices of the run are added
   on top.
4. A broken line in `events.jsonl` does not prevent the start and does not appear.
5. `/count` does not count loaded notices as new events: `app.js` does not reload the page after
   the start just because old notices were loaded.
6. All values are escaped as today.
7. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
8. The PR description maps every requirement to its evidence.

## Test requirements

- T1: `notifyAll` with `{ event: 'merged', fr: '0001', line: 'x', next: 'y', link: 'https://github.com/o/r/pull/3' }`
  → the last line of `events.jsonl` has `next: 'y'` and `link`.
- T2: `events.jsonl` with two `notice:stopped` lines (one with `next`, one without) and a
  `blocked` line → the page shows two notices, the newer on top, only the first with a next step;
  `blocked` does not appear.
- T3: 60 notice lines → the page shows 50, the newest on top.
- T4: A line `{kaputt` between valid ones → start without an error, the valid ones appear.
- T5: After the start with loaded notices, `/count` returns `events: 0`.
- T6: `line` with `<b>` → only escaped in the HTML.

## Stop conditions

None.

## Owner checklist

None.

## Implementation notes

Built by hand in this repository on request (Boris, 2026-12-03), not by a run of egon; checked with `npm test`, the type check and `/code-review`.

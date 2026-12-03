---
id: "0008"
title: The local page shows the last steps of the running session
origin: owner
depends_on: ["0004"]
touches:
  - core/dashboard.ts
  - core/session-log.ts
  - core/local-channel.ts
  - core/i18n.ts
  - test/dashboard.test.ts
  - test/session-log.test.ts
new_dependencies: []
design:
  - "A pre block as the last action today (docs/design/README.md), wrapping by FR 0004"
---

## Goal

A person sees on the local page what the running session did last and how it reasoned about it:
its last texts and tool calls, as `egon watch` prints them.

## Context

`egon watch` prints each assistant text and each tool call of a session as one line
(`describeEvent` in `core/session-log.ts`); the page shows only the last action of the running
session (`lastAction`, the block in `sessionLines` in `core/dashboard.ts`). Boris (2026-12-03,
egon.works) wanted to see the agent's thoughts and decisions on the page, if it stays within
bounds. `claude -p` writes no thinking text into its stream: in the logs of FR 0002 on egon.works
(2026-12-02) a review session had 14 thinking blocks, all empty. The texts between the tool calls
are what there is.

## Scope

- On the card of the running session, the block of the last action becomes the last 8 lines
  `describeEvent` gives for the session's log, oldest first, the newest last; read from the end of
  the log, at most 64 KiB, as `lastAction` reads.
- A session without such lines shows no block.
- The arrow and the cross `egon watch` prints do not reach the page: the design system's fonts
  have no such characters (`docs/design/README.md`, Don'ts).

## Out of scope

- Thinking text, tool results and the output of commands.
- A page or a view of its own for a whole log; `egon watch` is that.

## Acceptance requirements

1. For a session log with assistant texts and tool calls, the card shows the last 8 lines
   `describeEvent` gives, oldest first.
2. Thinking blocks and tool results without an error add no line; a tool result with an error adds
   one.
3. Of a log larger than 64 KiB only the end is read, and the lines are those of its end.
4. A card without a running session, or with a session whose log has no such line, has no block.
5. Every line is escaped as today.
6. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
7. The PR description maps every requirement to its evidence.

## Test requirements

- T1: A log with 12 assistant texts and tool calls → the card shows the last 8, oldest first.
- T2: A log with a thinking block, a tool result and a tool result with an error → no line for the
  first two, one for the error, without the cross.
- T3: A log of 200 KiB → the lines come from its end.
- T4: A text with `<b>` → only escaped in the HTML.

## Stop conditions

None beyond the general ones.

## Owner checklist

None.

## Implementation notes

Built by hand in this repository on request (Boris, 2026-12-03), not by a run of egon; checked with `npm test`, the type check and `/code-review`.

---
id: "0004"
title: Long lines wrap on the local page
origin: owner
depends_on: []
touches:
  - assets/dashboard/egon.css
  - core/dashboard.ts
  - test/local-channel.test.ts
  - test/dashboard.test.ts
new_dependencies: []
design:
  - "Wrapping for .context>pre and .pre (white-space: pre-wrap; overflow-wrap: anywhere) as egon's own addition after bundle.css: confirmed by Boris on 2026-12-01 for the context of a question, on 2026-12-03 for every pre block of the page"
---

## Goal

Every block of preformatted text on the local page is readable without horizontal scrolling: the
context of a question, the last action of a session, the commands a halt names and the message of
a Failed FR, even when one of them is one single long line.

## Context

The design system's `bundle.css` sets `.context>pre,.pre{white-space:pre;overflow:auto}`. With
real data from the sandbox, the context of a session is often one single long line; the block then
scrolls horizontally (`docs/whats-next.md`, table "Open on the dashboard"). On egon.works
(2026-12-03) Boris found the same for the block with the session's last action, a command line:
it should wrap instead of scrolling sideways. `sessionLines` in `core/dashboard.ts` says in its
comment that this block scrolls sideways on purpose; that decision is the one that changes.
Today `egon.css` is the font block plus `bundle.css` unchanged, and the test
"egon.css is the font block plus docs/design/bundle.css, within the budgets of shipping.md" in
`test/local-channel.test.ts` checks exactly that.

## Scope

- At the end of `egon.css`, after `bundle.css`, one rule for `.context>pre,.pre`:
  `white-space: pre-wrap; overflow-wrap: anywhere`.
- The test that checks `egon.css` allows exactly this addition at the end and checks it verbatim.
- The comment on `sessionLines` in `core/dashboard.ts` says that the block wraps.

## Out of scope

- Changes to `docs/design/bundle.css` or to the source of the design system.
- Other changes to the markup of the page.

## Acceptance requirements

1. A context of one line of 400 characters without spaces causes, at a width of 375 px, no
   horizontal scrolling of the page and none in the block.
2. The same holds for a last action of 160 characters without spaces and for a command a halt
   names.
3. Line breaks in a context are kept.
4. `egon.css` is the font block plus `bundle.css` unchanged plus exactly the rule from the scope.
5. The budgets from `docs/design/shipping.md` hold.
6. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
7. The PR description maps every requirement to its evidence.

## Test requirements

- T1: `egon.css` ends with `bundle.css` followed by exactly the rule for `.context>pre,.pre`;
  before them the font block as today.
- T2: The rule contains `white-space:pre-wrap` and `overflow-wrap:anywhere` and no other
  selector than `.context>pre` and `.pre`.
- T3: The size of `egon.css` is within the budget.
- T4: The page with a question whose context is one line of 400 characters, a running session
  whose last action is one line of 160 characters, and a halt with a rerun command renders each of
  them in a `pre` that the rule of T2 matches.

## Stop conditions

None beyond the general ones.

## Owner checklist

- After the merge: carry the addition over into the design system so that the next copy brings it
  along, or decide that it stays egon's own.

## Implementation notes

Built by hand in this repository on request (Boris, 2026-12-03), not by a run of egon; checked with `npm test`, the type check and `/code-review`.

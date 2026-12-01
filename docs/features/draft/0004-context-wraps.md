---
id: "0004"
title: Context of a question wraps on the local page
origin: owner
depends_on: []
touches:
  - assets/dashboard/egon.css
  - test/local-channel.test.ts
new_dependencies: []
design:
  - "Wrapping for .context>pre (white-space: pre-wrap; overflow-wrap: anywhere) as egon's own addition after bundle.css, confirmed by Boris on 2026-12-01"
---

## Goal

The context of a question is readable on the local page without horizontal scrolling, even when
the session sends it as one single long line.

## Context

The design system's `bundle.css` sets `.context>pre,.pre{white-space:pre;overflow:auto}`. With
real data from the sandbox, the context of a session is often one single long line; the block then
scrolls horizontally (`docs/whats-next.md`, table "Open on the dashboard"). Today `egon.css` is the
font block plus `bundle.css` unchanged, and a test checks exactly that.

## Scope

- At the end of `egon.css`, after `bundle.css`, a rule for `.context>pre` only:
  `white-space: pre-wrap; overflow-wrap: anywhere`.
- The test that checks `egon.css` allows exactly this addition at the end and checks it verbatim.
- `.pre` outside the context (the error message of a Failed) stays as in the design system.

## Out of scope

- Changes to `docs/design/bundle.css` or to the source of the design system.
- Wrapping in other `pre` blocks.

## Acceptance requirements

1. A context of one line of 400 characters without spaces causes, at a width of 375 px, no
   horizontal scrolling of the page and none in the block.
2. Line breaks in the context are kept.
3. `egon.css` is the font block plus `bundle.css` unchanged plus exactly the rule from the scope.
4. The budgets from `docs/design/shipping.md` hold.
5. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
6. The PR description maps every requirement to its evidence, for 1 and 2 with evidence from a
   browser under the real CSP.

## Test requirements

- T1: `egon.css` ends with `bundle.css` followed by exactly the rule for `.context>pre`; before
  them the font block as today.
- T2: The rule contains `white-space:pre-wrap` and `overflow-wrap:anywhere` and no other selector.
- T3: The size of `egon.css` is within the budget.

## Stop conditions

None.

## Owner checklist

- Carry the addition over into the design system so that the next copy brings it along, or decide
  that it stays egon's own.

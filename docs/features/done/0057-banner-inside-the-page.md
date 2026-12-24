---
id: "0057"
title: the page's banner lines up with the rest of the page
origin: owner
depends_on: []
touches:
  - core/dashboard.ts
  - test/dashboard.test.ts
new_dependencies: []
build: { model: sonnet, effort: low }
ready_by: bmoers
---

## Goal

On the local page, the banner of a watching run and of a halted queue has the width, the margins and
the spacing of the content below it, instead of reaching from one edge of the window to the other
right under the header.

## Context

- The owner asked for it on 2026-12-24, looking at the page.
- `dashboardPage` in `core/dashboard.ts` writes the banner between `</header>` and
  `<main class="page">`. `.page` in `assets/dashboard/egon.css` has the page's maximum width, its
  padding and a grid with a gap, so the banner needs no style of its own inside it.
- Tried on 2026-12-24 in a copy: with the banner as the first child of `<main class="page">` and no
  change to the CSS, the watch banner lines up with the content at 1280 and at 500 px, and the
  tests of the page pass.

## Scope

- The place of both banners in the page's markup.

## Out of scope

- What the banners say, when they show, their colours and the button "Look again now".
- The CSS and the design system.

## Requirements

### R1: The banner is the first thing in the page's content

Spec: none

The banner of a watching run and that of a halted queue is the first element inside
`<main class="page">`, before `<div class="layout">`. Nothing stands between `</header>` and
`<main class="page">`. The banner's own markup stays as it is.

#### R1.1: Watching

- **WHEN** the page of a run that watches is made
- **THEN** the watch banner directly follows `<main class="page">`, and the page has one banner

#### R1.2: Halted

- **WHEN** the page of a halted queue is made
- **THEN** the halt banner directly follows `<main class="page">`, and the page has one banner

#### R1.3: Neither

- **WHEN** the run works and the queue is not halted
- **THEN** `<div class="layout">` directly follows `<main class="page">`

## Stop conditions

- None beyond the general ones.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 11
fix_rounds: 0
tokens: 1307733
cost_usd: 1.13
session_seconds: 340
stopped: 0
```

---
id: "0017"
title: /egon:design makes the design system and an FR's screens as HTML with rendered images
origin: owner
depends_on: ["0014"]
touches:
  - core/
  - skills/design/SKILL.md
  - skills/new/SKILL.md
  - skills/ready/SKILL.md
  - skills/setup/SKILL.md
  - templates/
  - test/
  - README.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A person makes a project's design system with Claude, and the screens of an FR before it goes to
`ready/`. Both lie in the repository as HTML and CSS with images rendered from them, the person
checks the images, and the screens go to `ready/` in the same pull request as the FR.

## Context

ADR-007 §2.1 to §2.3 (accepted 2026-12-10, changed 2026-12-11, and again the same day after an
independent review) is the measure, the second step of its order (§2.6): `paths.design` and
`design` in the profile, `egon render`, `/egon:design` and `egon design`, `egon ready` with the
screens, `egon validate` and `egon doctor`. ADR-003 has the profile and the front matter field
`design: true`. FR 0018 builds and reviews with the design.

- The folder: `<design>/system/` (`README.md`, `tokens.css`, `components.css`, `preview.html`,
  `preview/*.png`, `MANIFEST.json`) and `<design>/screens/<id>/` (`*.html`, `*.png`, `README.md`,
  `MANIFEST.json`).
- Every image is rendered from its HTML with the project's Playwright (`page.screenshot`, the
  context's `viewport` and `colorScheme`), loaded from the project; egon brings no dependency of
  its own (ADR-002). Viewports and themes from the profile; a theme is the
  `prefers-color-scheme` of a rendering. An image's name says screen, state, viewport and theme.
- Rendering runs with the network off and loads only files of `system/` and of the page's own
  folder; the manifest holds the sha256 of what the images were rendered from, so an edited
  screen with an old image is found.
- The README of `screens/<id>/` is a table the core reads, `| File | Scenario |`, one row per
  HTML file with the ID of its scenario. A file's name has lower-case letters, digits and `-`.
- `egon specs` (ADR-011 §2.6) is the pattern for `egon design`: a branch, one commit, the PR a
  person merges, and `egon doctor --fix` puts the committed version back after the merge.
- Today `core/fr.ts` refuses an FR with `design` in `ready/`.

egon keeps no specs of itself: the requirements carry no `Spec:` line (ADR-011 §2.2).

## Scope

- The profile: `paths.design` (default `docs/design`, or `off`), `design.viewports`,
  `design.themes`.
- `egon render`: the images of `system/` or of `screens/<id>/`, with the project's Playwright,
  without a network, and the manifest.
- The skill `/egon:design`: without an ID the system, with an ID the screens of an FR in
  `draft/`; `/egon:new` names it at the end for an FR with a UI.
- `egon design`: the pull request of the system.
- `egon ready <id>`: takes `screens/<id>/` and the changes to `system/` along.
- `egon validate` for an FR with `design: true`; `egon doctor` for Playwright and its browser.

## Out of scope

- Building and reviewing with the design, and the core taking such an FR: FR 0018.
- A Playwright of egon's own, or for a project without Node: the project brings the npm package.

## Requirements

### R1: The profile

`paths.design` is a path or `off`, default `docs/design`. `design.viewports` is a list of
`<width>x<height>`, default `["1280x800", "390x844"]`; `design.themes` a list of `light` and
`dark`, default `[light]`.

#### R1.1: The defaults

- **WHEN** the profile names neither `paths.design` nor `design`
- **THEN** the design lies in `docs/design`, with the two viewports and `light`

### R2: Rendering

`egon render system` renders `preview.html` into `system/preview/`, and `egon render <id>` every
HTML file of `screens/<id>/` into PNG files next to it, once per viewport and theme, with the
project's Playwright and Chromium: `<name>.<width>x<height>.<theme>.png`. It replaces images it
made before and removes those of an HTML file that is gone. It renders with the network off and
loads only files of `system/` and of the page's own folder, by their real path; an HTML file that
asks for anything else is refused by name, and no image of it is written. It writes
`MANIFEST.json` into the folder: the sha256 of every file a page loaded and of the system's CSS,
by its path below `paths.design`. A person runs it, or the
skill `/egon:design` in the person's own session; in a session the core started (`pick`,
`build`, `review`) it is refused.

#### R2.1: One image per viewport and theme

- **WHEN** `screens/0042/` has `list-empty.html`, and the profile has two viewports and the themes
  `light` and `dark`
- **THEN** `egon render 0042` writes four images, among them `list-empty.390x844.dark.png`

#### R2.2: No Playwright

- **WHEN** the project has no npm package `playwright` or `@playwright/test`, or no Chromium for it
- **THEN** `egon render` refuses and names what is missing and how to install it

#### R2.3: A screen that reaches outside

- **WHEN** an HTML file of `screens/0042/` loads `https://fonts.example.com/a.css` or
  `file:///etc/hosts`
- **THEN** `egon render 0042` refuses that file, names what it asked for, and writes no image of
  it

#### R2.4: The manifest

- **WHEN** `egon render 0042` ran
- **THEN** `screens/0042/MANIFEST.json` holds the sha256 of every HTML file there and of
  `system/tokens.css` and `system/components.css`

#### R2.5: A name with a dot

- **WHEN** `screens/0042/` has `list.empty.html`
- **THEN** `egon render 0042` refuses it and names the form of a file's name

### R3: The skill /egon:design

`/egon:design` follows ADR-007 §2.2. It recommends the person's strongest model at the start.
Without an ID, it makes `system/` from a design system the project has, the project's CSS and
components, or a new one in conversation, renders the preview, and the person checks the images.
With an ID of an FR in `draft/`, it makes every screen and state from the system's classes, adds a
missing part to the system with the person, writes the README of `screens/<id>/`, renders the
images and sets `design: true` in the FR. `/egon:new` names `/egon:design <id>` at the end when the
FR has a UI.

#### R3.1: The skill's steps

- **WHEN** the tests read `skills/design/SKILL.md`
- **THEN** it has `disable-model-invocation: true`, allows the core through
  `${CLAUDE_PLUGIN_ROOT}`, and names both ways, `egon render` and `egon design`

### R4: egon design

`egon design` opens the pull request of the changes to `system/`, as `egon specs` does: one branch,
one commit, pushed by the core, a PR a person merges, never egon. After the merge,
`egon doctor --fix` puts back the committed version in the checkout.

#### R4.1: The pull request

- **WHEN** `system/` has changes in the checkout and `egon design` runs
- **THEN** a PR with exactly those files is open, and the checkout is unchanged

### R5: egon ready takes the screens

`egon ready <id>` for an FR with `design: true` moves the FR to `ready/` and takes `screens/<id>/`
and the changes to `system/` into the same pull request.

#### R5.1: One pull request

- **WHEN** an FR in `draft/` has `design: true` and `screens/<id>/` with its images
- **THEN** the PR of `egon ready <id>` holds the FR, `screens/<id>/` and the changes to `system/`

### R6: validate and doctor

`egon validate` checks an FR with `design: true` as ADR-007 §2.3 says: the folder exists (for
`ready/`, on `origin/<base>`), every scenario the README's table names exists in the FR, every
HTML file belongs to one, every HTML file has its images for every viewport and theme, and the
manifest matches the files. `egon doctor` with `paths.design` on looks, attended only, for
Playwright and its browser in the project's `node_modules`, without loading the package; a
missing one is a warning. As the core user of an autonomous project it checks neither.

#### R6.1: An image is missing

- **WHEN** an HTML file of `screens/<id>/` lacks its image for one theme
- **THEN** `egon validate` reports the file, the viewport and the theme

#### R6.2: A scenario that doesn't exist

- **WHEN** the README's table of `screens/<id>/` has the row `| list-empty.html | R3.2 |` and the
  FR has no `R3.2`
- **THEN** `egon validate` reports it

#### R6.3: An image that went stale

- **WHEN** `list-empty.html` changed after `egon render` wrote the manifest
- **THEN** `egon validate` reports the file and names `egon render`

#### R6.4: doctor, autonomous

- **WHEN** `egon doctor` runs as the core user of an autonomous project with `paths.design` on
  and no `node_modules`
- **THEN** it reports no problem about Playwright

## Stop conditions

- A requirement here contradicts ADR-007: stop and name it; the ADR is changed first.

## Owner checklist

- Before the merge: `/egon:design` once in the sandbox, without and with an ID, and the images
  read in the pull request (done 2026-12-12: sandbox #93 and #94, the system; #95, FR 0014 with
  its screens; CLAUDE.md).

## Review record

- ADR-007 decided with Boris on 2026-12-10, changed on 2026-12-11; the order of §2.6 puts the stage
  `local` (FR 0014) first.
- The rendering command is `egon render` (ADR-007 §2.1 names it since the review).
- An independent review on 2026-12-11: rendering without a network and only from
  `paths.design`; a manifest, since `validate` checked only that an image exists; the README as
  a table, so R6.2 is decidable; doctor's look for Playwright as a warning that never loads
  project code and never keeps an autonomous daemon from loading.
- It depends on FR 0014 by the order of ADR-007 §2.6, not because it needs the stage `local`.

## Implementation notes

Built by hand on request (Boris, 2026-12-12), not by a run of egon; checked with `npm test`, the
type check, `claude plugin validate .` and `/code-review` (high). The live check of rendering ran
first (CLAUDE.md, 2026-12-12).

- **The profile** (`core/profile.ts`): `paths.design` (default `docs/design`, apart from the
  features and the specs, never in the agent configuration) and `design.viewports`,
  `design.themes`.
- **The design** (`core/design.ts`): the names (`<name>.<width>x<height>.<theme>.png`), the
  README's table, the manifest, and the checks of a screens folder and of the system.
  `core/store.ts` reads only the system and the screens of the FRs it checks, at `origin/<base>`
  or as they will lie with this checkout's (listed by git: no `.DS_Store`, no dotfile, no link
  on the way).
- **`egon render`** (`core/render.ts`): the project's Playwright through `createRequire` of its
  `package.json` (`playwright`, else `@playwright/test`); a made-up origin, `route` serving files
  of `system/` and the page's own folder by their real path and aborting every other request,
  `routeWebSocket`, `offline: true`, `serviceWorkers: 'block'`, a `file:` URL seen as a failed
  request; one image per viewport and theme of a page that asked for nothing else, the old ones
  of a refused or gone file removed; the manifest of every file a page loaded and the system's
  CSS, written only when nothing was refused.
- **`egon design`** (`core/steps/propose-design.ts`) and **`egon ready`** with the screens: the
  files that differ from the base, a free branch name, the files remembered as proposed, so that
  `egon doctor --fix` puts back the committed version once merged (`core/drafts.ts`, the kind
  `design`). `egon ready` refuses system changes from a checkout behind the base and checks the
  system it carries.
- **validate** checks an FR with `design: true` in `draft/` or `ready/`; the earlier list form of
  the field stays allowed in `done/`. The queue refuses an FR with design with its reason until
  FR 0018. **doctor** reads Playwright's version and its browser revision from `node_modules`
  and the cache, attended and only with `system/` or `screens/`.
- **The skill** `/egon:design`; `/egon:new`, `/egon:ready` and `/egon:setup` name it.
- **Images byte for byte:** `stageExact` handed git the bytes as UTF-8 text, and the preview's
  PNGs of the sandbox's first design pull request (#93) were broken on `main`; the git wrapper's
  stdin takes bytes now (#94 put them right).
- **`egon sync`** (Boris, 2026-12-12, after the owner checklist's first run needed
  `egon doctor --fix` before `git pull`, in that order): fetch, put back what egon's merged pull
  requests proposed from the checkout, fast-forward to `origin/<base>`, never more. `/egon:design`,
  `/egon:new`, `/egon:ready` and `/egon:specs` run it first.
- **`/code-review` (high)** found ten problems, each fixed with a test: system changes from a
  checkout behind the base, `.DS_Store` in a pull request, the branch of a merged design pull
  request, a system carried by `egon ready` unchecked, a manifest blind to a page's own CSS and
  images, earlier FRs in `done/` refused, a link to a folder outside, doctor on design notes, the
  headless shell, a broken `%` escape. After it a page loads from `system/` and its own folder
  only (ADR-007 §2.1, changed).

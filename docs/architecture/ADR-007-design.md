# ADR-007: Design in egon

**Status:** Accepted (Boris, 2026-12-10); not built yet, from phase 4. It replaces the proposal of
2026-11-30, which had Figma as the source of drafts and a session `design` instead of `build`.
Changed 2026-12-11 (Boris): the build's images come from `uat` (§2.4), with the test stages of
ADR-004 §2.2\
**Date:** 2026-11-30, changed 2026-12-10 and 2026-12-11\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon, every project with a UI\
**Origin:** the designer role and the folder `docs/design`, adapted from the ADRs of an earlier
project; the design system of egon.works, a copy of a Design System artifact in Claude with its
provenance (since 2026-12-02)

## 1. Context

- The FR is the only measure (ADR-004). A UI needs a measure that egon reads without a design
  tool: how a screen looks is in no sentence of an FR.
- A draft needs a person's decision. Autonomously, egon builds only what is confirmed (2026-11-30,
  unchanged).
- Since the proposal of 2026-11-30:
  - An FR's requirements have scenarios (ADR-011 §2.2). The states of a screen (empty, error,
    loading, a narrow screen) are scenarios, each a test the build session writes first. What a
    capability does is in its spec; how a screen looks is not, since a spec says no how
    (ADR-011 §2.1).
  - egon.works keeps its design system as a copy of a Design System artifact in Claude:
    `design-system/SOURCE.md` names the version, `MANIFEST.json` the sha256 of every file,
    `npm run ds:apply` writes the CSS into `public/`, and `ds:check` in `verify` fails on a copy
    that drifted. The drafts live in a design tool; the repository holds the confirmed copy, and a
    command holds it there. None of it needs Figma.
  - Specs have `/egon:specs`: a skill that writes, with a person, what a project lacks, and a
    pull request a person merges (ADR-011 §2.6). A project without a design system needs the
    same: it gets one with a person, not from the loop.
- Rendering a UI in build and review needs the app running: the stage `local` of `test_env`
  (ADR-004 §2.2), which is not built; the core refuses every `test_env` but `none`, and every FR
  with `design`.

## 2. Decision

### 2.1 The repository is the measure; the source is free

Drafts are made wherever the person likes: a Design or Design System artifact in Claude, Figma, a
style guide, a page in the browser. egon's sessions read none of them; they read the repository.

`paths.design` in the profile, default `docs/design`, `off` for a project without a UI:

```text
docs/design/
  system/                the design system
    README.md            where it comes from (tool, version, date) and the rules beyond the CSS
    tokens.css           colours, type, spacing, as custom properties
    components.css       the components, from the tokens only
    preview.html         every component in every state, from the two files above
    preview/*.png        rendered from preview.html
  screens/<id>/          the screens of the FR <id>
    *.html               one file per screen and state, static, from the system's classes only
    *.png                rendered from them, per viewport and theme
    README.md            which file shows which scenario of the FR
```

- **HTML and CSS, whatever the project's stack.** They are what can be reused: the build takes
  the tokens and the components into the project's stack, and a screen's markup is its pattern. A
  project whose components live in its code (`packages/ui`) keeps them there; the system's CSS is
  what they follow.
- **Every image is rendered from its HTML,** never drawn on its own: an image and its markup
  cannot drift apart, and the images can be made again at any time. A person checks the design by
  looking at the images; GitHub shows them in a pull request.
- **Rendering:** the core renders with the project's Playwright (`page.screenshot`, Playwright's
  documentation, class Page, read 2026-12-10), loaded from the project. egon brings no dependency
  of its own (ADR-002); `egon doctor` names a missing Playwright or browser.
- **Viewports and themes** come from the profile, the same for every screen:
  `design: { viewports: ["1280x800", "390x844"], themes: [light, dark] }`. A theme is the
  `prefers-color-scheme` a page is rendered with. Default: those two viewports and `light`. An
  image's name says screen, state, viewport and theme.

### 2.2 `/egon:design`: with a person

A skill in Claude Code, attended, like `/egon:new` and `/egon:specs`; never part of the loop. It
recommends the person's strongest model at the start, since every later build follows what it
makes.

- **`/egon:design` without an ID: the design system.** Its sources, in this order: a design
  system the project already has (an artifact in Claude, Figma, a style guide; copied with where
  it comes from), the CSS and the components in the code, or a new one in conversation (colours,
  type, spacing, components). It writes `system/` and renders the preview, and the person checks
  the images. `egon design` opens the pull request, which a person merges, never egon. Until the
  merge the files stay in the checkout; then egon puts back the committed version, as
  `egon specs` does (ADR-011 §2.6).
- **`/egon:design <id>`: the screens of an FR in `draft/`.** It builds every screen and state
  from the system's classes. Where the system lacks a part, it adds it there in the same go, with
  the person: this is the place where a missing part is made, never the build. It writes
  `screens/<id>/` with its README, renders the images, and sets `design: true` in the FR.
- **`/egon:new` offers it at the end** when the FR has a UI: it names `/egon:design <id>`, and the
  person starts it. A skill cannot start another.
- **The screens go with the FR.** `egon ready <id>` moves the FR to `ready/` and takes
  `screens/<id>/` and the changes to `system/` in the same pull request: the person reviews the
  requirements, the images and the new components together. Only a design system on its own gets
  a pull request of its own.

### 2.3 The FR

- `design: true` in the front matter (ADR-003): the FR has screens in `<design>/screens/<id>/`.
  No list of rules or files: the system holds for every FR, and the folder is fixed.
- The scenarios carry the states. The README of `screens/<id>/` maps every HTML file to a
  scenario of the FR.
- `egon validate` checks, for an FR with `design`: the folder exists (for `ready/`, on
  `origin/<base>`), every scenario the README names exists in the FR, every HTML file belongs to
  one, and every HTML file has its images for every viewport and theme.

### 2.4 Build: `build`, with the design in its brief

No session of its own: an FR with `design` is built by `build`, as every FR (changed 2026-12-10).

- The brief names the system and the FR's screens. The session builds the UI in the project's
  stack from the system's tokens and components, takes the markup of the screens as the pattern,
  and writes a test for every scenario first (ADR-004 §2.4), with the project's Playwright against
  the instance `uat` opens (`EGON_ENV_URL`, ADR-004 §2.2).
- A component, a token or a screen the system lacks is stop condition 10 (ADR-005). The way on is
  `/egon:design <id>` with a person.
- Its tests save a screenshot of every screen the README names, in the same viewports and themes,
  into `EGON_SHOTS` under the screen's name (ADR-004 §2.8): only the tests know how to reach a
  screen's state. The core keeps them in the run state for the review; nothing of it goes into
  the repository. The review runs before the push, so the images come from the stage `local`:
  an FR with `design` needs `local` in `test_env` (changed 2026-12-11).

### 2.5 Review

The review session also gets the images of `screens/<id>/` and the images the build's `uat`
saved, side by side, and looks at them.

| Check                | Against                                | On deviation      |
| -------------------- | -------------------------------------- | ----------------- |
| Screens              | the images in `screens/<id>/`          | finding `fix`     |
| The design system    | the tokens and components of `system/` | finding `fix`     |
| Part missing from it | —                                      | stop condition 10 |

- **No pixel diff as the measure:** fonts and anti-aliasing differ between machines. The model
  judges what a person would see: layout, hierarchy, spacing, colour, the states. A project may
  add a pixel comparison of its own to `verify` (Playwright's `toHaveScreenshot`).
- **What a command can check belongs in `verify`,** not in the review's judgment: accessibility
  with axe, a lint rule against colours and spacing outside the tokens.

### 2.6 The order of building

1. The stage `local` of `test_env` (ADR-004 §2.2): `up`, `uat`, `down`, `EGON_PORT`, and
   `EGON_SHOTS` for the images.
2. `paths.design` and `design` in the profile, `/egon:design` and `egon design`, `egon ready`
   with the screens, `egon validate` and `egon doctor`.
3. `build` and `review` with the design; the core takes FRs with `design`.

## 3. Alternatives

- **Figma as the only source, in egon too:** needs the OAuth login in autonomous operation, and
  turns the measure into something that changes without a commit. Rejected (2026-11-30).
- **A session `design` instead of `build`** (the proposal of 2026-11-30): a fourth session with
  the same rules as `build`. `build` with the design in its brief does the same with less.
- **The design step inside `/egon:new` only:** a design changes on its own, often with another
  model or another person than the requirements. The skill stays separate, and `/egon:new` offers
  it.
- **Images drawn on their own,** for example exported from a design tool: they drift from the
  markup, and the build has nothing to reuse. Rendered from HTML, the two stay one.
- **A pull request of its own for an FR's screens:** two reviews of one change. Only the design
  system on its own has one, as specs do.
- **Playwright in egon:** a second dependency of the plugin (ADR-002). A project with a UI has
  Playwright for its tests anyway.
- **A pixel diff as the measure:** brittle across machines, see 2.5.
- **The designer drafts new screens autonomously:** a draft needs a person's decision. Rejected
  (2026-11-30).

## 4. Consequences

- ADR-003 gets the front matter field `design: true` and the folder `docs/design/` as above.
- ADR-002: the designer is `/egon:design`, attended; there is no session `design`.
- ADR-004: the stage `local` comes before the design; `uat` saves the build's images (§2.8).
- ADR-005: stop condition 10 stays as it is.
- Projects with a UI need Playwright with a browser, and `local` in `test_env`.
- Open: whether the review looks at every viewport and theme, or a sample, for the cost.

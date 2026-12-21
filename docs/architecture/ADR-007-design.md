# ADR-007: Design in egon

**Status:** Accepted (Boris, 2026-12-10); built by FR 0017 (§2.1 to §2.3) and FR 0018 (§2.4,
§2.5). It replaces the proposal of
2026-11-30, which had Figma as the source of drafts and a session `design` instead of `build`.
Changed 2026-12-11 (Boris): the build's images come from `uat` (§2.4), with the test stages of
ADR-004 §2.2; after an independent review the same day: `egon render` without a network, a
manifest against images that went stale, the form of a screen's README (§2.1, §2.3), and where
the build's images lie (§2.4); §2.1 and §2.3 built by FR 0017, and after its code review a page
loads from `system/` and its own folder only, and the manifest names every file it loaded
(Boris, 2026-12-12); for FR 0018 the same day, the build's images under the FR's ID, a verdict
of the review for every pair that the core checks, and the browser of `uat` from `setup`
(§2.4, §2.5, §4; Boris); the level of a deviation is the review's to give, as for any other
finding (§2.5; Boris, 2026-12-21)\
**Date:** 2026-11-30, changed 2026-12-10, 2026-12-11, 2026-12-12 and 2026-12-21\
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
  (ADR-004 §2.2). When this was decided, that stage was not built, and the core refused every
  `test_env` but `none` and every FR with `design`; FR 0014 built the stage, and since FR 0018
  an FR with `design` is taken.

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
    MANIFEST.json        the sha256 of what the images were rendered from
  screens/<id>/          the screens of the FR <id>
    *.html               one file per screen and state, static, from the system's classes only
    *.png                rendered from them, per viewport and theme
    README.md            which file shows which scenario of the FR, as a table
    MANIFEST.json        the sha256 of what the images were rendered from
```

- **HTML and CSS, whatever the project's stack.** They are what can be reused: the build takes
  the tokens and the components into the project's stack, and a screen's markup is its pattern. A
  project whose components live in its code (`packages/ui`) keeps them there; the system's CSS is
  what they follow.
- **Every image is rendered from its HTML,** never drawn on its own, and the images can be made
  again at any time. A person checks the design by looking at the images; GitHub shows them in a
  pull request.
- **A manifest keeps an image and its markup together** (review, 2026-12-11): rendering alone
  does not, since a screen edited afterwards keeps its old image, and the review would compare
  against it. `egon render` writes `MANIFEST.json` into the folder: the sha256 of every HTML
  file and of the system's CSS its images were rendered from. `egon validate` fails on a file
  whose hash differs and names `egon render`. A changed `tokens.css` or `components.css` so
  asks for the screens in `draft/` and `ready/` to be rendered again.
- **Rendering:** `egon render`, a command for a person, renders with the project's Playwright
  (`page.screenshot`, the context's `viewport` and `colorScheme`; Playwright's documentation,
  class Page and Emulation, read 2026-12-10 and 2026-12-11), loaded from the project. egon
  brings no dependency of its own (ADR-002). It renders with the network off and loads only
  files of `system/` and of the page's own folder, judged by their real path (review): a screen
  is static, and an image goes into the repository, where it must show neither a file of the
  machine, nor what a server sent that day, nor a file of another FR's screens. A file that asks
  for anything else is refused by name. The manifest names every file a page loaded, and the
  system's CSS (Boris, 2026-12-12, after FR 0017's code review: with files below `paths.design`
  at large, a screen could follow another FR's CSS, which no manifest of its own would track).
- **`egon doctor` names a missing Playwright or browser as a warning, attended only.** It looks
  for the package in the project's `node_modules` and never loads it. The core user of an
  autonomous project renders nothing and has no `node_modules`; a check there would keep its
  daemon from loading (ADR-010 §2.2).
- **The README of `screens/<id>/` is a table the core reads,** `| File | Scenario |`, one row
  per HTML file with the ID of its scenario (`R1.2`). A file's name has lower-case letters,
  digits and `-` and no other dot than the one before `html`: an image is named
  `<name>.<width>x<height>.<theme>.png`.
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
  one, every HTML file has its images for every viewport and theme, and the manifest matches
  the files (§2.1).

### 2.4 Build: `build`, with the design in its brief

No session of its own: an FR with `design` is built by `build`, as every FR (changed 2026-12-10).

- The brief names the system and the FR's screens. The session builds the UI in the project's
  stack from the system's tokens and components, takes the markup of the screens as the pattern,
  and writes a test for every scenario first (ADR-004 §2.4), with the project's Playwright against
  the instance `uat` opens (`EGON_ENV_URL`, ADR-004 §2.2).
- A component, a token or a screen the system lacks is stop condition 10 (ADR-005). The way on is
  `/egon:design <id>` with a person.
- Its tests save a screenshot of every screen the README names, in the same viewports and themes,
  into `EGON_SHOTS` as `<id>/<name>.<width>x<height>.<theme>.png`, the name its image has in
  `screens/<id>/` (ADR-004 §2.8): only the tests know how to reach a screen's state. A screenshot
  is of the full page, as `egon render` takes it, so the two images of a pair line up. The ID
  keeps apart the screens of FRs that each have one of the same name, since `uat` runs every
  FR's tests (Boris, 2026-12-12). The images stay where the agent wrote them, in the git
  directory of the FR's working copy, one folder per round, and the review session reads them
  there; the core checks their names and copies nothing into its run state (ADR-004 §2.8,
  review). An image missing after a green `uat` is a finding for a fix round. Nothing of it goes
  into the repository. The review runs before the push, so the images come from the stage
  `local`: an FR with `design` needs `local` in `test_env` (changed 2026-12-11).
- The session's own `egon exec uat` saves its images into a folder of its own, which the core
  does not read; the session looks at them beside the design's before it ends.

### 2.5 Review

The review session also gets the images of `screens/<id>/` and the images the build's `uat`
saved, side by side, and looks at them.

| Check                | Against                                | On deviation                       |
| -------------------- | -------------------------------------- | ---------------------------------- |
| Screens              | the images in `screens/<id>/`          | a finding, levelled like any other |
| The design system    | the tokens and components of `system/` | a finding, levelled like any other |
| Part missing from it | —                                      | stop condition 10                  |

- **A deviation is a finding with the source `design`,** triaged against the FR and given its
  level as any other finding is (ADR-004 §2.6): `fix` where the build must change, `polish` or
  `note` where it need not (Boris, 2026-12-21; until then this table said `fix` for every
  deviation, and the review skill and the core levelled it already). A pair the review calls
  `deviates` has a finding or a triaged finding that names its image, and the core checks that.

- **No pixel diff as the measure:** fonts and anti-aliasing differ between machines. The model
  judges what a person would see: layout, hierarchy, spacing, colour, the states. A project may
  add a pixel comparison of its own to `verify` (Playwright's `toHaveScreenshot`).
- **What a command can check belongs in `verify`,** not in the review's judgment: accessibility
  with axe, a lint rule against colours and spacing outside the tokens.
- **A follow-up review** (ADR-004 §2.7) looks at every pair again: the round's images are new,
  and which screen a changed file shows the core cannot tell.
- **A verdict for every pair, checked by the core** (Boris, 2026-12-12): the review's status
  names each image of the brief with `matches` or `deviates`, as it gives evidence for each
  requirement. A status that leaves one out is broken (`Failed`): a full review also runs
  `/code-review` and `/security-review`, and a pair passed over would otherwise go unseen.
- Checked live on 2026-12-12 (CLAUDE.md): a review session with the core's flags read the pairs
  from the git directory of its clone, found a stacked form laid out in a row, a changed label, a
  colour outside the tokens, 20 px more space and a monospace value set in sans, and called
  identical pairs `matches`; Sonnet, 6 pairs in 23 s for 0.10 USD.

### 2.6 The order of building

1. The stage `local` of `test_env` (ADR-004 §2.2): `up`, `uat`, `down`, `EGON_PORT`, and
   `EGON_SHOTS` for the images.
2. `paths.design` and `design` in the profile, `egon render`, `/egon:design` and `egon design`,
   `egon ready` with the screens, `egon validate` and `egon doctor`.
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
- Projects with a UI need Playwright with a browser, and `local` in `test_env`. `uat` runs the
  project's Playwright on the Mac, as the agent, not in the instance's container; the project's
  `setup` installs its browser (`npx playwright install chromium`), which autonomously lands in
  the agent's home (Boris, 2026-12-12).
- Open: whether the review looks at every viewport and theme, or a sample, for the cost. The
  first measure: 6 pairs cost a Sonnet review about 0.10 USD (2026-12-12).

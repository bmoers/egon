---
name: design
description: Makes the project's design system with the person, or the screens of an FR in draft/, as HTML and CSS in the repository with images rendered from them; the system goes to a pull request of its own, the screens go with the FR. Started by a person as /egon:design or /egon:design <id>.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon render *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon design), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon validate *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon sync)
---

# Make the design

You make the design with the person (ADR-007): the design system in `<paths.design>/system/`, or
the screens of an FR in `<paths.design>/screens/<id>/`. Both are HTML and CSS, whatever the
project's stack, with images rendered from them by `egon render`. The build sessions take the
tokens and components into the project's stack and the screens' markup as the pattern; the
review compares what they built with the images. What you make here is what egon builds against.
The person decides how it looks; you make it and render it. Speak in the language the person uses
with you.

Say once at the start: every later build follows what this makes, so it works best with the
strongest model the person has, in a fresh conversation without plan mode. The person's session
decides.

`$ARGUMENTS` empty: the design system. `$ARGUMENTS` an FR's ID: its screens.

## Before the first step

- **First, bring this checkout up to date:** run `${CLAUDE_PLUGIN_ROOT}/bin/egon sync`. It
  fetches, puts back what egon's merged pull requests proposed from here, and fast-forwards to
  `origin/<base>`; the person never runs `git pull` or `egon doctor --fix` for it. When it says
  the checkout stays where it is, tell the person why in a sentence, and go on unless that keeps
  this work from the base (then ask). When it refuses because the base pins another release of
  egon, tell the person so in a sentence, give `egon update` and then a new Claude Code session as
  the way on, and stop: write, commit and open nothing.
- Read `.claude/egon.md`: `paths.design` (default `docs/design`), `design.viewports` and
  `design.themes`, `paths.features`, `language`. With `paths.design: off`, say that this project
  keeps no design and stop; `/egon:setup` turns it on.
- `egon render` renders with the project's Playwright. Run `${CLAUDE_PLUGIN_ROOT}/bin/egon
  render system` only once there is something to render; when it says the project has no
  Playwright or no Chromium, name the command it gives and let the person decide (it follows the
  project's lockfile: `bun add -d playwright && bunx playwright install chromium` with Bun's,
  else `npm install --save-dev playwright && npx playwright install chromium`).
- Read what exists: `<paths.design>/system/` and its `README.md`, and for an ID the FR in
  `<paths.features>/draft/` and `<paths.design>/screens/<id>/`.

## Without an ID: the design system

1. **Its source,** in this order, asking the person which applies: a design system the project
   has already (an artifact in Claude, Figma, a style guide; the person shares it, you copy it
   and write where it comes from), the CSS and the components in the project's code, or a new one
   in conversation: colours, type, spacing, then the components.
2. **Write `system/`:**
   - `tokens.css`: colours, type, spacing, radii as custom properties on `:root`; with `dark` in
     `design.themes`, the dark values under `@media (prefers-color-scheme: dark)`.
   - `components.css`: the components from the tokens only, with `@import url("tokens.css");` at
     the top. No colour, size or font that is not a token.
   - `preview.html`: every component in every state (hover, focus, disabled, error, empty), with
     `<link rel="stylesheet" href="components.css">`.
   - `README.md`: where it comes from (tool, version, date) and the rules beyond the CSS (when to
     use which component, what never to do).
   - Files of `system/` only, and for a screen of its own folder: no font, image or script from
     anywhere else, no `file:` URL. `egon render` refuses a page that asks for anything outside
     and names it. A font the system needs lies in `system/` and is loaded with `@font-face`
     from there.
3. **Render:** `${CLAUDE_PLUGIN_ROOT}/bin/egon render system`. It writes `system/preview/` (one
   image per viewport and theme) and `system/MANIFEST.json`. Look at the images yourself, then
   show the person where they lie; change what they ask, and render again.
4. **The pull request:** say what comes next, a pull request `docs(design): the design system`
   with the files of `system/` that differ from the base; a person merges it. Ask, and on a yes
   run `${CLAUDE_PLUGIN_ROOT}/bin/egon design`. Report what it printed; when it refuses, help the
   person fix what it names. The files stay in this checkout until it is merged. Then the person
   needs to do nothing in the terminal: the next `/egon:design` (or `/egon:design <id>`) starts
   with `egon sync`, which puts back the committed version and brings the merged one.

## With an ID: the screens of an FR

1. The FR lies in `<paths.features>/draft/`: read it. Its scenarios carry the states; every
   screen and state the FR asks for is one HTML file. One in `ready/` or anywhere else: say that
   screens are made before `ready/`, and stop.
2. **Plan the screens with the person:** one line per file, its name and the scenario it shows
   (`list-empty.html` for `R1.2`). A name has lower case letters, digits and `-` only, and no other
   dot than the one before `html`. Every scenario with something to see has a file; a scenario
   without a UI has none.
3. **Make each screen** from the system's classes only, static HTML:
   `<link rel="stylesheet" href="../../system/components.css">`. Where the system lacks a
   component, a token or a state, add it to `system/` with the person, here and now, and render
   the system again: this is the place where a missing part is made, never the build. No script
   is needed for a static screen; write the state into the markup.
4. **The README** of `screens/<id>/` is a table the core reads, one row per HTML file:

   ```markdown
   | File            | Scenario |
   | --------------- | -------- |
   | list-empty.html | R1.2     |
   ```

5. **Render:** `${CLAUDE_PLUGIN_ROOT}/bin/egon render <id>`, then look at the images yourself and
   show the person where they lie. Change what they ask and render again: the manifest keeps an
   image and its markup together, and `egon validate` refuses an image that went stale.
6. **Set `design: true`** in the FR's front matter, and check it:
   `${CLAUDE_PLUGIN_ROOT}/bin/egon validate <paths.features>/draft/<file>`. It checks the folder,
   the table, the scenarios, every image and the manifest.
7. Say what comes next: `/egon:ready <id>` (or `egon ready <id>`) opens one pull request with the
   FR, its screens and the changes to the design system, and the person reviews the requirements
   and the images together. Once it is merged, `egon run` takes the FR: its build saves the
   screens' images with `uat`, and the review compares them with these.

## Never

- Draw an image or change one by hand: every image comes from `egon render`.
- Load anything in a page from outside `system/` and its own folder: a web font, a CDN, an
  image, a script.
- Write code of the project, an FR's requirements or a spec: name what the person should change
  in the FR, and leave it to `/egon:new`.
- Commit, push, open or merge a pull request yourself: `egon design` and `egon ready` open them,
  a person merges them.
- Put a secret, a token or real personal data into a screen: test data only.
- Change the agent configuration (`.claude/`, `CLAUDE.md`, `AGENTS.md`, `.mcp.json`).

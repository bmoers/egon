# The design system and an FR's screens

## Purpose

How a screen looks is in no sentence of an FR. A project with a UI keeps that measure in its
repository: a design system and, for each FR with a UI, its screens, as HTML and CSS with images
rendered from them. A person makes both with Claude in `/egon:design`, checks the images, and a
person merges them; the builds and reviews that follow read nothing but the repository.

The design system gets a pull request of its own (`egon design`). An FR's screens go to `ready/`
in the same pull request as the FR (`egon ready`). `egon render` makes every image from its HTML,
`egon validate` keeps an image and its markup together, and `egon doctor` says whether the
project can render. Building and reviewing an FR against its screens is a capability of its own.

## Requirements

### Requirement: The profile says where the design lies and how it is rendered

`paths.design` is a folder of the repository or `off`, by default `docs/design`. It must not end
with `/`, must not lie in the agent configuration, and must be separate from the folders of the
FRs and of the specs. `design.viewports` is a list of `<width>x<height>`, each side a number of
two to five digits, by default `1280x800` and `390x844`. `design.themes` is a list of `light`
and `dark`, by default `light`; a theme is the `prefers-color-scheme` a page is rendered with.
An entry that is not one, or is named twice, is a problem of the profile that names the key.

#### Scenario: The defaults

- **WHEN** the profile names neither `paths.design` nor `design`
- **THEN** the design lies in `docs/design`, with the viewports `1280x800` and `390x844` and the
  theme `light`

#### Scenario: A viewport that is not one

- **WHEN** the profile says `design.viewports: ["wide"]`, or names `1280x800` twice
- **THEN** reading the profile fails and names `design.viewports`

#### Scenario: A theme that is not one

- **WHEN** the profile says `design.themes: [sepia]`
- **THEN** reading the profile fails and names `design.themes`

#### Scenario: Off

- **WHEN** the profile says `paths.design: off`
- **THEN** `egon render` and `egon design` refuse and say that this project keeps no design

### Requirement: The design is a fixed set of files in the repository

Below `paths.design` lie two folders. `system/` is the design system: `README.md`, `tokens.css`,
`components.css`, `preview.html`, the preview's images in `preview/`, and `MANIFEST.json`.
`screens/<id>/` holds the screens of the FR `<id>`: one HTML file per screen and state, its
images beside it, a `README.md` and `MANIFEST.json`. A screen's file name has lower-case
letters, digits and `-`, starts with a letter or a digit, and has no dot other than the one
before `html`. An image is named `<name>.<width>x<height>.<theme>.png`, so its name says screen,
state, viewport and theme.

#### Scenario: An image's name

- **WHEN** `screens/0042/` has `list-empty.html` and the profile has the viewport `390x844` and
  the theme `dark`
- **THEN** its image for them is `screens/0042/list-empty.390x844.dark.png`

#### Scenario: The preview's images

- **WHEN** the system is rendered with the viewport `1280x800` and the theme `light`
- **THEN** the image is `system/preview/preview.1280x800.light.png`

### Requirement: egon render makes one image per page, viewport and theme

`egon render system` renders `preview.html` into `system/preview/`, and `egon render <id>` every
HTML file of `screens/<id>/` into images beside it: one image of the full page per viewport and
theme of the profile. It replaces the images it made before and removes those of an HTML file
that is gone or refused. It renders the files of the checkout it is run in. It says for each
file what it rendered, and it refuses where the folder does not exist or has no HTML file.

#### Scenario: One image per viewport and theme

- **WHEN** `screens/0042/` has `list-empty.html`, and the profile has two viewports and the
  themes `light` and `dark`
- **THEN** `egon render 0042` writes four images, among them `list-empty.390x844.dark.png`

#### Scenario: A file that is gone

- **WHEN** `list-error.html` was removed and its images still lie in `screens/0042/`
- **THEN** `egon render 0042` removes them

#### Scenario: A name with a dot

- **WHEN** `screens/0042/` has `list.empty.html`
- **THEN** `egon render 0042` refuses, names the file and the form of a screen's name, and
  renders nothing

#### Scenario: No folder

- **WHEN** `screens/0042/` does not exist in the checkout
- **THEN** `egon render 0042` refuses and names `/egon:design 0042`

### Requirement: Rendering uses the project's own Playwright and browser

`egon render` renders with the project's npm package `playwright`, else `@playwright/test`, and
the Chromium that package brings; egon has none of its own. Where the package is missing or its
Chromium does not start, it refuses and names the command that installs it, by the project's
package manager.

#### Scenario: No Playwright

- **WHEN** the project has neither `playwright` nor `@playwright/test`
- **THEN** `egon render` refuses, says the project has no Playwright, and names the command
  that adds it and its Chromium

#### Scenario: No Chromium

- **WHEN** the project's Playwright cannot start its Chromium
- **THEN** `egon render` refuses and names the command that installs the browser

### Requirement: A page loads only files of the system and of its own folder

Rendering runs without a network. A page may load files of `system/` and of its own folder,
judged by the file's real path, and nothing else: no address on the network, no WebSocket, no
`file:` URL, no file of another FR's screens, no file reached through a link that leads outside.
An HTML file that asks for anything else is refused by name with what it asked for, no image of
it is written, and its earlier images are removed. `egon render` then ends as refused.

#### Scenario: A screen that reaches outside

- **WHEN** an HTML file of `screens/0042/` loads `https://fonts.example.com/a.css` or
  `file:///etc/hosts`
- **THEN** `egon render 0042` refuses that file, names what it asked for, and writes no image of
  it

#### Scenario: Another FR's screens

- **WHEN** a screen of `screens/0042/` loads a file of `screens/0041/`
- **THEN** the file is refused as not a file of the system or of its folder

#### Scenario: A link to a folder outside

- **WHEN** a screen loads a file through a link in its folder that leads outside the design
  folder
- **THEN** the file is refused

#### Scenario: The other files are rendered

- **WHEN** one of two HTML files of `screens/0042/` is refused
- **THEN** the images of the other are written, and `egon render` ends as refused

### Requirement: egon render writes only into the checkout's own folders

`egon render` refuses where the design folder, the target folder, or a folder on the way to them
is a link. A link in place of an image or of the manifest is replaced by the file, never
followed.

#### Scenario: A linked folder

- **WHEN** `screens/0042` is a link to a folder elsewhere
- **THEN** `egon render 0042` refuses and names the link

#### Scenario: A linked manifest

- **WHEN** `screens/0042/MANIFEST.json` is a link to another file
- **THEN** after `egon render 0042` it is a file of its own, and the link's target is unchanged

### Requirement: The manifest names what the images were rendered from

After a rendering in which nothing was refused, `egon render` writes `MANIFEST.json` into the
folder: the sha256 of every file a page loaded, and of the system's `tokens.css` and
`components.css` whether a page loaded them or not, each by its path below the design folder.
Where a file was refused, no manifest is written.

#### Scenario: The manifest of an FR's screens

- **WHEN** `egon render 0042` ran and nothing was refused
- **THEN** `screens/0042/MANIFEST.json` holds the sha256 of every HTML file there and of
  `system/tokens.css` and `system/components.css`

#### Scenario: A page's own CSS and images

- **WHEN** a screen loads `screens/0042/local.css` and an image of its folder
- **THEN** the manifest names both

#### Scenario: Something was refused

- **WHEN** one HTML file of the folder was refused
- **THEN** the manifest is as it was before

### Requirement: Only a person's session renders and proposes

`egon render` and `egon design` are for a person, or for `/egon:design` in the person's own
session. In a session the core started (`pick`, `build`, `review`) both are refused.

#### Scenario: A build session

- **WHEN** a build session runs `egon render 0042`
- **THEN** it is refused, and no image changes

### Requirement: /egon:design makes the design with a person

`/egon:design` is a skill a person starts; the model never starts it on its own, and it is never
part of a run. It brings the checkout up to date first (`egon sync`), stops where `paths.design`
is `off`, and says once that the work is best done with the person's strongest model. Without
an ID it makes the design system: from one the project has, from the project's CSS and
components, or a new one in conversation; it writes `system/`, renders the preview, shows the
person where the images lie, and on the person's yes runs `egon design`. With the ID of an FR in
`draft/` it makes one HTML file per screen and state from the system's classes, adds a part the
system lacks to the system with the person, writes the README's table, renders the images, sets
`design: true` in the FR, checks it with `egon validate`, and names `/egon:ready <id>` as the
next step. It never commits, pushes or opens a pull request itself, and it never draws an image
or changes one by hand. `/egon:new` names `/egon:design <id>` at its end for an FR with a UI.

#### Scenario: Without an ID

- **WHEN** a person starts `/egon:design` in a project without `system/`
- **THEN** the skill makes `system/` with the person and renders its preview with
  `egon render system`
- **AND** it asks before it runs `egon design`

#### Scenario: With an ID

- **WHEN** a person starts `/egon:design 0042` and FR 0042 lies in `draft/`
- **THEN** `screens/0042/` has its HTML files, the README's table, the images and the manifest,
  and the FR has `design: true`

#### Scenario: An FR that is not a draft

- **WHEN** a person starts `/egon:design 0042` and FR 0042 lies in `ready/`
- **THEN** the skill says that screens are made before `ready/`, and stops

#### Scenario: The design is off

- **WHEN** the profile says `paths.design: off`
- **THEN** the skill says that this project keeps no design, and stops

### Requirement: The README of an FR's screens maps each file to a scenario

The `README.md` of `screens/<id>/` holds a table with the head `| File | Scenario |` and one row
per HTML file with the ID of the scenario it shows, such as `R1.2`. A row whose scenario is not
of that form, and a file named twice, are problems.

#### Scenario: The table

- **WHEN** the README has the row `| list-empty.html | R1.2 |`
- **THEN** `list-empty.html` is the screen of scenario `R1.2`

#### Scenario: No table

- **WHEN** the README has no table with that head
- **THEN** `egon validate` reports that it has no table `| File | Scenario |`

### Requirement: egon design opens the pull request of the design system

`egon design` opens one pull request, titled `docs(design): the design system`, with the files
of `system/` in the checkout that differ from the base, and removes from the base the preview's
images the checkout no longer has; it removes no other file. It pushes one commit on a branch
`docs/design-system`, or the next free name while an earlier branch of that name is still on
origin. A person merges the pull request, never egon. The checkout stays as it is. It takes only
files git does not ignore, no dotfile, and nothing that is a link or lies below one.

#### Scenario: The pull request

- **WHEN** `system/` has changes in the checkout and `egon design` runs
- **THEN** a pull request with exactly those files is open, and the checkout is unchanged

#### Scenario: Nothing changed

- **WHEN** the system in the checkout is the one on the base
- **THEN** `egon design` says there is nothing to propose, and opens nothing

#### Scenario: One is open already

- **WHEN** the pull request of the design system is open
- **THEN** `egon design` names it and says to merge or close it first

#### Scenario: A merged branch still on origin

- **WHEN** `docs/design-system` was merged and is still on origin
- **THEN** `egon design` opens its pull request from `docs/design-system-2`

#### Scenario: An image, byte for byte

- **WHEN** the pull request holds a preview image
- **THEN** its bytes on the branch are those of the file in the checkout

### Requirement: egon design proposes only a system that would pass

Before it opens anything, `egon design` checks the system as it lies in the checkout: `README.md`,
`tokens.css`, `components.css` and `preview.html` exist, the preview has its image for every
viewport and theme, and the manifest matches the files. It refuses with every problem. It also
refuses where the base changed one of the files since the checkout's commit, since the pull
request would undo that change, and names `egon sync`.

#### Scenario: The preview was not rendered again

- **WHEN** `components.css` changed after `egon render system` wrote the manifest
- **THEN** `egon design` refuses and names the file and `egon render`

#### Scenario: A checkout behind the base

- **WHEN** the base changed `system/tokens.css` since the checkout's commit, and the checkout
  changed it too
- **THEN** `egon design` refuses and names `egon sync`

#### Scenario: A change only this checkout made

- **WHEN** the base changed other files of the system since, and the checkout changed
  `tokens.css` alone
- **THEN** `egon design` opens the pull request with `tokens.css`

### Requirement: The screens go to ready/ with the FR

`egon ready <id>` for an FR with `design: true` takes `screens/<id>/` and the changes to
`system/` into the same pull request as the FR, and its description says so. A screen file the
checkout removed is removed on the base too; a file of the system is only changed, never
removed. Before it opens the pull request it checks the FR with its screens as they will lie once
merged, and the system where the FR changes it; it refuses with the problems. It refuses where
the base changed one of these files since the checkout's commit, and names `egon sync`. An FR
with `design: true` in `draft/` cannot be started in a conversation (`egon implement start`):
its screens must be on the base first.

#### Scenario: One pull request

- **WHEN** an FR in `draft/` has `design: true` and `screens/<id>/` with its images
- **THEN** the pull request of `egon ready <id>` holds the FR, `screens/<id>/` and the changes to
  `system/`

#### Scenario: Screens that would not pass

- **WHEN** an HTML file of `screens/<id>/` lacks an image
- **THEN** `egon ready <id>` refuses and names the file, the viewport and the theme

#### Scenario: A checkout behind the base

- **WHEN** the base changed `system/components.css` since the checkout's commit and the checkout
  changed it too
- **THEN** `egon ready <id>` refuses and names `egon sync`

#### Scenario: A draft with design, started in a conversation

- **WHEN** a person runs `egon implement start 0042` and FR 0042 with `design: true` lies in
  `draft/`
- **THEN** it is refused, with `egon ready 0042` as the way on

### Requirement: After the merge the checkout gets the committed version back

The files `egon design` and `egon ready` proposed stay in the checkout until their pull request
is merged. Then `egon sync`, which every skill of egon runs first, and `egon doctor --fix` put
back the checkout's committed version of them, so that the merged version can come with the
base. Until then `egon doctor` warns that files of the design are still modified in the checkout
and that `git pull` would refuse. A file the person changed again since it was proposed is left
as it is and named.

#### Scenario: Merged

- **WHEN** the pull request of `egon design` is merged and a person starts `/egon:design` again
- **THEN** the checkout has the merged system, and the person ran neither `git pull` nor
  `egon doctor --fix`

#### Scenario: Changed again since

- **WHEN** a design file was changed in the checkout after its pull request was opened, and the
  pull request is merged
- **THEN** `egon doctor` names the file and says the changes are the person's to propose again
  or to drop

### Requirement: egon validate checks an FR's design

For an FR in `draft/` or `ready/`, `design` must be `true` or left out, `paths.design` must not
be `off`, and `test_env` must have the stage `local`. An FR in `done/` may carry an earlier form
of the field. For an FR with `design: true` in `ready/` on the base, and for an FR file a person
names by its path in the checkout, `egon validate` also checks the screens: the folder exists
and is not empty, the README has its table, every row's file exists and its scenario exists in
the FR, every HTML file has a row and a name of the right form, and every HTML file has its
image for every viewport and theme. For a file named by its path, the screens and the system
are read as the checkout has them, over the base's.

#### Scenario: An image is missing

- **WHEN** an HTML file of `screens/<id>/` lacks its image for one theme
- **THEN** `egon validate` reports the file, the viewport and the theme, and names `egon render`

#### Scenario: A scenario that does not exist

- **WHEN** the README's table of `screens/<id>/` has the row `| list-empty.html | R3.2 |` and the
  FR has no `R3.2`
- **THEN** `egon validate` reports it

#### Scenario: A file without a row

- **WHEN** `screens/<id>/` has `list-error.html` and the README's table does not name it
- **THEN** `egon validate` reports that it belongs to no scenario

#### Scenario: No folder

- **WHEN** an FR in `ready/` has `design: true` and the base has no `screens/<id>/`
- **THEN** `egon validate` reports the folder as missing and names `/egon:design <id>`

#### Scenario: The design is off

- **WHEN** an FR in `draft/` has `design: true` and the profile says `paths.design: off`
- **THEN** `egon validate` reports that `design: true` needs `paths.design`

#### Scenario: A value other than true

- **WHEN** an FR in `draft/` has `design: [tokens]`
- **THEN** `egon validate` reports that `design` must be `true` or left out

### Requirement: An image that went stale is found

`egon validate` checks the manifest of an FR's screens against the files: every file it names
must exist with the same sha256, every HTML file of the folder must be named, and the system's
`tokens.css` and `components.css` must be named where they exist. A manifest that is missing or
cannot be read is a problem. The problem names the files that changed and `egon render`. So a
changed `tokens.css` or `components.css` asks for the screens of the FRs in `draft/` and
`ready/` to be rendered again.

#### Scenario: A screen edited after rendering

- **WHEN** `list-empty.html` changed after `egon render` wrote the manifest
- **THEN** `egon validate` reports the file and names `egon render`

#### Scenario: The system changed

- **WHEN** `system/tokens.css` changed after the screens of FR 0042 were rendered
- **THEN** `egon validate` reports `system/tokens.css` for the screens of FR 0042

#### Scenario: No manifest

- **WHEN** `screens/<id>/` has no `MANIFEST.json`
- **THEN** `egon validate` reports it as missing and says that `egon render` writes it

### Requirement: egon doctor says whether the project can render

Attended, in a checkout that has `system/` or `screens/` below `paths.design`, `egon doctor`
looks for Playwright in the project's `node_modules` and for the Chromium revision that
Playwright asks for, without loading the package. With both it says so with the versions. A
missing package or browser is a warning with the command that installs it, never an error. In
autonomous operation, with `paths.design: off`, or in a checkout without those folders it checks
neither.

#### Scenario: Both are there

- **WHEN** the project has Playwright and its Chromium, and the checkout has `system/`
- **THEN** `egon doctor` has a line `design` that names Playwright's version and the browser's
  revision

#### Scenario: No Playwright

- **WHEN** the checkout has `system/` and `node_modules` has no Playwright
- **THEN** `egon doctor` warns and names the command that installs it

#### Scenario: Another browser revision

- **WHEN** the project's Playwright asks for a Chromium revision the machine does not have
- **THEN** `egon doctor` warns and names the command that installs the browser

#### Scenario: Autonomous

- **WHEN** `egon doctor` runs in autonomous operation with `paths.design` on and no
  `node_modules`
- **THEN** it reports nothing about Playwright

#### Scenario: A project without a design yet

- **WHEN** `paths.design` is `docs/design` by default and the checkout has neither `system/` nor
  `screens/` there
- **THEN** `egon doctor` reports nothing about Playwright

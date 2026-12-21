# Building and reviewing an FR with design

## Purpose

An FR with `design: true` has screens in the repository that a person confirmed. egon builds
such an FR from the design system and those screens, and its review sees, side by side, how each
screen should look and how the build made it. This is for the person who merged the screens:
what they checked as images is what the review holds the build to.

The build's tests take a screenshot of every screen in the running app; the core makes sure
every image is there, and the review gives every pair a verdict. No pixel comparison is the
measure: the review judges what a person would see. Nothing of the build's images goes into the
repository.

## Requirements

### Requirement: An FR with design is taken only with a design and the stage local

An FR with `design: true` can be taken once `paths.design` is not `off` and `test_env` has the
stage `local`, where the build's images are made before the review. Otherwise the FR is not
taken: `egon validate` reports the reason for an FR in `draft/` or `ready/`, `egon next` lists
it as refused with that reason, and a run names it once with why instead of only saying that
there is nothing to take.

#### Scenario: Without the stage local

- **WHEN** an FR in `ready/` has `design: true` and `test_env` is `[remote]`
- **THEN** `egon next` refuses it and names the stage `local`

#### Scenario: The design is off

- **WHEN** an FR in `ready/` has `design: true` and the profile says `paths.design: off`
- **THEN** `egon next` refuses it and names `paths.design`

#### Scenario: Taken

- **WHEN** an FR in `ready/` has `design: true`, its screens pass, `paths.design` is on and
  `test_env` has `local`
- **THEN** `egon next` lists it as eligible, and a run builds it

### Requirement: The screens are the ones the base names

The screens of an FR with design are the rows of the README of `screens/<id>/` on the base, in
its order, each with one image per viewport and theme of the profile. They are read from the
base, never from the FR's branch, which the build does not change. Where the base names no
screen for an FR with design that is in work, the FR is `Failed` with a message that names the
README, and nothing is built or reviewed without the comparison.

#### Scenario: The base lost the screens

- **WHEN** an FR with `design: true` is in work and the README of its screens is gone from the
  base
- **THEN** the FR is `Failed`, and the message names the README and `egon validate`

#### Scenario: A branch that changes the README

- **WHEN** a build session removed a row from the README of the screens on its branch
- **THEN** the images expected are still those of the base's README

### Requirement: The build's brief names the design

For an FR with design, the brief of `build` has a section `## Design`: the folder of the design
system and the folder of the FR's screens with its README, both by their absolute path in the
FR's working copy; the viewports and themes of the profile; for every screen its file, its
scenario and the names of its images; that each test of a screen saves its images below
`$EGON_SHOTS/<id>/` when `EGON_SHOTS` is set; and the folder where the session's own
`egon exec uat` saves them. The brief of an FR without design has no such section.

#### Scenario: The brief

- **WHEN** the core writes the brief of `build` for FR 0042 with `design: true`, one screen
  `list-empty.html` for `R1.2`, two viewports and `light`
- **THEN** it names the system's folder, the screens' folder, both viewports and `light`
- **AND** it lists `list-empty.html` with `R1.2`, `list-empty.1280x800.light.png` and
  `list-empty.390x844.light.png`

#### Scenario: Without a design

- **WHEN** the core writes the brief of `build` for an FR without `design`
- **THEN** it has no section `## Design`

### Requirement: The build session builds from the design system and the screens

With `## Design` in its brief, the build session reads the system and every screen of the FR,
builds the UI in the project's stack from the system's tokens and components, and takes each
screen's markup as the pattern. It changes no file below the design folder. A component, a
token or a screen the system lacks is stop condition 10; the way on is `/egon:design <id>` with
a person. The test of a scenario with a screen is a test of `uat` with the project's Playwright
against the running instance; it passes or fails by its scenario, never by an image. A project
without Playwright, and none among the FR's `new_dependencies`, is stop condition 4.

#### Scenario: A part the system lacks

- **WHEN** the FR's UI needs a component the design system does not have
- **THEN** the build session ends with stop condition 10 and makes up none

### Requirement: The tests of uat save a screenshot of every screen

Each test of a screen saves, when `EGON_SHOTS` is set, a screenshot of the full page for every
viewport and theme of the brief as `<id>/<name>.<width>x<height>.<theme>.png` below
`EGON_SHOTS`: the FR's ID, then the name the image has in `screens/<id>/`. Without `EGON_SHOTS`
it saves nothing. The ID keeps apart the screens of FRs that each have one of the same name.

#### Scenario: Where an image goes

- **WHEN** the test of `list-empty.html` of FR 0042 runs with `EGON_SHOTS` set, at `390x844` in
  `light`
- **THEN** it saves `0042/list-empty.390x844.light.png` below `EGON_SHOTS`

#### Scenario: Without EGON_SHOTS

- **WHEN** the same test runs without `EGON_SHOTS`
- **THEN** it saves no image

### Requirement: Each round's uat gets an empty folder of its own for the images

For an FR with design, the core's cycle of the stage `local` gives `uat`, and no other command,
`EGON_SHOTS`: a folder in the git directory of the FR's working copy, one per fix round, made
empty before the cycle. The folder is the agent's: the core makes and empties it as the agent,
and attended, where a folder on the way to it is a link, the FR's step fails and names the
link. Nothing of it is copied into the run state or into the
repository. `uat` of the stage `remote` gets no `EGON_SHOTS`. An FR without design gets none.

#### Scenario: Not in the run state

- **WHEN** the cycle runs for an FR with `design: true`
- **THEN** `EGON_SHOTS` lies below the git directory of the FR's working copy, and no image is
  in the run state

#### Scenario: A new round

- **WHEN** the cycle runs in fix round 1
- **THEN** `EGON_SHOTS` is another folder than in round 0, and it is empty when `uat` starts

### Requirement: A session's own uat saves its images apart

`egon exec uat` in a build session of an FR with design gives `uat` a folder of its own as
`EGON_SHOTS`, emptied before, and prints where the FR's images lie. The core never reads that
folder. The build session reads each of its images beside the design's image of the same name
before it ends, and fixes what a person would see differ: layout, hierarchy, spacing, colour,
text, the state. Fonts and anti-aliasing that differ between machines are no difference.

#### Scenario: The session's own run

- **WHEN** a build session of FR 0042 runs `egon exec uat`
- **THEN** the output names the folder with the images of FR 0042
- **AND** the images of the core's cycle are in another folder

### Requirement: An image missing after a green uat is a fix round

After a green `uat` of the core's cycle, every image of every screen must lie in the round's
folder below `<id>/` as a plain file. The core asks for the names only, as the agent: it opens
no image and follows no link, so a link in an image's place counts as missing. Where one is
missing, a fix round starts whose brief says that `uat` passed but images are missing in
`EGON_SHOTS`, and names each as `<id>/<image>`. Where all are there, the core records the round
and the screens the images were checked against.

#### Scenario: An image is missing

- **WHEN** `uat` is green and `EGON_SHOTS` lacks `0042/list-empty.390x844.light.png` for FR 0042
- **THEN** a fix round starts, and its brief names that image

#### Scenario: A link is no image

- **WHEN** `EGON_SHOTS` has `0042/list-empty.390x844.light.png` as a symbolic link to another
  file
- **THEN** the image counts as missing, and the core has read nothing through the link

#### Scenario: All there

- **WHEN** `uat` is green and every image of the FR's screens is in the round's folder
- **THEN** the run goes on to the review

### Requirement: The review's brief lists every pair

For an FR with design, the brief of `review` has a section `## Screens` that lists every image
of the screens `uat` was last checked against, each with its scenario and two absolute paths in
the FR's working copy: the design's image in `screens/<id>/` and the build's image of the same
name in the folder of the round `uat` last ran in. A follow-up review gets every pair again,
with the images of its round: the round's images are new, and which screen a changed file shows
the core cannot tell.

#### Scenario: The pairs in the brief

- **WHEN** the core writes the brief of `review` for an FR with `design: true` and a green `uat`
- **THEN** it lists every image of `screens/<id>/` with the build's image of the same name

#### Scenario: A follow-up review

- **WHEN** the core writes the brief of a follow-up review after fix round 1
- **THEN** it lists every pair, with the build's images of round 1

### Requirement: The review compares each pair as a person would see it

With `## Screens` in its brief, the review session reads both images of every pair and compares
them: layout, hierarchy, spacing, colour, text, the scenario's state. It makes no pixel
comparison; fonts and anti-aliasing that differ between machines are never a finding. A
deviation from the screen, and a colour, size or component outside the tokens and components of
the design system, is a finding with the source `design` and the image's name as its place. It
is triaged against the FR and given a level like any other finding; one that needs a fix leads
to a fix round. A part the design system lacks is stop condition 10.

| Check                | Against                                | On deviation      |
| -------------------- | -------------------------------------- | ----------------- |
| Screens              | the images in `screens/<id>/`          | a finding         |
| The design system    | the tokens and components of `system/` | a finding         |
| Part missing from it | —                                      | stop condition 10 |

#### Scenario: A form laid out differently

- **WHEN** the design's image shows a stacked form and the build's image shows it in a row
- **THEN** the review has a finding with the source `design` that names the image, and the
  pair's verdict is `deviates`

#### Scenario: Identical to the eye

- **WHEN** both images of a pair show the same but for anti-aliasing
- **THEN** the pair's verdict is `matches`, and there is no finding

### Requirement: The review's status gives every pair a verdict

The status of a review of an FR with design names every image of its brief once, with `matches`
or `deviates`, whether the review is clean or not. The core takes a status as broken, and the
session as `Failed`, when it leaves an image of the brief out, names one twice, names something
that is not an image's name or a verdict, or calls an image `deviates` while no finding names
that image as its place and no triaged finding names it. The verdicts go into the review's
comment on the pull request under `Screens`, one line per image.

#### Scenario: A pair without a verdict

- **WHEN** the review of an FR with `design: true` ends `done` and its status leaves out the
  verdict of one pair of its brief
- **THEN** the core takes the status as broken, and the session as `Failed`

#### Scenario: A deviation nothing names

- **WHEN** the status calls `list-empty.390x844.light.png` `deviates`, and no finding and no
  triaged finding names that image
- **THEN** the core takes the status as broken

#### Scenario: A deviation the FR allows

- **WHEN** the status calls an image `deviates` and a triaged finding names it with the place in
  the FR that allows it
- **THEN** the status is accepted, and the review can be clean

#### Scenario: In the pull request

- **WHEN** a review with verdicts is accepted
- **THEN** the review's comment on the pull request lists each image with its verdict

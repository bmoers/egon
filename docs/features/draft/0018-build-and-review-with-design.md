---
id: "0018"
title: build builds an FR with design from the design system, and the review compares the images
origin: owner
depends_on: ["0014", "0017"]
touches:
  - core/
  - skills/build/SKILL.md
  - skills/review/SKILL.md
  - test/
  - README.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

egon builds an FR with `design: true` from the design system and the FR's screens, and the
review sees, side by side, how the screens should look and how the build made them.

## Context

ADR-007 §2.4 and §2.5 (changed 2026-12-11, and again the same day after an independent review)
are the measure, the third step of its order (§2.6), with ADR-004 §2.8: the tests of `uat` save
a screenshot of every screen into `EGON_SHOTS`, under the screen's name, per viewport and theme;
the review runs before the push, so the images come from the stage `local`, and an FR with
`design` needs `local` in `test_env`. `EGON_SHOTS` lies where the agent writes, in the git
directory of the FR's working copy (ADR-010 §2.4), never in the core's run state, which the
agent of an autonomous project cannot write; the core looks at names only. Stop condition 10
exists (`core/stops.ts`). FR 0014 is the cycle, FR 0017 the folder, the rendering, the README's
table and the names of the images.

We build this by hand (Boris with Claude), not with a run of egon.

egon keeps no specs of itself: the requirements carry no `Spec:` line (ADR-011 §2.2).

## Scope

- The core takes an FR with `design: true` when `paths.design` is on and `test_env` has `local`.
- The brief of `build` names the system and the screens; the skill `build` builds from them.
- `EGON_SHOTS` in the cycle, the images kept per round, a missing image as a finding.
- The brief of `review` holds the pairs; the skill `review` judges them as ADR-007 §2.5 says.

## Out of scope

- Images in the pull request or its comments: nothing of the build's images goes into the
  repository (ADR-007 §2.4).
- A pixel comparison as the measure; a project may add one to `verify`.

## Requirements

### R1: The core takes an FR with design

An FR with `design: true` can be taken once `paths.design` is on and `test_env` has `local`.
Otherwise `egon next` names it as refused, with the reason.

#### R1.1: Without the stage local

- **WHEN** an FR in `ready/` has `design: true` and `test_env` is `[remote]`
- **THEN** `egon next` refuses it and names `local`

### R2: build builds from the design

The brief of `build` names `<design>/system/` and `<design>/screens/<id>/` with its README. The
skill `build` builds the UI in the project's stack from the system's tokens and components, takes
the screens' markup as the pattern, writes a test of `uat` for every scenario first, and in each
test saves the screenshot of its screen into `EGON_SHOTS` under the screen's name, per viewport and
theme. A part the system lacks is stop condition 10.

#### R2.1: The brief

- **WHEN** the core writes the brief of `build` for an FR with `design: true`
- **THEN** it names the system's folder, the screens' folder and the viewports and themes of the
  profile

### R3: The images of the build

The cycle gives `uat` an empty folder as `EGON_SHOTS`, one per round, in the git directory of the
FR's working copy, where the agent writes and the review session reads (ADR-004 §2.8). After a
green `uat`, every screen the README names must have its image for every viewport and theme
there; one missing is a finding for a fix round that names it. The core looks at the names only:
it takes plain files, follows no link, and never copies or opens an image as itself. A session's
own `egon exec uat` gets a folder of its own, which the core does not read.

#### R3.1: An image is missing

- **WHEN** `uat` is green and `EGON_SHOTS` lacks `list-empty.390x844.light.png`
- **THEN** a fix round starts, and its brief names that image

#### R3.2: A link is no image

- **WHEN** `EGON_SHOTS` has `list-empty.390x844.light.png` as a symbolic link to another file
- **THEN** the image counts as missing, and the core has read nothing through the link

#### R3.3: Not in the run state

- **WHEN** the cycle runs for an FR with `design: true`
- **THEN** `EGON_SHOTS` lies below the git directory of the FR's working copy, and nothing of it
  is copied into the run state

### R4: The review compares

The brief of `review` lists every pair: the design's image and the build's, with screen, viewport
and theme, the build's by its path in `EGON_SHOTS` of the last round. The skill `review` looks at
each pair and judges as ADR-007 §2.5 says: a deviation from the screen or the system is a finding
`fix`; a part missing from the system is stop condition 10; no pixel diff as the measure. A
follow-up review (ADR-004 §2.7) gets every pair again, with the images of its round.

#### R4.1: The pairs in the brief

- **WHEN** the core writes the brief of `review` for an FR with `design: true` and green `uat`
- **THEN** it lists every image of `screens/<id>/` with the build's image of the same name

#### R4.2: A follow-up review

- **WHEN** the core writes the brief of a follow-up review for an FR with `design: true`
- **THEN** it lists every pair, with the build's images of the round just built

## Stop conditions

- A requirement here contradicts ADR-007 or ADR-004: stop and name it; the ADR is changed first.

## Owner checklist

- Before the merge: one FR with a screen built in the sandbox, and the review's result read
  against the images.

## Review record

- ADR-007 decided with Boris on 2026-12-10; the images from `uat` and the stage `local` for design
  decided on 2026-12-11.
- Open in ADR-007 §4: whether the review looks at every viewport and theme or a sample, for the
  cost. This FR has it look at every pair; the first real FRs show the cost.
- An independent review on 2026-12-11: `EGON_SHOTS` was "in the run state", which the agent of an
  autonomous project cannot write; and a core that copied images from the agent's folder would
  follow a link to one of its own secrets into a place the agent reads. So the folder is the
  agent's, and the core reads names only. A follow-up review gets the pairs again.

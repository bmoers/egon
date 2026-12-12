---
id: "0018"
title: build builds an FR with design from the design system, and the review compares the images
origin: owner
depends_on: ["0014", "0017"]
touches:
  - core/
  - skills/build/SKILL.md
  - skills/design/SKILL.md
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
- The brief of `review` holds the pairs; the skill `review` judges them as ADR-007 §2.5 says,
  and its status names every pair, which the core checks.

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
there, as `<id>/<name>.<width>x<height>.<theme>.png`; one missing is a finding for a fix round
that names it. The core makes and empties the folder as the agent and looks at the names only,
as the agent: plain files, no link followed; it never copies or opens an image as itself. A
session's own `egon exec uat` gets a folder of its own, which the core does not read.

#### R3.1: An image is missing

- **WHEN** `uat` is green and `EGON_SHOTS` lacks `0042/list-empty.390x844.light.png` for FR 0042
- **THEN** a fix round starts, and its brief names that image

#### R3.2: A link is no image

- **WHEN** `EGON_SHOTS` has `0042/list-empty.390x844.light.png` as a symbolic link to another file
- **THEN** the image counts as missing, and the core has read nothing through the link

#### R3.3: Not in the run state

- **WHEN** the cycle runs for an FR with `design: true`
- **THEN** `EGON_SHOTS` lies below the git directory of the FR's working copy, and nothing of it
  is copied into the run state

### R4: The review compares

The brief of `review` lists every pair: the design's image and the build's, with screen, viewport
and theme, the build's by its path in `EGON_SHOTS` of the round `uat` last ran in. The skill
`review` looks at each pair and judges as ADR-007 §2.5 says: a deviation from the screen or the
system is a finding `fix`; a part missing from the system is stop condition 10; no pixel diff as
the measure. Its status gives every pair of the brief a verdict, `matches` or `deviates`; a
status that leaves one out is broken. A follow-up review (ADR-004 §2.7) gets every pair again,
with the images of its round.

#### R4.1: The pairs in the brief

- **WHEN** the core writes the brief of `review` for an FR with `design: true` and green `uat`
- **THEN** it lists every image of `screens/<id>/` with the build's image of the same name

#### R4.2: A follow-up review

- **WHEN** the core writes the brief of a follow-up review for an FR with `design: true`
- **THEN** it lists every pair, with the build's images of the round just built

#### R4.3: A pair without a verdict

- **WHEN** the review of an FR with `design: true` ends `done` and its status leaves out the
  verdict of one pair of its brief
- **THEN** the core takes the status as broken, and the session as `Failed`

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
- Before the build, 2026-12-12 (Boris): a review session read and judged pairs live (CLAUDE.md);
  the images under the FR's ID, since `uat` runs every FR's tests and two FRs may each have a
  screen of the same name; a verdict for every pair that the core checks (ADR-007 §2.5); the
  browser of `uat` from the project's `setup`, on the Mac as the agent (ADR-007 §4).

## Implementation notes

Built by hand on request (Boris, 2026-12-12), not by a run of egon; checked with `npm test`, the
type check, `claude plugin validate .`, `/code-review` (high) and `/security-review`. The live
check of a review session that reads and judges pairs of images ran first (CLAUDE.md,
2026-12-12), and ADR-004 §2.8 and ADR-007 §2.4, §2.5 and §4 were changed before the build.

- **The queue** (R1): the refusal until FR 0018 is gone. `checkFr` (`core/fr.ts`) asks for the
  stage local beside `paths.design`, in `draft/` and `ready/`, so `egon validate` names it early
  and `egon next` refuses an FR with design and `test_env: [remote]` with that reason.
- **The images** (R3, `core/shots.ts`): the screens come from the README of `screens/<id>/` on
  `origin/<base>`, which the build does not change, never from the FR's branch. Before the cycle
  the core empties `<clone>/.git/egon/shots/<round>` as the agent (`emptyAgentFolder`) and gives
  it to `uat` alone as `EGON_SHOTS` (`runCycle`'s third argument now goes to `uat` only; nobody
  passed one before). After a green `uat` it lists `<round>/<id>/` as the agent
  (`agentFileNames`: `find -type f` without `-L` through sudo, attended `readdirSync` with no
  link on the way), and an image missing, or a link in its place, is a fix round whose brief
  names it. `uatLocal` keeps the round and the screens it was checked against. A session's own
  `egon exec uat` gets `shots/exec`, which the core does not read.
- **The briefs** (R2.1, R4.1, R4.2, `core/brief.ts`): `## Design` in the build's with the system,
  the screens, viewports, themes and every image by name; `## Screens` in the review's, full and
  follow-up, with every pair from `uatLocal`. Every path absolute, in the clone (the Read tool
  takes no other; see the owner checklist below). Names only, from the base and the profile.
- **The review's status** (R4.3, ADR-007 §2.5): `screens`, a verdict per image (`IMAGE_FILE`,
  `matches` or `deviates`). The core takes a status as broken that leaves a pair of the brief
  out, names one twice, or calls one `deviates` without a finding or a triaged finding that
  names it. The verdicts go into the PR comment.
- **The skills:** `build` builds from the tokens and components with the screens' markup as the
  pattern, writes the screenshots in its `uat` tests (full page, per viewport and theme, only
  with `EGON_SHOTS`) and looks at its own images beside the design's; `review` compares every
  pair before its triage. `/egon:design` and `egon ready` no longer say "from FR 0018".
- **`/code-review` (high)** found seven points. Fixed, each with a test: a deviation in a clean
  review that nothing named; a base that lost the screens went on without the comparison (now
  the FR fails); the review read the screens again instead of those `uat` was checked against;
  attended, a link above the folder and a file on the way; the screens step after the triage.
  Not taken: a person's `egon exec uat` before the clone exists, since `exec` runs only in a
  clone; prepareShots refuses without one.
- **`/security-review`** found nothing to report. Left as it is (Boris, 2026-12-12): the review
  reads the design's images from its clone's working tree, so a build session could change one
  there unseen; that weakens the model's judgment, crosses no boundary, and the build skill
  forbids it.
- **The owner checklist** (sandbox, 2026-12-12, egon from this branch on the owner's Mac, Claude
  Code 2.1.346, Sonnet): FR 0014 with three screens went through without a fix round, merged by
  the app as sandbox #97; build 90 s and 0.32 USD, review 67 s and 0.42 USD. The build session
  wrote the screenshots into its `uat` tests from the build skill alone and looked at its own
  images beside the design's. The review read all twelve images and called every pair
  `matches`; the images of `main` made again with the same `uat` match the design's to the eye.
  The brief then named the build's images relative to the clone, and the review's first Read
  went to the person's checkout: the brief names every path absolute since. Found on the way,
  outside this FR: the forked `/code-review` ended with `StructuredOutput` instead of text, and a
  `fix` finding of it was lost (CLAUDE.md, 2026-12-12).

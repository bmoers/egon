---
id: "0047"
title: egon host install shows the checks that take long, and egon doctor, as they run
origin: owner
depends_on: ["0041"]
touches:
  - core/
  - test/
  - README.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: medium }
ready_by: bmoers
---

## Goal

A person who runs `egon host install --yes` sees at every moment what it is doing: also while it
sets up again what it keeps, and while `egon doctor` runs as the core user. No part of the run
that takes longer than a second passes without a word.

## Context

FR 0041 shows each thing `install` makes as a step. What it keeps is applied in its place in the
order without a line, and so is the core's doctor at the end. On the first run of v0.50.0 on an
autonomous Mac with the Docker VM (Boris, 2026-12-22) the first line said `1 to make, 38 kept`,
the one step ended after 2 s, and then nothing showed for a few minutes until the heading
`Daemon`. The run was right, but looked as if it hung. Which part took the minutes was not
measured: nothing says it today.

- `docs/mission-vision.md`, "Our vision": a step by hand has to be short and plain.
- `docs/specs/terminal/form/spec.md`: the form this FR adds to. `docs/specs/agent/docker-vm/spec.md`:
  a daemon that answers is set up again by every install and kept.
- `core/form.ts`: `runSteps` calls the `apply` of a kept item without a line; `runStep` shows a
  step with its indicator, its lines `running, …` and its duration.
- `core/host/vm.ts`, "the project's Docker daemon": kept with "it answers; set up again, which
  changes nothing that is right"; its `apply` waits for the VM, runs `setup` and then `check` in it.
- `core/host/install.ts`: `applyInstall` runs the steps and then `coreDoctor`.
- `docs/features/ready/0042-host-commands-and-cleanup-follow-the-terminal-form.md` renders the
  report of the core's doctor for the person's terminal. It and this FR do not need each other.

## Scope

- `egon host install --yes` shows a check of a kept thing that takes a second or more, with its
  duration.
- It shows `egon doctor` as the core user in the same way.
- The README and What's next say so where they describe the steps of `install`.

## Out of scope

- Making the run faster, for example leaving out the setup of a daemon that answers: decided once
  the durations show where the time goes.
- `egon host start`, which runs the same doctor: a later FR, once FR 0042 has given its result a
  form.
- The time before the first line, in which `install` works out its plan.
- What `install` checks, makes and keeps, the order, and the exit codes.

## Approach

- The code in `core/form.ts` that shows a running step shows a check too; there is no second
  indicator and no second clock.
- A check is no step: it has no counter and does not count in the first line. Numbering the 38
  kept things was ruled out: nearly all of them take no time, and the list would hide the steps.

## Requirements

### R1: A run shows each step when it ends

Spec: terminal/form, changed

A command that makes or removes things in steps prints a first line `<command> · <project> ·
<n> to make, <m> kept` (`<n> to remove` for a command that removes), an empty line, and then
each step when it ends: `[<i>/<n>] ✓ <title>`, followed by ` (<duration>)` when the step took a
second or more, and below it the step's details. `<i>` is padded with spaces to the width of
`<n>`. A step is a thing the command makes or removes; what it keeps is counted in the first
line and is no step: it shows only as a check that takes a second or more, or that fails. Each
step's lines are written when the step ends, not when the command ends. A duration reads `42 s`,
`1 min` or `1 min 12 s`.

#### R1.1: Steps show while the command runs

- **WHEN** `egon host install --yes` makes three things and the second is still running
- **THEN** its output so far holds the first line and the block of the first step with `✓`, and
  nothing of the third step

#### R1.2: A duration on the title's line

- **WHEN** a step takes 12 seconds
- **THEN** its line reads `[2/3] ✓ <title> (12 s)`

#### R1.3: Nothing to make

- **WHEN** `egon host install --yes` runs for a project where everything is in place
- **THEN** the first line says `0 to make, <m> kept` and no line with a counter `[<i>/<n>]`
  follows

#### R1.4: The counter keeps its width

- **WHEN** a run has twelve steps
- **THEN** the first step's line starts with `[ 1/12]` and the last with `[12/12]`

### R2: A check that takes a second or more shows

Spec: terminal/form, added

A check is what a run does for a thing it keeps, and `egon doctor` as the core user. A check
that ends well within a second shows nothing. One that takes a second or more shows when it
ends, in its place between the steps, as `  ✓ <title> (<duration>)`: indented by two spaces and
without a counter. The title is the kept thing's, with why it is kept as the detail below it,
where the item says why; for the doctor it is `egon doctor as <core user>`, without a detail.

A check that still runs after 30 seconds says so as a step does: its title without a mark, a line
`running, <duration>` every 30 seconds, then `✓ done, <duration>`, all indented by two spaces. On
a terminal its line appears one second after the check began and carries the indicator from then
on. After the last step or check that showed comes one empty line.

#### R2.1: A kept thing that takes 12 seconds

- **WHEN** `egon host install --yes` keeps the project's Docker daemon and setting it up again
  takes 12 seconds
- **THEN** the output holds the line `  ✓ the project's Docker daemon (12 s)`, below it why it is
  kept, and the first line still counts it as kept

#### R2.2: A quick check

- **WHEN** a kept thing is applied in less than a second
- **THEN** no line names it, with a terminal and without one

#### R2.3: The doctor takes 72 seconds

- **WHEN** the secrets are there and `egon doctor` as the core user takes 72 seconds
- **THEN** the output holds, in this order, `  egon doctor as <core user>`, `  running, 30 s`,
  `  running, 1 min`, `  ✓ done, 1 min 12 s`, an empty line and the heading `Daemon`

#### R2.4: On a terminal, while it runs

- **WHEN** a check has run for two seconds on a terminal
- **THEN** what was written last is its title and one character of the indicator, with no line
  break after it; half a second after the check began, nothing of it was written

#### R2.5: The same lines stay

- **WHEN** a run with a check of 12 seconds has ended on a terminal of 120 columns, read as a
  terminal reads it and with the colours taken out
- **THEN** the lines are those of the same run without a terminal

### R3: A check that fails shows, however short it was

Spec: terminal/form, added

A check that fails shows with `✗` in place of `✓`, also when it took less than a second. When it
is a kept thing, no later step or check shows, and what stopped the command and "Your turn"
follow as for a step that fails. When it is the doctor that found errors, the end of the run
follows as it does today: the line with `✗` below `Daemon`, the doctor's report and "Your turn".

#### R3.1: A kept thing fails

- **WHEN** setting up the kept Docker daemon again ends with an error
- **THEN** the output holds `  ✗ the project's Docker daemon`, no later step, then `install
  stopped: ` with the reason and "Your turn", and the exit code is the one that error has today

#### R3.2: The doctor finds errors

- **WHEN** `egon doctor` as the core user ends with an error in less than a second
- **THEN** the output holds `  ✗ egon doctor as <core user>` before the heading `Daemon`, and what
  follows from that heading on is what it is today

## Stop conditions

- A test needs a change other than to the output it expects: ask before changing it.
- `test/host-level.test.ts` fails: this FR changes nothing `install` writes as root, so ask.

## Owner checklist

After the merge: once a release with this FR is pinned on an autonomous Mac with the Docker VM, run
`egon host install --yes` there in a terminal. Note which check takes how long; that decides
whether an FR to make the run faster is worth it.

## Implementation notes

```metrics
duration_minutes: 19
fix_rounds: 0
tokens: 2658088
cost_usd: 2.98
session_seconds: 851
stopped: 0
```

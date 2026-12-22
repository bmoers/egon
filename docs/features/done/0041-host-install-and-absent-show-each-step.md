---
id: "0041"
title: egon host install and absent show each step as it runs, in one form for the terminal
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - README.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: high }
ready_by: bmoers
---

## Goal

A person who starts `egon host install --yes` or `egon host absent --yes` sees at every step
which one runs and how many follow, and reads a report that shows at a glance what was made,
what stayed and what is theirs to do. The plan both commands show without `--yes` has the same
form.

## Context

Every new level of what `install` sets up as root (ADR-010 §2.11; level 8 came with v0.49.0)
asks for `egon host install --yes` once on every autonomous Mac, per project. That is a moment
a person sits in front of egon, and today the terminal stays empty for minutes and then shows
lines of up to 170 characters, one per item, each with a name, a path and an explanation in
one sentence (Boris, 2026-12-21).

- `docs/mission-vision.md`, "Our vision": people's work moves to the front and to the back. A
  step by hand in between has to be short and plain.
- `docs/architecture/ADR-010-autonomous-operation.md` §2.2 (what `install` sets up) and §2.11
  (the level). This FR keeps to both and changes nothing `install` writes as root.
- `core/host/install.ts`: `InstallItem` (`what`, `state`, `why`, `apply`), `installPlan` and
  `applyInstall`, which collects its lines and returns them; `core/commands/host.ts` prints
  them at the end, and prints the plan and `absent` from the same items. `core/host/vm.ts`,
  `core/host/tools.ts` and `core/host/absent.ts` make further items.
- `core/text.ts`: `wrap` and `yourTurn` ("Your turn", 72 columns). `core/doctor.ts`:
  `formatChecks`, the form `egon doctor` has had since 2026-12-05 (headings, the marks `✓`, `!`
  and `✗`, text wrapped to the terminal's width of at most 100, colour only on a terminal
  without `NO_COLOR`). This FR takes that form further; it does not change `egon doctor`.
- `core/context.ts`: `Output` has `print`, `raw` (bytes without a newline) and `columns` (the
  terminal's, undefined without one).
- `docs/features/done/0005-english-to-the-person.md`: the terminal speaks English.
- `test/host.test.ts` checks today's lines (`made: …`, `would make: …`, `removed: …`) in about
  thirty places; `test/host-level.test.ts` holds the fingerprint of what install writes as root.

## Scope

- Every item `install`, `absent`, the VM and the job of the tools make has a title of at most
  48 characters, and apart from it a path where it is a file, and a description.
- `egon host install --yes` and `egon host absent --yes` print each step as it ends, with a
  counter, a mark and its duration; a step that runs long says so every 30 seconds.
- On a terminal, the last line of a running step carries an animated indicator.
- `egon host install` and `egon host absent` without `--yes` show the plan in the same form.
- The end of `install --yes` (missing secrets, the daemon's state, errors of the core's doctor)
  has headings and marks.
- The tests of `test/host.test.ts` that check today's lines check the new ones.

## Out of scope

- The lines `attention: …` at the top of every `egon host` command, and what the notice of a
  level says: an FR of their own (the notices of `egon host`).
- `egon host list`, `stop`, `start`, `do`, `secret`, `env`, `egon cleanup`, and the width and
  colour of the core's doctor report inside `install`: the FR that follows this one, in the
  form this one starts.
- What `install` and `absent` make or remove, in which order, and what `install` writes as
  root. The level stays as it is.
- The output of `brew`, `limactl` and `claude` is not passed on. A step that fails quotes their
  last lines in its error, as today.
- Another language than English.

## Approach

- One place renders the form, and `install`, `absent` and their plans use it; the FR that
  follows uses it for further commands. No command builds its lines by hand beside it.
- The indicator is drawn with a carriage return and "erase to the end of the line" (`ESC[K`)
  only, on the line the cursor is on. Nothing moves the cursor to another line: a line that
  wraps or a window that changes its size would leave rests of characters (Boris chose this
  over an indicator that stays on the step's first line).
- Without a terminal the output is lines only, each written whole. The terminal adds the
  indicator and colour and nothing else, so a test without a terminal checks every line.
- No new dependency.

## New specs

### terminal/form

What egon prints for a person at a terminal has one form, whichever command prints it: the same
marks, headings and blocks, steps that show as they run, text wrapped to the terminal's width,
and colour and movement only where a terminal shows them. A person who has read one of egon's
reports can read every other, and a report written to a file or read by a test holds the same
lines as the terminal showed.

The capability holds the form and which commands follow it. What a command says in that form
belongs to the command's own capability.

## Requirements

### R1: A block is a title and its details

Spec: terminal/form, new

Each thing a report names is a block: a title of at most 48 characters on the block's first
line, and below it its details, each starting on a line of its own: first the path, where the
thing is a file or a folder, then a description that says what it is or does. Details are
wrapped between words to the width and indented to the column where the title starts. The
width is the terminal's columns, at most 100, and 100 without a terminal. A path and a command
are never broken.

#### R1.1: Every title fits

- **WHEN** the plans of `egon host install` and `egon host absent` are made in the worlds the
  tests of `test/host.test.ts` use (a new project, one with the Docker VM, one with tools to
  install, one to remove)
- **THEN** no item's title is longer than 48 characters

#### R1.2: The path stands alone

- **WHEN** a step that writes a file is shown (the sudo rule, the agent's wrapper, a
  LaunchDaemon)
- **THEN** the first line below its title is the file's path and nothing else, and the
  description starts on the next line

#### R1.3: A long description wraps

- **WHEN** a step whose description is longer than the width is shown on a terminal of 72
  columns
- **THEN** no line of its description is longer than 72 characters, and every line of it starts
  in the column where the title starts

### R2: Marks, headings and colour

Spec: terminal/form, new

A mark says how a thing stands: `✓` done, or as it should be; `!` it waits for a person; `✗`
failed or refused. A part of a report that is no step starts with a heading on a line of its
own, and its lines are indented by two spaces. Marks are coloured (`✓` green, `!` yellow, `✗`
red) and headings bold when stdout is a terminal and `NO_COLOR` is not set; otherwise the
output has no colour sequence.

#### R2.1: No terminal, no escape

- **WHEN** `egon host install --yes` runs without a terminal
- **THEN** its output has no ESC byte and no carriage return

#### R2.2: Colour on a terminal

- **WHEN** it runs on a terminal and `NO_COLOR` is not set
- **THEN** the `✓` of a step that is done is green and a heading is bold

#### R2.3: NO_COLOR

- **WHEN** it runs on a terminal and `NO_COLOR` is set
- **THEN** its output has no colour sequence

### R3: A run shows each step when it ends

Spec: terminal/form, new

A command that makes or removes things in steps prints a first line `<command> · <project> ·
<n> to make, <m> kept` (`<n> to remove` for a command that removes), an empty line, and then
each step when it ends: `[<i>/<n>] ✓ <title>`, followed by ` (<duration>)` when the step took a
second or more, and below it the step's details. `<i>` is padded with spaces to the width of
`<n>`. A step is a thing the command makes or removes; what it keeps is counted in the first
line and not shown. Each step's lines are written when the step ends, not when the command
ends. A duration reads `42 s`, `1 min` or `1 min 12 s`.

#### R3.1: Steps show while the command runs

- **WHEN** `egon host install --yes` makes three things and the second is still running
- **THEN** its output so far holds the first line and the block of the first step with `✓`, and
  nothing of the third step

#### R3.2: A duration on the title's line

- **WHEN** a step takes 12 seconds
- **THEN** its line reads `[2/3] ✓ <title> (12 s)`

#### R3.3: Nothing to make

- **WHEN** `egon host install --yes` runs for a project where everything is in place
- **THEN** the first line says `0 to make, <m> kept` and no step line follows

#### R3.4: The counter keeps its width

- **WHEN** a run has twelve steps
- **THEN** the first step's line starts with `[ 1/12]` and the last with `[12/12]`

### R4: A step that runs long says so every 30 seconds

Spec: terminal/form, new

A step that still runs 30 seconds after it began shows its line `[<i>/<n>] <title>` without a
mark, and from then on a line `running, <duration>` every 30 seconds, indented as the details
are. When it ends, a line `✓ done, <duration>` follows with the same indent, and then the
step's details.

#### R4.1: A step of 72 seconds

- **WHEN** a step takes 72 seconds
- **THEN** its lines are, in this order: `[1/5] <title>`, `running, 30 s`, `running, 1 min`, `✓
  done, 1 min 12 s`, then its details

#### R4.2: A step of 29 seconds

- **WHEN** a step takes 29 seconds
- **THEN** no line `running` shows, and its line reads `[1/5] ✓ <title> (29 s)`

### R5: On a terminal, a running step carries an indicator

Spec: terminal/form, new

When stdout is a terminal, the last line of the step that runs (its title's line, or the
newest line `running, …`) ends with an animated indicator: one character that changes at least
twice a second. It is written with a carriage return and `ESC[K` only. The line that carries
it is never longer than the terminal's columns; a title that would be is cut and ends with
`…`. When the step ends, the indicator is gone. After the command, the terminal shows the same
lines as the output without a terminal has, colour aside.

#### R5.1: The indicator on the title's line

- **WHEN** `egon host install --yes` runs on a terminal of 80 columns and a step is running for
  less than 30 seconds
- **THEN** what was written since the step began ends with `[<i>/<n>] <title> ` and one
  character of the indicator, with no line break after it

#### R5.2: The indicator moves down

- **WHEN** that step runs for more than 30 seconds
- **THEN** the title's line stands without an indicator, and the newest line `running, …` ends
  with it

#### R5.3: The same lines stay

- **WHEN** a run on a terminal of 120 columns has ended and its output is read as a terminal
  reads it (a carriage return goes back to the start of the line, `ESC[K` erases to its end),
  with the colour sequences taken out
- **THEN** the lines are those of the same run without a terminal

#### R5.4: A narrow terminal

- **WHEN** the terminal has 30 columns and the running step's title has 48 characters
- **THEN** the line with the indicator is at most 30 characters long and its title ends with
  `…`

#### R5.5: No cursor movement

- **WHEN** a run on a terminal has ended
- **THEN** every escape sequence in its output is a colour sequence or `ESC[K`

### R6: A step that fails ends the list

Spec: terminal/form, new

A step that fails shows `✗` in place of `✓`: `[<i>/<n>] ✗ <title>` with its duration, or `✗
failed, <duration>` after lines `running, …`. No later step shows. The blocks of the steps
before it stay as they were printed. After an empty line the command says what stopped it and
gives "Your turn", with the words and the exit code it has today.

#### R6.1: The third of five steps fails

- **WHEN** `egon host install --yes` has five things to make and the command of the third ends
  with an error
- **THEN** the output holds the first two steps with `✓`, the third with `✗`, no line of the
  fourth or fifth, then `install stopped: ` with the reason and "Your turn" with `egon host
  install --yes`, and the exit code is the one that error has today

### R7: A plan shows the same steps before anything is made

Spec: terminal/form, new

`egon host install` and `egon host absent` without `--yes` print the same first line as the
run, and each step as `[<i>/<n>] <title>` with its details and without a mark. Below the steps:

- the heading `Kept`, with one line per thing that stays: its title, and in parentheses why,
  where the item says why;
- for `install`, the heading `Secrets`, with one line per secret: `✓ <path> (not shown)` or `!
  missing: <path>`;
- for `absent`, where there is any, the heading `Work that may exist nowhere else`, with one
  line `! <what>` each, before the steps;
- where an item is refused: no steps, the heading `Refused` with one block `✗ <title>` per
  refused item and why as its detail, then the line `Nothing was changed.`

"Your turn" follows with the words it has today.

#### R7.1: The plan of a new project

- **WHEN** `egon host install` runs for a project this Mac does not have
- **THEN** the first line counts what it would make and keep, every step line is `[<i>/<n>]
  <title>` without a mark, a heading `Kept` and a heading `Secrets` follow, and "Your turn"
  names `egon host install --yes`

#### R7.2: The plan and the run name the same steps

- **WHEN** `egon host install` and then `egon host install --yes` run in the same world
- **THEN** the titles and details of the run's steps are those of the plan's, in the same order

#### R7.3: A refused item

- **WHEN** `egon host install` finds an item it refuses
- **THEN** the output has the heading `Refused`, the item with `✗` and why below it, the line
  `Nothing was changed.`, no step line, and the exit code it has today

#### R7.4: The plan of absent

- **WHEN** `egon host absent <project>` runs for a project with work that exists nowhere else
- **THEN** the heading `Work that may exist nowhere else` comes first with a line `!` per
  branch, the steps follow without marks, and "Your turn" names `egon host absent <project>
  --yes`

### R8: The end of a run says how things stand

Spec: terminal/form, new

After the steps and an empty line, `egon host install --yes` shows what is left, each part
under a heading, with the facts and "Your turn" it has today:

- `Secrets`, when one is missing: a line `! missing: <path>` each;
- `Daemon`, otherwise: one line with a mark. `✓` when the daemon is loaded already or was
  loaded now; `!` when a person stopped it, with "Your turn" naming `egon host start
  <project>`; `✗` when the core's doctor found errors, and then the heading `egon doctor as
  <core user>` with the report as that doctor printed it.

`egon host absent --yes` ends with the line `✓ Project <project> is gone.`

#### R8.1: A daemon a person stopped

- **WHEN** `egon host install --yes` runs for a project whose daemon was stopped with `egon
  host stop`
- **THEN** below the heading `Daemon` stands `! works.egon.<project> is stopped (egon host
  stop)`, "Your turn" names `egon host start <project>`, and the daemon is not loaded

#### R8.2: Missing secrets

- **WHEN** it runs for a project without its secrets
- **THEN** below the heading `Secrets` stands a line `! missing: <path>` per secret, "Your turn"
  names the command for each as today, and there is no heading `Daemon`

#### R8.3: The core's doctor finds errors

- **WHEN** it runs and `egon doctor` as the core user ends with an error
- **THEN** below `Daemon` stands a line with `✗` that says whether the daemon keeps running or
  is not loaded, the heading `egon doctor as <core user>` follows with the doctor's output,
  and the exit code is the one it has today

#### R8.4: The daemon is loaded

- **WHEN** it runs, the secrets are there and the core's doctor passes
- **THEN** below `Daemon` stands a line with `✓` that names the daemon's label

#### R8.5: A project is gone

- **WHEN** `egon host absent <project> --yes` has removed everything
- **THEN** every step shows with `✓`, and the last line is `✓ Project <project> is gone.`

### R9: What install and absent do stays as it is

Spec: none

The FR changes what the two commands print, not what they do: the items, their order, what
each `apply` does, the exit codes, and every file `install` writes as root are as before, and
`templates/host-level` keeps its number. The review decides it from the diff: no `apply` and
no template changed, `test/host-level.test.ts` passes unchanged, and the tests of
`test/host.test.ts` changed only in the lines of output they expect.

One exception: the `apply` that gets a tool from Homebrew no longer passes brew's output on to
the terminal; what it runs and its error stay.

### R10: The plan lists everything of the VM

Spec: agent/docker-vm, changed

Before install changes anything, its plan names every part it would make or keep for Docker: the
owner with its IDs, the VM with its template, "no mounts" and its size, the folders, the
project's record with its instance, the service that keeps the VM running, the project's daemon
with its socket, and the nightly prune with its time. What it would make is a step of the plan,
what it keeps a line under `Kept`. Install records per project its instance; the VM's size and
sockets come from all records. A record that cannot be read makes install and absent refuse and
name the file, because a VM sized without it would lose that project.

#### R10.1: The first plan

- **WHEN** `egon host install` runs for the Mac's first project with `instance: { cpus: 1 }`
- **THEN** the plan has a step for the owner `_egon_vm`, whose details say hidden and without
  login, and a step for the VM, whose details say "no mounts, 1 CPU, 2GiB memory, 20GiB disk"

#### R10.2: A record that is none

- **WHEN** a project's record of the VM cannot be read as one
- **THEN** install and absent refuse, name the file, and run nothing of the VM

## Stop conditions

- `test/host-level.test.ts` fails: stop. This FR changes nothing install writes as root.
- A test of `test/host.test.ts` needs a change other than to the output it expects: ask before
  changing it.
- An item cannot say what it is in a title of 48 characters without losing what tells it from
  another item of the same plan: ask, with the two titles.

## Owner checklist

After the merge: once a release with this FR is pinned on an autonomous Mac, run `egon host
install` and `egon host install --yes` there in a terminal, once at the Mac and once over SSH,
and look at the indicator and the colours through `sudo`. No test covers a real terminal.

## Implementation notes

```metrics
build: conversation
duration_minutes: 32
fix_rounds: 1
tokens: 3956267
cost_usd: 5.48
session_seconds: 341
stopped: 0
```

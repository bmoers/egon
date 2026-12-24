---
id: "0042"
title: The other commands of egon host, egon cleanup and the core's doctor report follow the terminal form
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

A person who has read the report of `egon host install` reads `egon host list`, `stop`,
`start`, `do`, `secret`, `env` and `egon cleanup` the same way: the same marks, headings,
blocks and width. The report of the core's doctor that `install` and `start` show fits the
person's terminal.

## Context

The FR this one depends on starts the form (`docs/specs/terminal/form`, once it is merged) and
uses it for `egon host install` and `absent`. The commands around them still print as before:
one line with its facts joined by `; `, `stored …`, `stopped: …`, `would remove: …` (Boris,
2026-12-21: "everything should look the same in the end").

- `docs/mission-vision.md`, "Our vision": a step by hand has to be short and plain.
- `docs/architecture/ADR-010-autonomous-operation.md` §2.2, §2.6 (`egon host` and its
  commands). This FR keeps to it and changes no command's effect.
- `core/commands/host.ts`: `list` (one line per project, then `toolsListLine` of
  `core/host/tools.ts` and `vmListLine` of `core/host/vm.ts`), `stop`, `start`, `do`, `secret`,
  `env` (`storeLocalEnv`), and `hostUatSecret`. `coreDoctor` in `core/host/` runs `egon doctor`
  as the core user; its output is printed as it comes, 100 columns wide and without colour.
- `core/commands/cleanup.ts` and `core/cleanup.ts` (`cleanupLine`), from
  `docs/features/done/0011-egon-cleanup.md`: `would remove: …`, `keep: …`, `removed: …`.
- `core/commands/doctor.ts`: `egon doctor --json` gives the checks; `formatChecks` in
  `core/doctor.ts` renders them for a width and with or without colour.
- `docs/features/done/0005-english-to-the-person.md`: the terminal speaks English.

## Scope

- `egon host list` shows each project, the tools and the Docker VM as a block.
- `egon host stop`, `start`, `secret` and `env` give their result as a line with a mark and
  its details below.
- The two lines `egon host do` adds itself carry a mark.
- `egon cleanup` and `egon cleanup --yes` show what they remove as steps and what stays under
  `Kept`.
- The core's doctor report inside `egon host install` and `egon host start` has the width and
  colour of the person's terminal.

## Out of scope

- The lines `attention: …` at the top of every `egon host` command: an FR of their own.
- What the command run through `egon host do` prints (`status`, `watch`, `resume`, …), and
  every other command of egon: later FRs, one command or group at a time.
- `egon doctor` itself: its form stays.
- What any of these commands does, and its exit codes.

## Approach

- The commands use what the FR before this one built to render the form; none builds marks,
  headings or wrapped lines by hand.
- `install` and `start` take the core's checks as data (`egon doctor --json` as the core user)
  and render them with `formatChecks` for the person's terminal, in place of printing text
  that was rendered without one.

## Requirements

### R1: egon host list shows blocks

Spec: terminal/form, added

`egon host list` prints a first line `egon host list · <n> project(s)`, an empty line, and a
block per project: the title `<project> · <owner>/<repository>`, and below it one line per fact
that today's line joins with `; `: first the daemon's state with a mark (`✓ daemon loaded`, `!
daemon stopped (egon host start <project>)`, `! daemon not loaded`), then the users, and, as
root, the release installed and the last event, or without root `more with sudo`. After the
projects, the heading `Tools` and, where the Mac has the VM, the heading `Docker VM`, each with
its facts one per line. Without a project the output is the one line it is today.

#### R1.1: Two projects

- **WHEN** `egon host list` runs as root on a Mac with two projects, one loaded and one stopped
- **THEN** the first line says `2 project(s)`, each project's block starts with `<project> ·
  <owner>/<repository>`, the first has `✓ daemon loaded` and the second `! daemon stopped (egon
  host start <project>)`, and no line holds `; `

#### R1.2: Without root

- **WHEN** it runs without root
- **THEN** each block has the daemon's state and the users, and the line `more with sudo`

#### R1.3: Tools and the VM

- **WHEN** it runs on a Mac with the nightly job and the Docker VM
- **THEN** the headings `Tools` and `Docker VM` follow the projects, with the facts today's two
  lines hold, one per line

### R2: A command's result is a line with a mark

Spec: terminal/form, added

`egon host stop`, `start`, `secret` (also `secret uat`) and `env` give their result as one
line with a mark, at most as wide as the terminal, and what else they say today as details
below it, wrapped to the width; "Your turn" follows where it does today. `✓` where the command
did what was asked or it was so already; `!` where a person has to act first; `✗` where it
refused.

#### R2.1: stop

- **WHEN** `egon host stop <project>` stops a loaded daemon
- **THEN** the first line is `✓ stopped works.egon.<project>; the run ended`, the sentences
  about what stays follow as details, and "Your turn" names `egon host start <project>`

#### R2.2: Already so

- **WHEN** `egon host stop <project>` runs for a stopped daemon, or `egon host start <project>`
  for a loaded one
- **THEN** the output is one line with `✓` that says it is so already

#### R2.3: start refuses

- **WHEN** `egon host start <project>` runs and the core's doctor finds errors
- **THEN** the first line has `✗` and says the daemon stays stopped, and the doctor's report
  and "Your turn" follow

#### R2.4: A secret and an env file

- **WHEN** `egon host secret claude-token` stores a value, and `egon host env` stores a file
- **THEN** each prints `✓ stored <path>` with what today's line says after it (`not shown`, for
  whom, the number of names), and no value

### R3: egon host do marks its own lines

Spec: terminal/form, added

The two lines `egon host do` adds to a writing command go to stderr as today and carry a mark:
`! The daemon for <project> was paused while egon <command> runs.` and `✓ The daemon for
<project> is running again.` What the command itself prints is passed on unchanged.

#### R3.1: A writing command

- **WHEN** `egon host do resume 0001` runs while the daemon is loaded
- **THEN** stderr holds the line with `!` before the command's output and the line with `✓`
  after it, and stdout holds the command's output byte for byte

### R4: Without --yes nothing changes

Spec: maintenance/cleanup, changed

`egon cleanup` without `--yes` changes no file and no branch. It prints a first line
`egon cleanup · <n> to remove, <m> kept`, each item it would remove as a step without a mark
(`[<i>/<n>] <item>`, the reason as its detail), and below the heading `Kept` one line per item
that stays, with its reason in parentheses. A folder inside the checkout is named by its path
relative to the checkout, a branch as `branch <name>`. The last line is
`egon cleanup --yes removes <n> item(s).`, or `Nothing to clean up.` when it would remove none;
with nothing kept either, that line is the whole output. It takes no lock, so it also shows its
list while a run is going.

#### R4.1: A leftover folder, listed

- **WHEN** `.egon/worktrees/0005` holds only `.DS_Store` and git does not list it as a worktree,
  and a person runs `egon cleanup`
- **THEN** the first line says `1 to remove, 0 kept`, the step is `[1/1] .egon/worktrees/0005`
  with its reason below, the output ends with `egon cleanup --yes removes 1 item(s).`, and the
  folder still exists

#### R4.2: One to remove, one kept

- **WHEN** `egon cleanup` finds one worktree folder to remove and one branch to keep
- **THEN** the first line says `1 to remove, 1 kept`, the step is `[1/1] <the folder>` with its
  reason below, and under `Kept` stands the branch with its reason

#### R4.3: Nothing left

- **WHEN** no folder, clone or branch would be removed
- **THEN** the last line is `Nothing to clean up.`

### R5: With --yes it removes what the list names

Spec: maintenance/cleanup, changed

`egon cleanup --yes` works out the same list again and removes what it names: folders first,
then clones, then branches. It prints the same first line and each step when it ends, with `✓`,
or with `✗` and why where the item could not be removed after all (a file written meanwhile, a
change made meanwhile, git refusing); such an item is kept, and the rest is still removed. What
stays is listed under `Kept`. The last line is `Removed <n> item(s).` or `Nothing to clean up.`

#### R5.1: Removed

- **WHEN** the list names `.egon/worktrees/0005` as to remove and a person runs
  `egon cleanup --yes`
- **THEN** the step shows as `[1/1] ✓ .egon/worktrees/0005`, and the folder is gone

#### R5.2: One item cannot go

- **WHEN** one of two items to remove cannot be removed
- **THEN** the other is removed, and the first shows with `✗` and why, and is still there

### R6: The core's doctor report fits the person's terminal

Spec: terminal/form, added

Where `egon host install --yes` and `egon host start` show the report of `egon doctor` as the
core user, it is rendered for the person's terminal: wrapped to its width, with colour when it
is a terminal and `NO_COLOR` is not set, and with the same checks, in the same order, as the
core's doctor found.

#### R6.1: A terminal of 80 columns

- **WHEN** `egon host start <project>` runs on a terminal of 80 columns and the core's doctor
  finds an error whose text is longer than 80 characters
- **THEN** no line of the report is longer than 80 characters, and the error's mark is red

#### R6.2: Without a terminal

- **WHEN** the same runs without a terminal
- **THEN** the report has no escape sequence and is 100 columns wide at most

#### R6.3: The doctor gives no data

- **WHEN** the core's doctor ends without checks that can be read (it crashed, or an older
  release runs as the core)
- **THEN** what it printed is shown as it came, and the command refuses as today

### R7: What the commands do stays as it is

Spec: none

The FR changes what these commands print, not what they do: their effects, their exit codes,
what goes to stdout and what to stderr, and that no secret's value is ever printed. The review
decides it from the diff and from the tests, which change only in the output they expect.

### R8: host list shows the VM and its night

Spec: agent/docker-vm, changed

`egon host list` has, where the Mac has a VM, the heading `Docker VM` with its facts one per
line: whether its service is loaded, which projects it is sized for, its size, and the last
night's prune with its time, `ok` or the projects and steps that failed, and the share of the
disk that is free. Before the first night it says "no nightly prune yet". A Mac without the VM
has no such heading.

#### R8.1: After a quiet night

- **WHEN** the VM serves one project and the last night failed nowhere
- **THEN** `egon host list` names, below the heading `Docker VM`, the project, the VM's size,
  "last prune … UTC: ok" and the free share, each on a line of its own

## Stop conditions

- A test needs a change other than to the output it expects: ask before changing it.
- The FR this one depends on rendered the form in a way that does not fit one of these commands
  (a block without a path, a step without a project): ask before changing what that FR built.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 31
fix_rounds: 1
tokens: 7965789
cost_usd: 8.31
session_seconds: 1223
stopped: 0
```

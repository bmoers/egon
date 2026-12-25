# Form

## Purpose

What egon prints for a person at a terminal has one form, whichever command prints it: the same
marks, headings and blocks, steps that show as they run, text wrapped to the terminal's width,
and colour and movement only where a terminal shows them. A person who has read one of egon's
reports can read every other, and a report written to a file or read by a test holds the same
lines as the terminal showed.

The capability holds the form and which commands follow it. What a command says in that form
belongs to the command's own capability.

## Requirements

### Requirement: A block is a title and its details

Each thing a report names is a block: a title of at most 48 characters on the block's first
line, and below it its details, each starting on a line of its own: first the path, where the
thing is a file or a folder, then a description that says what it is or does. Details are
wrapped between words to the width and indented to the column where the title starts. The
width is the terminal's columns, at most 100, and 100 without a terminal. A path and a command
are never broken.

#### Scenario: Every title fits

- **WHEN** the plans of `egon host install` and `egon host absent` are made in the worlds the
  tests of `test/host.test.ts` use (a new project, one with the Docker VM, one with tools to
  install, one to remove)
- **THEN** no item's title is longer than 48 characters

#### Scenario: The path stands alone

- **WHEN** a step that writes a file is shown (the sudo rule, the agent's wrapper, a
  LaunchDaemon)
- **THEN** the first line below its title is the file's path and nothing else, and the
  description starts on the next line

#### Scenario: A long description wraps

- **WHEN** a step whose description is longer than the width is shown on a terminal of 72
  columns
- **THEN** no line of its description is longer than 72 characters, and every line of it starts
  in the column where the title starts

### Requirement: Marks, headings and colour

A mark says how a thing stands: `✓` done, or as it should be; `!` it waits for a person; `✗`
failed or refused. A part of a report that is no step starts with a heading on a line of its
own, and its lines are indented by two spaces. Marks are coloured (`✓` green, `!` yellow, `✗`
red) and headings bold when stdout is a terminal and `NO_COLOR` is not set; otherwise the
output has no colour sequence.

#### Scenario: No terminal, no escape

- **WHEN** `egon host install --yes` runs without a terminal
- **THEN** its output has no ESC byte and no carriage return

#### Scenario: Colour on a terminal

- **WHEN** it runs on a terminal and `NO_COLOR` is not set
- **THEN** the `✓` of a step that is done is green and a heading is bold

#### Scenario: NO_COLOR

- **WHEN** it runs on a terminal and `NO_COLOR` is set
- **THEN** its output has no colour sequence

### Requirement: A run shows each step when it ends

A command that makes or removes things in steps prints a first line `<command> · <project> ·
<n> to make, <m> kept` (`<n> to remove` for a command that removes), an empty line, and then
each step when it ends: `[<i>/<n>] ✓ <title>`, followed by ` (<duration>)` when the step took a
second or more, and below it the step's details. `<i>` is padded with spaces to the width of
`<n>`. A step is a thing the command makes or removes; what it keeps is counted in the first
line and is no step: it shows only as a check that takes a second or more, or that fails. Each
step's lines are written when the step ends, not when the command ends. A duration reads `42 s`,
`1 min` or `1 min 12 s`.

#### Scenario: Steps show while the command runs

- **WHEN** `egon host install --yes` makes three things and the second is still running
- **THEN** its output so far holds the first line and the block of the first step with `✓`, and
  nothing of the third step

#### Scenario: A duration on the title's line

- **WHEN** a step takes 12 seconds
- **THEN** its line reads `[2/3] ✓ <title> (12 s)`

#### Scenario: Nothing to make

- **WHEN** `egon host install --yes` runs for a project where everything is in place
- **THEN** the first line says `0 to make, <m> kept` and no line with a counter `[<i>/<n>]`
  follows

#### Scenario: The counter keeps its width

- **WHEN** a run has twelve steps
- **THEN** the first step's line starts with `[ 1/12]` and the last with `[12/12]`

### Requirement: A step that runs long says so every 30 seconds

A step that still runs 30 seconds after it began shows its line `[<i>/<n>] <title>` without a
mark, and from then on a line `running, <duration>` every 30 seconds, indented as the details
are. When it ends, a line `✓ done, <duration>` follows with the same indent, and then the
step's details.

#### Scenario: A step of 72 seconds

- **WHEN** a step takes 72 seconds
- **THEN** its lines are, in this order: `[1/5] <title>`, `running, 30 s`, `running, 1 min`, `✓
  done, 1 min 12 s`, then its details

#### Scenario: A step of 29 seconds

- **WHEN** a step takes 29 seconds
- **THEN** no line `running` shows, and its line reads `[1/5] ✓ <title> (29 s)`

### Requirement: On a terminal, a running step carries an indicator

When stdout is a terminal, the last line of the step that runs (its title's line, or the
newest line `running, …`) ends with an animated indicator: one character that changes at least
twice a second. It is written with a carriage return and `ESC[K` only. The line that carries
it is never longer than the terminal's columns; a title that would be is cut and ends with
`…`. When the step ends, the indicator is gone. After the command, the terminal shows the same
lines as the output without a terminal has, colour aside.

#### Scenario: The indicator on the title's line

- **WHEN** `egon host install --yes` runs on a terminal of 80 columns and a step is running for
  less than 30 seconds
- **THEN** what was written since the step began ends with `[<i>/<n>] <title> ` and one
  character of the indicator, with no line break after it

#### Scenario: The indicator moves down

- **WHEN** that step runs for more than 30 seconds
- **THEN** the title's line stands without an indicator, and the newest line `running, …` ends
  with it

#### Scenario: The same lines stay

- **WHEN** a run on a terminal of 120 columns has ended and its output is read as a terminal
  reads it (a carriage return goes back to the start of the line, `ESC[K` erases to its end),
  with the colour sequences taken out
- **THEN** the lines are those of the same run without a terminal

#### Scenario: A narrow terminal

- **WHEN** the terminal has 30 columns and the running step's title has 48 characters
- **THEN** the line with the indicator is at most 30 characters long and its title ends with
  `…`

#### Scenario: No cursor movement

- **WHEN** a run on a terminal has ended
- **THEN** every escape sequence in its output is a colour sequence or `ESC[K`

### Requirement: A step that fails ends the list

A step that fails shows `✗` in place of `✓`: `[<i>/<n>] ✗ <title>` with its duration, or `✗
failed, <duration>` after lines `running, …`. No later step shows. The blocks of the steps
before it stay as they were printed. After an empty line the command says what stopped it and
gives "Your turn", with the words and the exit code it has today.

#### Scenario: The third of five steps fails

- **WHEN** `egon host install --yes` has five things to make and the command of the third ends
  with an error
- **THEN** the output holds the first two steps with `✓`, the third with `✗`, no line of the
  fourth or fifth, then `install stopped: ` with the reason and "Your turn" with `egon host
  install --yes`, and the exit code is the one that error has today

### Requirement: A plan shows the same steps before anything is made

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

#### Scenario: The plan of a new project

- **WHEN** `egon host install` runs for a project this Mac does not have
- **THEN** the first line counts what it would make and keep, every step line is `[<i>/<n>]
  <title>` without a mark, a heading `Kept` and a heading `Secrets` follow, and "Your turn"
  names `egon host install --yes`

#### Scenario: The plan and the run name the same steps

- **WHEN** `egon host install` and then `egon host install --yes` run in the same world
- **THEN** the titles and details of the run's steps are those of the plan's, in the same order

#### Scenario: A refused item

- **WHEN** `egon host install` finds an item it refuses
- **THEN** the output has the heading `Refused`, the item with `✗` and why below it, the line
  `Nothing was changed.`, no step line, and the exit code it has today

#### Scenario: The plan of absent

- **WHEN** `egon host absent <project>` runs for a project with work that exists nowhere else
- **THEN** the heading `Work that may exist nowhere else` comes first with a line `!` per
  branch, the steps follow without marks, and "Your turn" names `egon host absent <project>
  --yes`

### Requirement: The end of a run says how things stand

After the steps and an empty line, `egon host install --yes` shows what is left, each part
under a heading, with the facts and "Your turn" it has today:

- `Secrets`, when one is missing: a line `! missing: <path>` each;
- `Daemon`, otherwise: one line with a mark. `✓` when the daemon is loaded already or was
  loaded now; `!` when a person stopped it, with "Your turn" naming `egon host start
  <project>`; `✗` when the core's doctor found errors, and then the heading `egon doctor as
  <core user>` with the report as that doctor printed it.

`egon host absent --yes` ends with the line `✓ Project <project> is gone.`

#### Scenario: A daemon a person stopped

- **WHEN** `egon host install --yes` runs for a project whose daemon was stopped with `egon
  host stop`
- **THEN** below the heading `Daemon` stands `! works.egon.<project> is stopped (egon host
  stop)`, "Your turn" names `egon host start <project>`, and the daemon is not loaded

#### Scenario: Missing secrets

- **WHEN** it runs for a project without its secrets
- **THEN** below the heading `Secrets` stands a line `! missing: <path>` per secret, "Your turn"
  names the command for each as today, and there is no heading `Daemon`

#### Scenario: The core's doctor finds errors

- **WHEN** it runs and `egon doctor` as the core user ends with an error
- **THEN** below `Daemon` stands a line with `✗` that says whether the daemon keeps running or
  is not loaded, the heading `egon doctor as <core user>` follows with the doctor's output,
  and the exit code is the one it has today

#### Scenario: The daemon is loaded

- **WHEN** it runs, the secrets are there and the core's doctor passes
- **THEN** below `Daemon` stands a line with `✓` that names the daemon's label

#### Scenario: A project is gone

- **WHEN** `egon host absent <project> --yes` has removed everything
- **THEN** every step shows with `✓`, and the last line is `✓ Project <project> is gone.`

### Requirement: egon host list shows blocks

`egon host list` prints a first line `egon host list · <n> project(s)`, an empty line, and a
block per project: the title `<project> · <owner>/<repository>`, and below it one line per fact
that today's line joins with `; `: first the daemon's state with a mark (`✓ daemon loaded`, `!
daemon stopped (egon host start <project>)`, `! daemon not loaded`), then the users, and, as
root, the release installed and the last event, or without root `more with sudo`. After the
projects, the heading `Tools` and, where the Mac has the VM, the heading `Docker VM`, each with
its facts one per line. Without a project the output is the one line it is today.

#### Scenario: Two projects

- **WHEN** `egon host list` runs as root on a Mac with two projects, one loaded and one stopped
- **THEN** the first line says `2 project(s)`, each project's block starts with `<project> ·
  <owner>/<repository>`, the first has `✓ daemon loaded` and the second `! daemon stopped (egon
  host start <project>)`, and no line holds `; `

#### Scenario: Without root

- **WHEN** it runs without root
- **THEN** each block has the daemon's state and the users, and the line `more with sudo`

#### Scenario: Tools and the VM

- **WHEN** it runs on a Mac with the nightly job and the Docker VM
- **THEN** the headings `Tools` and `Docker VM` follow the projects, with the facts today's two
  lines hold, one per line

### Requirement: A command's result is a line with a mark

`egon host stop`, `start`, `secret` (also `secret uat`) and `env` give their result as one
line with a mark, at most as wide as the terminal, and what else they say today as details
below it, wrapped to the width; "Your turn" follows where it does today. `✓` where the command
did what was asked or it was so already; `!` where a person has to act first; `✗` where it
refused.

#### Scenario: stop

- **WHEN** `egon host stop <project>` stops a loaded daemon
- **THEN** the first line is `✓ stopped works.egon.<project>; the run ended`, the sentences
  about what stays follow as details, and "Your turn" names `egon host start <project>`

#### Scenario: Already so

- **WHEN** `egon host stop <project>` runs for a stopped daemon, or `egon host start <project>`
  for a loaded one
- **THEN** the output is one line with `✓` that says it is so already

#### Scenario: start refuses

- **WHEN** `egon host start <project>` runs and the core's doctor finds errors
- **THEN** the first line has `✗` and says the daemon stays stopped, and the doctor's report
  and "Your turn" follow

#### Scenario: A secret and an env file

- **WHEN** `egon host secret claude-token` stores a value, and `egon host env` stores a file
- **THEN** each prints `✓ stored <path>` with what today's line says after it (`not shown`, for
  whom, the number of names), and no value

### Requirement: egon host do marks its own lines

The two lines `egon host do` adds to a writing command go to stderr as today and carry a mark:
`! The daemon for <project> was paused while egon <command> runs.` and `✓ The daemon for
<project> is running again.` What the command itself prints is passed on unchanged.

#### Scenario: A writing command

- **WHEN** `egon host do resume 0001` runs while the daemon is loaded
- **THEN** stderr holds the line with `!` before the command's output and the line with `✓`
  after it, and stdout holds the command's output byte for byte

### Requirement: The core's doctor report fits the person's terminal

Where `egon host install --yes` and `egon host start` show the report of `egon doctor` as the
core user, it is rendered for the person's terminal: wrapped to its width, with colour when it
is a terminal and `NO_COLOR` is not set, and with the same checks, in the same order, as the
core's doctor found.

#### Scenario: A terminal of 80 columns

- **WHEN** `egon host start <project>` runs on a terminal of 80 columns and the core's doctor
  finds an error whose text is longer than 80 characters
- **THEN** no line of the report is longer than 80 characters, and the error's mark is red

#### Scenario: Without a terminal

- **WHEN** the same runs without a terminal
- **THEN** the report has no escape sequence and is 100 columns wide at most

#### Scenario: The doctor gives no data

- **WHEN** the core's doctor ends without checks that can be read (it crashed, or an older
  release runs as the core)
- **THEN** what it printed is shown as it came, and the command refuses as today

### Requirement: A check that takes a second or more shows

A check is what a run does for a thing it keeps, and `egon doctor` as the core user. A check
that ends well within a second shows nothing. One that takes a second or more shows when it
ends, in its place between the steps, as `  ✓ <title> (<duration>)`: indented by two spaces and
without a counter. The title is the kept thing's, with why it is kept as the detail below it,
where the item says why; for the doctor it is `egon doctor as <core user>`, without a detail.

A check that still runs after 30 seconds says so as a step does: its title without a mark, a line
`running, <duration>` every 30 seconds, then `✓ done, <duration>`, all indented by two spaces. On
a terminal its line appears one second after the check began and carries the indicator from then
on. After the last step or check that showed comes one empty line.

#### Scenario: A kept thing that takes 12 seconds

- **WHEN** `egon host install --yes` keeps the project's Docker daemon and setting it up again
  takes 12 seconds
- **THEN** the output holds the line `  ✓ the project's Docker daemon (12 s)`, below it why it is
  kept, and the first line still counts it as kept

#### Scenario: A quick check

- **WHEN** a kept thing is applied in less than a second
- **THEN** no line names it, with a terminal and without one

#### Scenario: The doctor takes 72 seconds

- **WHEN** the secrets are there and `egon doctor` as the core user takes 72 seconds
- **THEN** the output holds, in this order, `  egon doctor as <core user>`, `  running, 30 s`,
  `  running, 1 min`, `  ✓ done, 1 min 12 s`, an empty line and the heading `Daemon`

#### Scenario: On a terminal, while it runs

- **WHEN** a check has run for two seconds on a terminal
- **THEN** what was written last is its title and one character of the indicator, with no line
  break after it; half a second after the check began, nothing of it was written

#### Scenario: The same lines stay

- **WHEN** a run with a check of 12 seconds has ended on a terminal of 120 columns, read as a
  terminal reads it and with the colours taken out
- **THEN** the lines are those of the same run without a terminal

### Requirement: A check that fails shows, however short it was

A check that fails shows with `✗` in place of `✓`, also when it took less than a second. When it
is a kept thing, no later step or check shows, and what stopped the command and "Your turn"
follow as for a step that fails. When it is the doctor that found errors, the end of the run
follows as it does today: the line with `✗` below `Daemon`, the doctor's report and "Your turn".

#### Scenario: A kept thing fails

- **WHEN** setting up the kept Docker daemon again ends with an error
- **THEN** the output holds `  ✗ the project's Docker daemon`, no later step, then `install
  stopped: ` with the reason and "Your turn", and the exit code is the one that error has today

#### Scenario: The doctor finds errors

- **WHEN** `egon doctor` as the core user ends with an error in less than a second
- **THEN** the output holds `  ✗ egon doctor as <core user>` before the heading `Daemon`, and what
  follows from that heading on is what it is today

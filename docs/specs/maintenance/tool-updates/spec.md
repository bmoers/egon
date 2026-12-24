# Tool updates

> Started by FR 0044. Run /egon:specs to complete this spec with what was there before.

## Purpose

An autonomous Mac runs egon on tools nobody updates by hand: Claude Code, git, Node and, for a
Bun project, Bun, all from Homebrew. This capability keeps them current without a person and
without surprising a run. A job of the night upgrades them as the owner of Homebrew, never as
root, and writes a report; each project's run says while it is busy with an FR, so that the
night's upgrades can wait for it, tells its person what the night did, and takes up no FR with a
new version of a tool it cannot work without until that version has passed a check.

It is for whoever runs an autonomous Mac: they hear how each night went, and act only where a
new major or a failure waits for them. `egon host` sets it up with the Mac's first project,
shows the last night and takes it away with the last project. What egon knows of Bun, and what
egon's Docker VM does in its own night, are other capabilities.

## Requirements

### Requirement: A run says while it is busy

The run of an autonomous project keeps a claim where every user of the Mac can read it: the file
`busy/<project>` in the folder of the tools' job, `/var/egon/_tools/busy/<project>`. A claim is
one JSON object with the run's process ID as `pid` and the time the claim was set as `since`.
The run sets it by writing it into the file, and clears it by leaving the file empty.

The run sets the claim when a look takes up work: before it drives an FR that is open, and
before it verifies the base for a new one, so that choosing and reserving that FR are covered.
It clears the claim before it pauses until its next look, for as long as it waits for a person's
answer to a question, when it starts, and when it ends, whatever ends it: an end of its own, an
error, or a signal. Everything between counts as busy: the sessions, the project's commands, the
waits for CI and for a deployment, the merge and `post_merge`. So a run that only waits, with
nothing to take, with an FR that waits for an approval or is `Failed`, with the queue halted or
with a question open, leaves the file empty between its looks. A run that is killed cannot clear
its claim: such a claim names a process that is gone, by which a reader tells it from a live
one, and the next start clears it.

Where the file is not there or cannot be written, the run works as before: it does not fail, it
makes no file, and it sends no notice for it. An attended run claims nothing.

#### Scenario: During the work on an FR

- **WHEN** an autonomous run takes one FR from `ready/` to its merge
- **THEN** while `verify` runs on the base and while the build session runs, the project's file
  holds this process's ID as `pid` and a date as `since`, and when the run pauses with nothing
  left to take, the file is empty

#### Scenario: An open question

- **WHEN** the build session asks a question and the run waits for the answer
- **THEN** the file is empty while the run waits, and holds the claim again while the session
  goes on with the answer

#### Scenario: A run that only waits

- **WHEN** an FR waits for a person's approval and the run pauses until its next look
- **THEN** the file is empty during the pause

#### Scenario: An unexpected end

- **WHEN** the run ends with an error while it drives an FR
- **THEN** the file is empty afterwards

#### Scenario: A signal

- **WHEN** the cleanup the run registers for SIGINT and SIGTERM runs while the file holds this
  run's claim
- **THEN** the file is empty

#### Scenario: No file

- **WHEN** an autonomous run has an FR to build and the Mac has no folder `busy`
- **THEN** the FR is built and merged as before, no folder and no file are made, and no notice
  names the claim

### Requirement: egon host gives each project its claim file and takes it away

`egon host install` makes the folder `busy` beside the job's script, root's, with mode 0755, and
in it the file of the project it runs for: empty, that project's core user's, with mode 0644, so
that only that project's run writes it and every user of the Mac reads it. A file that is there
keeps its content; its owner and mode are set again, and it is kept as install keeps a folder
that is there. Nothing install makes for this is writable by more than its owner. The plan names
the folder and the file as it names every thing it makes.

`egon host absent` of a project removes that project's file and leaves the folder and the other
projects' files; with the Mac's last project the folder goes with the job's.

#### Scenario: Install

- **WHEN** `egon host install --yes` runs for the project `o-r`
- **THEN** `_tools/busy` is a folder with mode 0755 whose owner install set to `root:wheel`, and
  `_tools/busy/o-r` is an empty file with mode 0644 whose owner install set to the project's
  core user

#### Scenario: A claim stays

- **WHEN** `egon host install --yes` runs again while the project's file holds a claim
- **THEN** the file holds the same claim afterwards, and it is among what install kept

#### Scenario: Absent of one of two

- **WHEN** `egon host absent --yes` runs for one of two projects of the Mac
- **THEN** that project's file is gone, and the folder `busy` and the other project's file are
  there

### Requirement: The night's job upgrades nothing while a project is busy

The job first asks Homebrew what is new (`brew update`, `brew outdated`), which changes no tool
egon runs on, and works out what it would upgrade this night, by the rules it has: every tool
that is outdated and not pinned, `node` and `bun` only within their major. With nothing to
upgrade it ends as before and looks at no claim.

With something to upgrade, it looks at the claims before its first upgrade: the plain files
whose name is a project's name, in the folder `busy` beside the folder of its reports. A file is
a claim when it is at most 1024 bytes and holds one JSON object with a whole number above 0 as
`pid` and a date as `since`. A claim counts while its process exists, whichever user that
process belongs to. An empty file, a file that is no claim, a claim whose process is gone, and a
project without a file do not count; a missing folder is no claim at all.

While at least one claim counts, the job upgrades nothing, waits 5 minutes and looks again.
Once none counts, it upgrades everything it found, one tool after the other as before, without
another look in between. Where a claim still counts 3 hours after the first look, the job
upgrades nothing this night, and its report says so in one more key, `waited`: the whole minutes
it waited, the projects whose claim counted at its last look, and the tools it left as they
were, by egon's names for them. Such a report keeps `format: 1` and holds nothing else for it:
each tool's version before and after is the same, and `failed`, `held`, `later` and `major` are
as on any night. A night that did not give up has no `waited`. The job ends with 0 for it: a
night that waited did not fail.

The log says at every look which projects were busy, with the process ID and the date of each
claim, and names a file it could not take as a claim by its path. Neither the log nor the report
repeats anything else of a file's content.

#### Scenario: No claim

- **WHEN** `git` is outdated and there is no folder `busy`
- **THEN** the job upgrades `git` without a pause, and the report has no `waited`

#### Scenario: Busy, then free

- **WHEN** `git` is outdated, a project's file holds a claim of a live process at the job's
  first look and is empty at its second
- **THEN** `brew upgrade` runs after the second look, the report names `git`'s version before
  and after, and it has no `waited`

#### Scenario: Busy until the limit

- **WHEN** `claude` and `git` are outdated and the file of the project `a-b` holds a claim of a
  live process at every look until the limit
- **THEN** `brew upgrade` is never called, the report has `format: 1`, the same version before
  and after for every tool, nothing in `failed`, `held` and `later`, and `waited` with the
  minutes, `a-b`, `claude` and `git`, and the job ends with 0

#### Scenario: A claim whose process is gone

- **WHEN** `git` is outdated and a project's file holds a claim with the ID of a process that
  has ended
- **THEN** the job upgrades `git` without a pause

#### Scenario: A process of another user

- **WHEN** `git` is outdated and a project's file holds a claim with the ID of a process the job
  may not signal (process 1)
- **THEN** the claim counts: nothing is upgraded while it stands

#### Scenario: A file that is no claim

- **WHEN** `git` is outdated and a project's file holds the text `do-not-repeat-me`
- **THEN** the job upgrades `git` without a pause, the log names the file's path, and neither
  the log nor the report holds that text

#### Scenario: Nothing to upgrade

- **WHEN** nothing is outdated but a new major of `node`, and a project's file holds a claim of
  a live process
- **THEN** the job ends without a pause, and the report names the major and has no `waited`

### Requirement: The run tells its person of a night that upgraded nothing

A report with `waited` is news, like an update or a failure: each project's run on the Mac tells
it once, as a notice of the kind `tools`, and never again for the same report. The notice's line
names the tools the night left as they were and the minutes the job waited, and says who was
busy in the run's own terms: this project, another project on this Mac, or this project and how
many others. It names no other project. The notice's news hold the same and no more: the tools,
the minutes, whether this project was among the busy ones, and the number of the others. Its
next step is the one of every report of the night. The words are in both catalogs.

The run reads `waited` as strictly as the rest of the report: with a `waited` that is not as R1
describes it, the report is no report. A night that waited is nothing a person has to act on, so
it is not among what every start of the run and every `egon host` command say first.

#### Scenario: Told once

- **WHEN** the report's `waited` names 180 minutes, this project and `git`
- **THEN** the run sends one notice of the kind `tools` whose line names `git`, 180 minutes and
  that this project was busy, and at its next start none for the same report

#### Scenario: Another project was busy

- **WHEN** the report's `waited` names the project `x-y` only, and this run is of another
  project
- **THEN** this run sends the notice too, its line says that another project on this Mac was
  busy, and neither the line nor the news hold `x-y`

#### Scenario: A field that is not as described

- **WHEN** `waited` names a tool egon does not know, or, as a project, a text that is no
  project's name
- **THEN** the report is no report: nothing of it is told

### Requirement: egon host list shows a night that upgraded nothing

`egon host list` says of a last night whose report has `waited`, where it says `ok` of a quiet
one, that nothing was upgraded, which projects were busy, how long the job waited and which
tools wait. It names the projects, as it names every project of the Mac.

#### Scenario: The list

- **WHEN** the last report has `waited` with 180 minutes, the projects `o-r` and `x-y`, and
  `git`
- **THEN** the tools' part of `egon host list` names `o-r`, `x-y`, 180 minutes and `git`, and
  does not say `ok` of that night

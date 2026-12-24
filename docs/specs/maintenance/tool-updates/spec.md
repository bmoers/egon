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

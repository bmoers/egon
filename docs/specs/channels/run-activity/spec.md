# Run activity

## Purpose

A run works for minutes at a time without anything a person has to do: it checks the base, waits
for CI, runs the project's commands, lets a session build or review. This capability says what a
run is doing at this moment and since when, wherever a person looks, so that they can tell work
from a standstill without reading a log.

It is information only: nothing waits for an answer, and nothing leaves the machine. What a
person has to know or do is a notice, which is another capability.

## Requirements

### Requirement: A run keeps what it is doing now

While `egon run` works, attended or autonomous, it keeps its activity in the run state: what it
is doing in egon's own English words, since when, the FR where it works on one, and the time
limit where there is one. The activities are:

| Activity                            | It names                                                  |
| ----------------------------------- | --------------------------------------------------------- |
| a command on the base               | `setup` or `verify`, the base branch and the short commit |
| a command for an FR                 | `setup`, `verify`, `uat`, `pr` or `post_merge`            |
| a session                           | pick, build or review                                     |
| a wait for a pull request's checks  | the pull request's number, the short commit               |
| a wait for the checks after a merge | the base branch, the short merge commit                   |
| a wait for a deployment             | the environment, the short commit                         |
| a wait for the test system          | that it does not answer yet                               |

A wait for checks also names the checks that have no result yet, once GitHub has listed them or
where they are required. The activity ends with the work, whatever ends it. It is empty while the
run pauses until its next look and while it waits for a person's answer, and gone when the run
ends, by itself, by an error or by a signal. A record that a killed run left counts for nobody:
it is shown only while the run that wrote it is alive.

An activity that cannot be written changes nothing else about the run.

#### Scenario: The check of the base

- **WHEN** a run checks the base `main` at commit `2eec98a` before it takes an FR
- **THEN** while `verify` runs, the activity names `verify`, `main` and `2eec98a` and since when,
  and no FR

#### Scenario: After a merge

- **WHEN** FR 0001 is merged and the required check `ci` of the merge commit is still running
- **THEN** the activity names FR 0001, the base branch, the merge commit and `ci`

#### Scenario: A pause

- **WHEN** a watching run has nothing to take and pauses
- **THEN** there is no activity

#### Scenario: An error and a signal

- **WHEN** a run ends with an error during a command, or its cleanup for SIGINT runs then
- **THEN** there is no activity afterwards

#### Scenario: A killed run

- **WHEN** the record names an activity and the process of the run that wrote it is gone
- **THEN** `egon status`, `egon watch` and the page of a new run do not show it

### Requirement: The terminal of a run shows what lasts

The terminal of `egon run` prints an activity once it has lasted five seconds: `  now: <what>`,
with `FR <id>: ` before it where it has one, and `, at most <duration>` where it has a limit.
When a printed activity ends, a line `  ✓ <what> (<duration>)` follows, or `✗` where it failed,
was red or ran into its limit. A shorter activity prints nothing, so a look of a watching run
that finds nothing new prints nothing. The lines are written whole and do not depend on a terminal, so the log of an
autonomous run has them too. Marks and durations are those of `terminal/form`.

#### Scenario: Checks that take four minutes

- **WHEN** the checks after the merge of FR 0001 take four minutes and pass
- **THEN** the terminal shows one line `now:` for them before they end, and one line with `✓`
  and `(4 min)` or the exact duration after

#### Scenario: A red base

- **WHEN** `verify` on the base runs for a minute and is red
- **THEN** its line ends with `✗` and its duration, and the notice of the red base follows

#### Scenario: Looks without news

- **WHEN** a watching run looks ten times at a pull request that waits for a person, and each
  look takes less than five seconds
- **THEN** no line `now:` is printed

### Requirement: egon watch and egon status show the activity

`egon watch <id>` prints the activity of that FR when it begins to follow and each time it
changes, for as long as no session of the FR runs; a session shows as today. `egon watch`
without an ID prints between two FRs what the run does, the check of the base for instance, and
says that the run waits for the next FR only when it does nothing. `egon status` has a line
`now: <what>` with since when, or none without an activity. All three only read.

#### Scenario: Waiting for checks

- **WHEN** a person starts `egon watch 0001` while the run waits for the checks after its merge
- **THEN** it prints a line that names these checks, and it ends when FR 0001 is finished

#### Scenario: Between two FRs

- **WHEN** `egon watch` follows without an ID and the run checks the base
- **THEN** it prints that `verify` runs on the base with its commit, and not that the run waits
  for the next FR

#### Scenario: status

- **WHEN** a run waits for the checks of pull request #7
- **THEN** `egon status` has a line `now:` that names #7 and since when

---
id: "0040"
title: the night's prune reports a project record it cannot read as a failure
origin: owner
depends_on: []
touches:
  - templates/egon-vm-night.mjs
  - templates/host-level
  - test/vm.test.ts
  - test/host-level.test.ts
new_dependencies: []
build: { model: sonnet, effort: high }
ready_by: bmoers
---

## Goal

When the nightly prune of egon's Docker VM finds a project's record it cannot read, the night's
report says so as a failure, so the project's run sends its notice and `egon doctor` and
`egon host list` show it, instead of a project that is silently never pruned.

## Context

- The job of the night is `templates/egon-vm-night.mjs`, which `egon host install` copies as
  root's file and launchd runs as the VM's owner (ADR-010 §2.12,
  `docs/architecture/ADR-010-autonomous-operation.md`). Its function `users()` (lines 35 to 53)
  lists `projects/*.json` and takes a project from every file that is JSON and has a `project`
  that is a project name (`^[a-z0-9][a-z0-9-]{0,19}$`). A file that is not JSON is skipped in an
  empty `catch` (lines 48 to 50, "A record nobody can read is install's to fix; the others still
  get pruned."); one that is JSON without such a `project` is skipped by the `if` in line 47.
  Neither reaches `failed`, the log or the exit code.
- `egon host install` and `egon host absent` refuse on the same file and name it (`vmRecords`
  and `brokenItems` in `core/host/vm.ts`, lines 129 to 153; the spec `agent/docker-vm`,
  requirement "The plan lists everything of the VM"). So the Mac is in a state a person must
  repair, and until then that project's daemon is never pruned and its disk use grows.
- The test of the job has such a file and expects silence about it: `test/vm.test.ts`, "the
  night's job: egon-vm.sh's prune for every recorded project, its report for the daemons" writes
  `projects/broken.json` with the content `{` and asserts
  `failed` to be `[{ project: 'x-y', step: 'volumes' }]` alone.
- The report is `state/status.json`: `{ format: 1, at, disk, failed: [{ project, step }] }`. Its
  readers take `format: 1` only and keep every entry of `failed` whose `project` and `step` are
  strings, whatever the step's text (`parseVmStatus`, `core/vm.ts`, lines 121 to 131). There is no
  other version field. So a new step's name in an entry of the same shape is read by every
  release that reads the report today, and a release with this FR reads older reports unchanged.
- Who reads it, by the rules that stay as they are: the run's notice (`vmNews`, `core/run.ts`,
  lines 697 to 703: the entries of this project and those of the project `*`, "the night itself
  failed, for every project in the VM"); `egon doctor` (`core/doctor.ts`, lines 1116 to 1127, the
  same two); `egon host list` (`vmListLine`, `core/host/vm.ts`, lines 631 to 644, every entry as
  `<project> (<step>)`). The run reads the report for a project whose file
  `projects/<project>.json` exists, readable or not (`core/run.ts`, line 172).
- A record's file is named after its project: `vmRecords` takes a record only where
  `<project>.json` is the file's name.
- The job's file is part of what install writes as root: `test/host-level.test.ts` hashes its
  text into `FINGERPRINT` (level 8 today, `templates/host-level`), and fails until the level is
  raised by one and the new sha256 recorded (ADR-010 §2.11). The copy carries a number in its
  first line (`// egon-vm-night 1`); install keeps a copy whose number is higher than the
  release's and replaces any other that differs (`scriptItem`, `core/host/vm.ts`, lines 286 to
  293). With an unchanged number, an older release's install would put the old job back.
- Node's message for JSON it cannot parse can quote the start of the text (seen with Node
  24.19: `Unexpected token 'd', "do-not-repeat-me" is not valid JSON`), so the log cannot take
  that message as its reason.

## Scope

- In `templates/egon-vm-night.mjs`: every file `projects/*.json` the job gets no project from
  becomes an entry of `failed` with the step `record`, and a line of the log that names the file
  and why, in the job's own words. The other projects are pruned as today, the report is written
  as today, and the job ends with 1 as for any failure.
- The copy's number goes to 2, the host level up by one, with the new fingerprint.
- The tests of the job in `test/vm.test.ts`.

## Out of scope

- The readers: `parseVmStatus`, `vmNews`, doctor's check and `egon host list` stay as they are,
  and so do the catalogs' texts.
- What counts as a record for install (`vmRecords` also wants `uid` and `instance` and the
  file's name): the night keeps its own, wider reading and prunes every project it gets a name
  from.
- Repairing or removing a record: a person's, as install's refusal says.
- The same question for the job of the tools (`templates/egon-tools.mjs`): it reads no records.
- The step `user` that `egon-vm.sh` reports and the spec's list of steps does not name: a
  finding for `/egon:specs`, not for this FR.

## Requirements

### R1: The night writes a report

Spec: agent/docker-vm, changed

Every night's job writes a report that every user of the Mac can read: when it ran, the VM's disk
after the prune (total and free), and for which project which step failed (`containers`,
`images`, `volumes`, `build cache`, the prune as a whole, or `record`). Its output goes to a log
beside it. A night that fails altogether still writes a report, as failed for every project. A
project the job got no answer for counts as failed.

A project's record the job cannot read as one (a file `<name>.json` among the records that it
cannot read, that is not JSON, or that names no project) is a failure with the step `record`: for
the project `<name>` where that is a project's name, else for every project, as a night that
failed. The log names the file and why, and neither the report nor the log repeats anything of
the file's content. The other projects are still pruned, and the report is still written. The
report keeps its format: such a failure is an entry like any failed step, so a release from
before reads it too.

#### R1.1: A step fails

- **WHEN** removing volumes fails in one project's daemon
- **THEN** the report names that project with the step `volumes`, and the other projects are
  pruned

#### R1.2: The night itself fails

- **WHEN** the job ends with an error of its own
- **THEN** the report says that the night failed for every project

#### R1.3: A record that is no JSON

- **WHEN** the records are `o-r.json` and `x-y.json`, both readable, and `broken.json` with a
  text that is not JSON
- **THEN** the job runs the prune for `egon-o-r` and `egon-x-y`, the report's `failed` has
  `{ project: 'broken', step: 'record' }`, the log names the path of `broken.json`, and the job
  ends with 1

#### R1.4: A record without a project

- **WHEN** a record `p-q.json` is JSON and has no `project` that is a project's name
- **THEN** the report's `failed` has `{ project: 'p-q', step: 'record' }`, and no prune runs for
  a user of that record

#### R1.5: A file whose name is no project's

- **WHEN** a file `Not A Project.json` among the records is not JSON
- **THEN** the report's `failed` has `{ project: '*', step: 'record' }`, and the log names the
  file

#### R1.6: Only a record that cannot be read

- **WHEN** the only file among the records is one the job cannot read as a record
- **THEN** the job calls nothing in the VM, writes the report with that failure and `disk: null`,
  and ends with 1

#### R1.7: Nothing of the content

- **WHEN** a record's whole text is `do-not-repeat-me`, which is not JSON
- **THEN** neither the report nor the log holds that text

#### R1.8: The format stays

- **WHEN** a report with the entry `{ project: 'broken', step: 'record' }` is read
- **THEN** its `format` is 1, `parseVmStatus` returns the entry, `vmNews` for the project
  `broken` returns the failed step `record`, and `vmNews` for another project returns nothing
  for it

### R2: Install brings the new job

Spec: none

The copy of the job that install writes carries the number 2 in its first line, so the install
of a release from before does not put the old job back, and the level of what install sets up as
root is one higher than on the base (8 when this FR was written), with the fingerprint of that
level recorded in `test/host-level.test.ts`. A Mac set up before is then told to run
`egon host install --yes` once, by the rules that exist.

#### R2.1: The number

- **WHEN** the first line of `templates/egon-vm-night.mjs` is read
- **THEN** it is `// egon-vm-night 2`

#### R2.2: The level

- **WHEN** the release's level is read from `templates/host-level`
- **THEN** it is one above the base's, and the fingerprint recorded for that level is the one of
  what install writes as root

## Stop conditions

- A reader of the report (`core/vm.ts`, `core/run.ts`, `core/doctor.ts`, `core/host/vm.ts`)
  would have to change to show the failure: stop and name it.

## Owner checklist

- After the merge and the release: run `egon host install --yes` once on each autonomous Mac
  (in the checkout of one of its projects with `instance`, after `egon update` there).

## Blocked

Stop condition 6: a path outside touches would have to change, or the branch changed the agent configuration.

Evidence:

> R2 says "the level of what install sets up as root is one higher than on the base". The base has 10, so templates/host-level is now 11. test/host.test.ts hard-codes the base's number, and the FR's `touches` does not name that file (it names templates/egon-vm-night.mjs, templates/host-level, test/vm.test.ts and test/host-level.test.ts).
>
> test/host.test.ts:1151 asserts /^<!-- egon:\S+ \(egon host install, level 10; /m. Line 1155 replaces 'egon host install, level 10;'. Line 1157 expects 'this egon needs level 10'.
>
> `egon exec verify` at aa9f968: FAILED, 1093 of 1094 tests pass. The one failure is "the level (ADR-010 §2.11): install writes it into both LaunchDaemons; a Mac below it is told first at every egon host command but install" (test/host.test.ts:1146). It got "level 11" and expected "level 10".
>
> No change inside `touches` can make it green, because R2.2 requires the raise. The earlier raise in 340773f changed test/host.test.ts too.

To continue:

> Add test/host.test.ts to the FR's `touches`. The change needed there is level 10 to 11 in lines 1151, 1155 and 1157 (the 'level 1,' on line 1157 stays). Nothing else is known to be missing.

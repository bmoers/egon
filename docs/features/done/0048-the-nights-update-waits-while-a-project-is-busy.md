---
id: "0048"
title: the night's update of the tools waits while a project is busy
origin: owner
depends_on: ["0044", "0034"]
touches:
  - templates/egon-tools.mjs
  - templates/host-level
  - core/tools.ts
  - core/host/tools.ts
  - core/run.ts
  - core/i18n.ts
  - test/
  - docs/architecture/ADR-010-autonomous-operation.md
  - README.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: high }
ready_by: bmoers
---

## Goal

On an autonomous Mac, the night's job upgrades none of the tools egon runs on while a project's
run says that it is busy with an FR. It waits and looks again, and where a run stays busy it
leaves the upgrades to the next night and says so. No FR gets another `claude` or `git` in the
middle of its work because of the night, and the person still hears how every such night went.

## Context

- What led to this. In a client project that runs autonomously (v0.49.0), on 2026-12-22, times
  in UTC: an FR was reserved at 02:27:56 and its build session started at 02:28:06. At 02:30:12
  the night's job ran `brew upgrade` for `git`, 2.56.1 to 2.98.0, and brew's cleanup removed the
  old version's folder at once. The FR's work went on for another hour. At 03:31:40 the core
  made its first call to a remote since the update, a fetch of origin, which ran into its time
  limit; every start of the run after that ended at the same fetch, for ten and a half hours,
  and from 14:05:36 it worked again with nothing changed on purpose. It is not shown that the
  update caused this: the same fetch by hand, as the person, worked with 2.98.0 all along. What
  is shown is that a tool was replaced two minutes into a build session, that the version it
  started on was taken away under it, and that build, verify and review of one FR ran on
  different versions.
- That is the decision as it stands. `docs/architecture/ADR-010-autonomous-operation.md` §2.10,
  "Nothing stops for it. A new `claude` or `git` takes effect from the next session or command"
  (lines 376 to 379), and among what was not chosen: "updating only between FRs (the job cannot
  read the projects' run state, and the update needs no pause)" (lines 394 to 395). The owner
  decided on 2026-12-22 to change it for a Mac that is busy; this FR carries the change into the
  ADR (R7). The profile says how: "a change to a decision is an FR that names the ADR in
  `touches`".
- It serves `docs/mission-vision.md`, "Our mission": an FR becomes merged code "without a human
  having to step in along the way". An FR that fails in its middle because a tool changed under
  it needs a human.
- What is there to read. FR 0044, which this FR builds on
  (`docs/features/draft/0044-an-autonomous-run-says-while-it-is-busy.md`; once it is merged, the
  spec `maintenance/tool-updates`, "A run says while it is busy"), gives each project's run a
  claim: the file `/var/egon/_tools/busy/<project>`, the project's core user's with mode 0644,
  in a folder that is root's with mode 0755. While the run is busy, the file holds one JSON
  object with the run's process ID as `pid` and a date as `since`; at every other time the run
  leaves it empty. A run that was killed leaves its claim behind. A project whose install has
  not run since, or whose release is from before, has no file. In FR 0044 nothing reads the
  claim; this FR is its reader.
- The job is `templates/egon-tools.mjs` (`// egon-tools 2`), which `egon host install` copies
  to `/var/egon/_tools/egon-tools.mjs` as root's file and launchd runs every night at 03:30 as
  the owner of Homebrew's prefix, `node egon-tools.mjs <state>` (`toolsPlistText`,
  `core/host/tools.ts`, lines 34 to 52; the state folder is its only argument, lines 108 to 113
  of the script). It imports nothing but Node's own modules (lines 8 to 13). `main` (lines 58 to
  106) reads each tool's version, runs `brew update` (line 65) and `brew outdated` (line 68),
  and then, tool by tool, puts a pinned one into `held` (lines 79 to 82), a new major of `node`
  or `bun` into `major` (lines 83 to 87), and upgrades every other one (lines 88 to 89). Then it
  writes `update.log` and `status.json` with mode 0644 (lines 92 to 104) and ends with 1 when a
  step failed (line 105). Each brew command has 30 minutes (`run`, lines 33 to 39). Its reports
  lie in the folder `state`, Homebrew's owner's, beside the script (`toolsInstallItems`,
  `core/host/tools.ts`, lines 67 to 109). A project's folder is root's and the project's
  group's, 0750 (`core/host/install.ts`, line 486), so the job cannot read a project's run
  state.
- Whether a process exists: the core asks with signal 0, and `EPERM` means that the process
  exists and belongs to someone else (`processAlive`, `core/runstate.ts`, lines 23 to 31). The
  job runs as another user than every project's run. Checked on macOS 15.7.4 with Node 24.19 on
  2026-12-22, as a user who is not root: `process.kill(pid, 0)` throws `EPERM` for a live
  process of root, of a system account and of a user of an egon project, `ESRCH` for a process
  that is gone, and nothing for a process of the same user.
- The report is `status.json`: `{ format: 1, at, owner, tools, failed, held, later, major }`.
  `parseToolsStatus` (`core/tools.ts`, lines 90 to 138) takes `format: 1` only and reads exactly
  these keys; a key it does not know at the top of the report is not looked at. That is how
  `later` was added for `bun` (FR 0022: lines 24 to 26 of the script, lines 112 to 119 of
  `core/tools.ts`). An entry of `failed` or `held` with a tool or a step the reader does not
  know makes the whole report no report (lines 111 and 121 to 122). So one more key at the top
  is read by every release that reads the report today, and an entry of a new kind in `failed`
  is not.
- Who tells a night. The run: `tellTools` (`core/run.ts`, lines 711 to 743) takes the news of a
  report from `toolsNews` (`core/tools.ts`, lines 185 to 198), which has none for a night that
  updated nothing, failed nowhere and found no new major (line 196), and sends them once per
  report as a notice of the kind `tools`, with the line of `toolsLine` (lines 221 to 228).
  Telegram never sends that line: it builds its own text from the notice's news (`tg.tools`,
  `core/i18n.ts`, lines 755 to 768 and 971 to 984; spec `channels/notices`, "What Telegram sends
  is egon's own text"). `egon host list` has the line of `toolsListLine` (`core/host/tools.ts`,
  lines 126 to 141): `last run … UTC as <owner>: ok` or `failed`, and the versions. What every
  start of the run and every `egon host` command say first (`toolsAttention`, `core/tools.ts`,
  lines 235 to 241) is what waits for a person: a new major, and a last night that failed.
- The specs. FR 0044 starts `maintenance/tool-updates`; this FR adds to it. Two requirements of
  other specs describe what this FR changes, and it replaces both: `channels/notices`,
  "Telegram sends a message for the kinds a person acts on or waits for", whose row `tools`
  lists what that message says (R3); and `project/package-managers`, "The nightly job keeps Bun
  within its major", whose scenario "A patch release" has the job upgrade a newer `bun` whatever
  the projects do (R5).
- The level. What install writes as root has a level (`templates/host-level`), and
  `test/host-level.test.ts` holds a fingerprint of it that includes the job's script (lines 27
  and 33 to 44), so the changed script fails that test until the level is raised by one and the
  new sha256 recorded (ADR-010 §2.11). The script's copy carries a number; install keeps a copy
  with a higher number and replaces any other that differs (`toolsScriptNumber` and lines 77 to
  83 of `core/host/tools.ts`). With an unchanged number, an older release's install would put
  the old job back.
- The tests there are: `test/tools-job.test.ts` runs the script as launchd does, with stand-ins
  for `brew`, `claude`, `git`, `node` and `bun` on its `PATH` (lines 15 to 64);
  `test/tools.test.ts` reads reports and words their news; `test/autonomous.test.ts` tells a
  report in a run (lines 268 to 281); `test/host.test.ts` shows the last night in `egon host
  list` (lines 990 to 1012).
- FRs around this one. `docs/features/draft/0040-the-night-reports-a-record-it-cannot-read.md`
  raises the same level for the VM's night; whichever is built later catches up with the base
  and raises again. `docs/features/ready/0042-host-commands-and-cleanup-follow-the-terminal-form.md`
  gives `egon host list` another form; R4 says what the tools' part holds, in whichever form the
  base has. FR 0034
  (`0034-a-state-that-waits-is-said-again.md`) changes the same requirement of `channels/notices`
  as R3 and is built first (`depends_on`): R3 holds its text, its sentence on a repeat and its
  scenarios R3.4 and R3.5 word for word, and adds this FR's part. FR 0045 builds on this FR: a
  new `git` is checked before egon goes on with it.

## Scope

- The job waits while a claim counts, and reports a night it gave up
  (`templates/egon-tools.mjs`).
- The readers of the report: `parseToolsStatus` and `toolsNews`, the notice's line and
  Telegram's text in both catalogs, and `egon host list`.
- The job's copy gets the number 3, and the host level goes up by one.
- ADR-010 §2.10, the README and What's next.
- The tests of all of it.

## Out of scope

- The claim itself and its place: they are FR 0044's. This FR changes neither what a run writes
  nor what install makes for it.
- A run that takes up an FR while the job is in the middle of its upgrades: the job looks at the
  claims before its first upgrade only. For that case the old sentence still holds, and FR 0045
  checks a new `git` before the next FR.
- An FR in work whose run is not running (ended unexpectedly, stopped by a person) or waits for
  a person's answer: by FR 0044 it claims nothing, and the night may upgrade under it.
- A queue that is busy at that hour night after night: every such night is reported, and
  nothing more happens. A job that asks the run to pause between two FRs is a later FR, should
  this show up.
- Keeping the old version for a day (an upgrade without brew's cleanup): it stays an idea.
- The night of egon's Docker VM (`templates/egon-vm-night.mjs`, 04:15). It stays as it is; a
  tools' job that waited may now upgrade after it or while it runs, where it came first before.
- A claim left by a run that was killed, whose process ID another process has taken since: it
  counts until that project's run starts again.
- `egon doctor`, `egon status` and the local page: they say nothing of a claim or of a night
  that waited.

## Approach

- The job reads what each run says of itself and finds nothing out on its own. Not the process
  table (helper processes of the projects' users live for days, and a profile command can be any
  program: there is no rule to go by), and not a project's run state (the project's folder is
  its group's alone, ADR-010 §2.1).
- The job stays one file that imports nothing but Node's own modules and starts nothing as
  another user. A claim is data from a user the job does not trust: it is read, checked and
  waited for. Nothing of it reaches a command, and nothing of it reaches the log or the report
  but a project's name, a process ID and a date the job could read as such. The job writes
  nothing into the folder of the claims.
- `status.json` keeps `format: 1`; what is new is one key at the top of the report.
- The pause of 5 minutes and the limit of 3 hours are the job's own numbers, no setting. How the
  tests shorten them is the build session's choice, as long as nothing a project's users can
  change reaches the job that launchd starts.

## Requirements

### R1: The night's job upgrades nothing while a project is busy

Spec: maintenance/tool-updates, added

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

#### R1.1: No claim

- **WHEN** `git` is outdated and there is no folder `busy`
- **THEN** the job upgrades `git` without a pause, and the report has no `waited`

#### R1.2: Busy, then free

- **WHEN** `git` is outdated, a project's file holds a claim of a live process at the job's
  first look and is empty at its second
- **THEN** `brew upgrade` runs after the second look, the report names `git`'s version before
  and after, and it has no `waited`

#### R1.3: Busy until the limit

- **WHEN** `claude` and `git` are outdated and the file of the project `a-b` holds a claim of a
  live process at every look until the limit
- **THEN** `brew upgrade` is never called, the report has `format: 1`, the same version before
  and after for every tool, nothing in `failed`, `held` and `later`, and `waited` with the
  minutes, `a-b`, `claude` and `git`, and the job ends with 0

#### R1.4: A claim whose process is gone

- **WHEN** `git` is outdated and a project's file holds a claim with the ID of a process that
  has ended
- **THEN** the job upgrades `git` without a pause

#### R1.5: A process of another user

- **WHEN** `git` is outdated and a project's file holds a claim with the ID of a process the job
  may not signal (process 1)
- **THEN** the claim counts: nothing is upgraded while it stands

#### R1.6: A file that is no claim

- **WHEN** `git` is outdated and a project's file holds the text `do-not-repeat-me`
- **THEN** the job upgrades `git` without a pause, the log names the file's path, and neither
  the log nor the report holds that text

#### R1.7: Nothing to upgrade

- **WHEN** nothing is outdated but a new major of `node`, and a project's file holds a claim of
  a live process
- **THEN** the job ends without a pause, and the report names the major and has no `waited`

### R2: The run tells its person of a night that upgraded nothing

Spec: maintenance/tool-updates, added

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

#### R2.1: Told once

- **WHEN** the report's `waited` names 180 minutes, this project and `git`
- **THEN** the run sends one notice of the kind `tools` whose line names `git`, 180 minutes and
  that this project was busy, and at its next start none for the same report

#### R2.2: Another project was busy

- **WHEN** the report's `waited` names the project `x-y` only, and this run is of another
  project
- **THEN** this run sends the notice too, its line says that another project on this Mac was
  busy, and neither the line nor the news hold `x-y`

#### R2.3: A field that is not as described

- **WHEN** `waited` names a tool egon does not know, or, as a project, a text that is no
  project's name
- **THEN** the report is no report: nothing of it is told

### R3: Telegram sends a message for the kinds a person acts on or waits for

Spec: channels/notices, changed

| Kind               | The message says                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `started`          | that egon works on the FR, on which Mac, and the FR's title; the FR's file as the link                       |
| `stopped`          | that the FR stopped, and where the details are                                                               |
| `waiting_approval` | that the FR waits for approval                                                                               |
| `failed`           | that the FR, or the run, is Failed, and where the details are                                                |
| `merged`           | that the FR is merged                                                                                        |
| `halted`           | that the queue is halted, and where the details are                                                          |
| `question`         | that the question about the FR is still open                                                                 |
| `waiting`          | what the run waits for, until when no FR starts, and where the details are                                   |
| `updated`          | that egon follows the pin and which release runs from now on                                                 |
| `tools`            | which tools were updated, what failed, what waits for a person, what a busy night left; nothing without news |
| `info`             | nothing, but for the two cases below                                                                         |

A notice of the kind `info` goes to Telegram in two cases only: a pull request of an FR was
closed without a merge (the pull request's number, the FR, the Mac, and the two commands that
rebuild or block the FR), and reservations left behind. A repeat of a state that waits for a
person, and a reminder of a failure that still lasts, is the message of its kind and adds, in
egon's own words, since when it is unchanged: a time, nothing of the notice's line. The title of
a started FR is one line of the FR's front matter. For a night that upgraded nothing because a project stayed busy, the message of the
kind `tools` names the tools the night left as they were and the minutes the job waited, and
says whether this project was busy, another project on this Mac, or both; it names no other
project.

#### R3.1: Nothing to take

- **WHEN** the run says, as an `info`, that there is nothing to take
- **THEN** Telegram sends nothing

#### R3.2: A start

- **WHEN** the run begins on FR 0004 "Dark mode" on a Mac named `studio`
- **THEN** the message says that egon is working on FR 0004 on `studio`, with the title, and
  the link to the FR's file on GitHub below

#### R3.3: A closed pull request

- **WHEN** pull request #12 of FR 0004 was closed without a merge
- **THEN** the message names #12, FR 0004, the Mac, and `egon resume 0004 --rebuild` and
  `egon resume 0004 --block`

#### R3.4: A repeat of an approval

- **WHEN** a repeat of the kind `waiting_approval` for FR 0004 goes out, first said at 09:00
  UTC, with a line that names a file, and the FR has a pull request
- **THEN** the message says that FR 0004 is waiting for approval and that this is unchanged
  since 09:00 UTC, with the pull request's link on a line of its own
- **AND** nothing of the line is in it

#### R3.5: A repeat of a halt, in German

- **WHEN** a repeat of the kind `halted` goes out and the person's language is German
- **THEN** the message is the German text of a halt with where the details are, and the German
  words for unchanged since that time

#### R3.6: A night that waited

- **WHEN** a notice of the kind `tools` says that the night waited 180 minutes while this
  project and one other were busy, and left `claude` and `git` as they were
- **THEN** the message names `claude`, `git` and 180 minutes, says that this project and one
  other on this Mac were busy, in German where that is the person's language, and holds nothing
  of the notice's line

### R4: egon host list shows a night that upgraded nothing

Spec: maintenance/tool-updates, added

`egon host list` says of a last night whose report has `waited`, where it says `ok` of a quiet
one, that nothing was upgraded, which projects were busy, how long the job waited and which
tools wait. It names the projects, as it names every project of the Mac.

#### R4.1: The list

- **WHEN** the last report has `waited` with 180 minutes, the projects `o-r` and `x-y`, and
  `git`
- **THEN** the tools' part of `egon host list` names `o-r`, `x-y`, 180 minutes and `git`, and
  does not say `ok` of that night

### R5: The nightly job keeps Bun within its major

Spec: project/package-managers, changed

The nightly job of an autonomous Mac updates `bun` as it updates `node`, where Homebrew has it
installed: within its major, and, like every tool, not in a night in which a project stays busy
until the job gives up. A new major is left as it is and waits for a person; the project's run
tells them once per major, with the version it found, the one running and the owner of
Homebrew, and does not tell it again after a night that names none. A `bun` a person pinned in
Homebrew stays as it is. The night's report lists `bun` beside the other tools; a failure or a
hold of `bun` is reported apart from theirs, so that an earlier release of egon on the same Mac
still reads the report. A report that names no `bun`, from a job set up before, is read all the
same. `egon host list` shows `bun` with the last night's versions only where it is installed.

#### R5.1: A patch release

- **WHEN** Homebrew has a newer `bun` of the same major and no project is busy
- **THEN** the job upgrades it, and the report names the version before and after

#### R5.2: A new major

- **WHEN** the nightly job finds a new major of `bun`
- **THEN** it leaves `bun` as it is, and the run tells the person, once

#### R5.3: A report from before

- **WHEN** the night's report names `claude`, `git` and `node` and no `bun`
- **THEN** the run reads it, and `egon host list` shows no `bun`

#### R5.4: No Bun on the Mac

- **WHEN** no project of the Mac had install get `bun`
- **THEN** the job does nothing for it, and nothing about it fails

#### R5.5: A busy night

- **WHEN** Homebrew has a newer `bun` of the same major and a project stays busy until the job
  gives up
- **THEN** `bun` stays as it is, and the report names it among the tools the night left

### R6: Install brings the new job

Spec: none

The copy of the job that install writes carries the number 3 in its first line, so the install
of a release from before does not put the old job back, and the level of what install sets up as
root is one above the base's when this FR is built, with the fingerprint of that level recorded
in `test/host-level.test.ts`. A Mac set up before is then told to run `egon host install --yes`
once, by the rules that exist.

#### R6.1: The number

- **WHEN** the first line of `templates/egon-tools.mjs` is read
- **THEN** it is `// egon-tools 3`

#### R6.2: The level

- **WHEN** the release's level is read from `templates/host-level`
- **THEN** it is one above the base's, and the fingerprint recorded for that level is the one of
  what install writes as root

### R7: The documents

Spec: none

ADR-010 §2.10 says the new decision, with its date, 2026-12-22, and what it replaces:

- The bullet "Nothing stops for it" becomes "It waits while a project is busy": the job
  upgrades nothing while a project's claim names a process that exists, looks again every 5
  minutes for up to 3 hours, and then leaves the upgrades to the next night; a run that only
  waits claims nothing, and a project without a claim file counts as not busy. What was said
  before stays for what the job cannot see, a run that takes up an FR while an upgrade is under
  way: a new `claude` or `git` takes effect from the next session or command. The sentences on
  `node` (its ABI within the major, the daemon that goes on on the `node` it started with and
  ends once no FR is open) stay as they are.
- The bullet "The report goes to the person every time something happened" says that a night
  that upgraded nothing because a project stayed busy is told too, with the tools it left, how
  long it waited and whether this project was busy, and never with another project's name.
- "Not chosen" no longer lists "updating only between FRs". It says instead why the run says it
  and the job does not find it out (the job cannot read the projects' run state, and the process
  table gives no rule), and names what was left for later: a job that asks a run to pause, and
  keeping the old version for a day.

What the claim is and where it lies is in the ADR since FR 0044 and stays as it is. The README's
paragraph "The tools stay current" and What's next, where it describes the nightly job, say that
the job waits while a project is busy and that a night it gave up is told. The review decides
this by reading the three documents against R1 to R4.

## Stop conditions

- The claim on the base is not what R1 reads (another path, another content, a state that is
  not the empty file): stop and name the difference. This FR does not change the claim.
- A reader of the report other than `parseToolsStatus` turns up that would drop a report with
  one more key at its top: stop and name it.
- The requirement "Telegram sends a message for the kinds a person acts on or waits for" on the
  base differs from R3 in more than the row `tools`, the last sentence of its paragraph and
  R3.6, or "The nightly job keeps Bun within its major" differs from R5 in more than its first
  sentence, R5.1 and R5.5: another FR changed it since, and R3 or R5 would undo that. Stop and
  name the difference.

## Owner checklist

- After the merge and the release: on each autonomous Mac, run `egon host install --yes` once in
  the checkout of each of its projects, after `egon update` there. The first brings the new job.
  A project that has not run install since FR 0044 gets its claim file from the same install,
  and counts as not busy until then, as today.

## Implementation notes

```metrics
duration_minutes: 35
fix_rounds: 1
tokens: 8896272
cost_usd: 8.59
session_seconds: 1478
stopped: 0
```

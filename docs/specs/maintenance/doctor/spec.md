# Doctor: what a run needs, checked and named

## Purpose

`egon doctor` checks this machine and this repository for what a run of egon needs, and says for
every finding how to go on. It is for the person who sets egon up or wonders why a run does not
start, for `/egon:setup`, which goes through the findings with the person, and for an autonomous
Mac, whose daemon is only loaded once doctor passes.

Without `--fix` doctor only reads: it never installs, logs in or changes a file. With `--fix` it
first repairs the few things in the checkout that keep `egon run` from running and need no
decision, and then checks as without it. Everything that needs a person's decision, a login, a
secret or GitHub stays a finding with its way on.

## Requirements

### Requirement: Every check has a level, and every finding a way on

Each check belongs to an area (`node`, `profile`, `base protection`, …) and has one of three
levels: `ok`, a warning or an error. An error is something a run cannot work with; a warning is
something a person may keep. Every error and warning says what was found, and carries a fix: a
command or a step for the person. A check that is `ok` may carry a hint on how to change what it
describes.

#### Scenario: Nothing set up

- **WHEN** the local settings name no Claude token and no channel, and git's exclude file lacks
  egon's entries
- **THEN** doctor reports an error for the token and warnings for the channel and the exclude
  entries, each with its fix

#### Scenario: A sound setup

- **WHEN** everything a run needs is there, and the project pins no release and the machine has
  no shortcut `egon`
- **THEN** doctor reports no error, and the missing pin and the missing shortcut as warnings with
  their fix

### Requirement: Doctor only reads

`egon doctor` without `--fix` changes nothing on the machine, in the repository or on GitHub. It
may run inside a session of egon. In an autonomous project it fetches origin first, so that its
checks read what GitHub has now. One thing it leaves behind, in an autonomous project with an
instance: the image `busybox` in the project's own Docker daemon, pulled without a login when
the daemon does not have it, for the one container that reads the VM; the container itself is
gone when it ends.

#### Scenario: A missing worktree, only named

- **WHEN** an FR in progress has no worktree and a person runs `egon doctor`
- **THEN** the error names the FR and `egon doctor --fix`, and the worktree is still missing

#### Scenario: The container is removed

- **WHEN** doctor asks the VM of an autonomous project with an instance
- **THEN** it runs Docker once for it, as the agent, with `run --rm`, no network and the VM's
  root read-only, and starts nothing else in the daemon

### Requirement: One check that cannot run does not hide the others

Where a check itself fails (a tool does not answer, GitHub refuses, a file does not parse), doctor
reports an error in that check's area with the first line of the failure, and where the failure
carries steps for the person, those steps as the fix. The other checks still run. Only outside a
git repository doctor stops after the checks of the machine, since nothing else can be read.

#### Scenario: The profile does not parse

- **WHEN** the profile on the base has an unknown key
- **THEN** doctor reports an error in `profile`, and still reports the machine, the plugin and the
  run state

### Requirement: The output puts what needs attention first

For a person, the first line is `egon doctor`, the repository's folder name, and the number of
errors and warnings. Where there are any, a block "Needs attention" lists the errors, then the
warnings, each with its fix. Then every check follows under the heading of its group ("This Mac",
"Repository", "GitHub", "Channels", "Sessions", "Autonomous", "Run state", and "Other" for the
rest), one mark per check: `✓`, `!` or `✗`. The sessions are a table. The last line repeats the
numbers. Lines are wrapped to the terminal's width, 100 columns at most, and coloured only in a
terminal without `NO_COLOR`. With errors, attended, a block "Your turn" follows that names
`/egon:setup`; the core's own doctor in an autonomous project prints no such block.
`egon doctor --json` prints the checks as data instead.

#### Scenario: An error among many checks

- **WHEN** one check is an error and the others are fine
- **THEN** the error and its fix stand under "Needs attention", before the groups
- **AND** the output ends with the block "Your turn", which names `/egon:setup`

#### Scenario: Only warnings

- **WHEN** there are warnings and no error
- **THEN** no block "Your turn" follows

### Requirement: Errors decide the exit code

`egon doctor` ends with exit 1 when at least one check is an error, and with 0 otherwise, however
many warnings there are; the same holds with `--fix` and `--json`.

#### Scenario: Warnings only

- **WHEN** doctor reports three warnings and no error
- **THEN** it ends with exit 0

### Requirement: The machine's tools are checked

Doctor checks that the machine has what the core calls: Node 22.18 or later, git 2.38 or later,
`gh` 2.97 or later and logged in to github.com, and a Claude Code that runs. Each missing or too
old tool is an error that names how to get it. In autonomous operation `gh` needs no login of its
own, since the core acts as the GitHub App. Attended, doctor also looks for the shortcut `egon`
on the PATH: a missing one and a copy older than this release's are warnings.

#### Scenario: An old gh

- **WHEN** `gh` is 2.96
- **THEN** doctor reports an error that names 2.97 and `brew upgrade gh`

#### Scenario: Not logged in, attended

- **WHEN** `gh` has no login for github.com and the operation is attended
- **THEN** doctor reports an error with `gh auth login`

#### Scenario: Autonomous

- **WHEN** the operation is autonomous and `gh` has no login
- **THEN** the check of `gh` is fine, and no check of the shortcut is made

### Requirement: The secrets are checked without being shown

Doctor checks that the local settings name a long-lived Claude token and that it can be read
where they say it is. No token is an error; so is one that the settings name and the Keychain
does not hold. From 14 days before the token expires doctor warns with the date, and after that
day it is an error. Where the Keychain still holds a token or a GitHub App's key and the local
settings do not name it (a fresh clone), the error names the lines to record instead of a new
secret. Where a secret lies in the login keychain and the keychain is locked and cannot ask to be
unlocked, as over SSH, that is an error with the command to unlock it; settings with every secret
in a file get no such check. No check prints a secret's value.

#### Scenario: No token

- **WHEN** the local settings name no Claude token and the Keychain holds none
- **THEN** doctor reports an error with `claude setup-token` and `egon secret claude-token`

#### Scenario: Settings lost, Keychain kept

- **WHEN** the Keychain holds a Claude token and the local settings do not name it
- **THEN** the error names `claude_token: keychain` and `claude_token_created` as the lines to
  record

#### Scenario: Expiring

- **WHEN** the token expires in 10 days
- **THEN** doctor warns with the number of days and the date

#### Scenario: Locked over SSH

- **WHEN** the token is in the login keychain, and the keychain is locked where nothing may ask
- **THEN** doctor reports an error with `security unlock-keychain`

### Requirement: The repository's setup is checked against the base

Doctor reads the profile from the base on origin and names its base, merge mode, identity and
language; a profile that cannot be read is an error. With the profile it checks:

- the folders for people's FRs, and the specs folder, keep their placeholder file on the base (a
  warning where one is missing);
- the specs on the base are readable, how many there are, and how many are not complete or have
  no purpose yet (a warning for one the core cannot read);
- the local settings, with the operation and the language;
- the author of the sessions' commits;
- `.egon/` and the local settings are ignored through git's exclude file (a warning);
- `CODEOWNERS` on the base covers the agent configuration (`.claude/`, `CLAUDE.md`, `AGENTS.md`,
  `.mcp.json`) at any depth (a warning naming what is not covered);
- no `apiKeyHelper` in the project settings, on the base or in the checkout (an error: it would
  outrank the token and bill the API).

#### Scenario: A rule at the root only

- **WHEN** `CODEOWNERS` names `/.claude/` and nothing for `.claude/` at any depth
- **THEN** doctor warns that `.claude/` is not covered

#### Scenario: A spec the core cannot read

- **WHEN** one spec on the base does not have the form the core reads
- **THEN** doctor warns, names the spec, and says an FR that names it stops until it is corrected

#### Scenario: An apiKeyHelper

- **WHEN** `.claude/settings.json` on the base has `apiKeyHelper`
- **THEN** doctor reports an error and says to remove it

### Requirement: The pinned release is checked against the running one

Doctor reads which release of egon the base pins. A project that pins none gets a warning. A pin
that does not name the running release is an error. egon enabled in the user scope of Claude Code
is an error, since it overrides every pin.

#### Scenario: Another pin

- **WHEN** the base pins `v0.1.10` and doctor runs as `0.1.5`
- **THEN** doctor reports an error that names both

#### Scenario: A user-scope install

- **WHEN** the user settings of Claude Code enable egon
- **THEN** doctor reports an error with `claude plugin disable egon --scope user`

### Requirement: The test stages and the project's tools are checked

Doctor says which test stages the profile names and with which commands, and checks what they
need:

- with the stage `local`, attended: which Docker endpoint the commands get, from the person's
  current Docker context;
- with the stage `local`, autonomous, and an instance in the profile: that launchd runs the
  service of egon's VM and that the project's own Docker daemon in it answers the agent (an
  error where one does not), that the VM mounts no file of the Mac (an error where it does), how
  much of the VM's disk is free now (a warning under a tenth; the last night's report with its
  age where the VM cannot be asked), and whether the last nightly prune failed for this project
  (a warning);
- with the stage `remote`: that every secret the profile names for `uat` is stored (an error per
  missing one, with the command that stores it);
- for a project with Bun's lockfile on the base: that `bun` is on the PATH (an error), and,
  attended, that the person's global Bun configuration holds no registry credential (a warning
  per line);
- for a project with local env files: that each can be read with the names the profile allows and
  is ignored by git (errors), and a warning for each cloud or registry credential the profile
  lets sessions use;
- attended, for a project that keeps a design: that the project's own Playwright and its browser
  are installed (a warning).

#### Scenario: A uat secret is not stored

- **WHEN** the profile names `TEST_PASSWORD` for `uat` on the stage `remote` and it is not stored
- **THEN** doctor reports an error that names `TEST_PASSWORD` and the command to store it

#### Scenario: No stages

- **WHEN** the profile names no test stage
- **THEN** doctor says so in one line, and checks no Docker

#### Scenario: An env file git does not ignore

- **WHEN** the profile names `.env` as a local env file and `.gitignore` does not cover it
- **THEN** doctor reports an error and says to add it through a pull request

### Requirement: GitHub is checked as far as egon acts there

Where egon acts as a GitHub App, doctor checks that the local settings name the app and its key,
that the key is the app's, that the app is installed on the repository, and that its token has
every permission egon needs; each gap is an error with its way on, and the key's fingerprint is
shown for comparison. Where the profile lets egon merge, doctor reads the protection of the base:

- a base without a required check is a warning, and egon then waits for a person to merge; with a
  merge mode chosen for an unprotected base the warning names the checks egon's own gate waits
  for instead;
- a base that requires a code owner's review and keeps approvals after a push is an error;
- review settings egon's identity cannot read are a warning.

On an unprotected base that egon merges on, doctor also checks the tokens of the workflows that
run a branch's code (the check `ci token`; its rules belong to the capability for merging on an
unprotected base). For every project doctor reads the log of one finished CI job on the base as
it would for a red check; a log it cannot read is a warning, never an error.

#### Scenario: Approvals survive a push

- **WHEN** the base requires a code owner's review and does not dismiss stale approvals
- **THEN** doctor reports an error that names the setting to turn on

#### Scenario: A missing permission

- **WHEN** the app's installation token lacks a permission egon needs
- **THEN** doctor reports an error that names the permission and where to add and accept it

#### Scenario: No run on the base yet

- **WHEN** the base has no finished GitHub Actions run
- **THEN** the check `ci logs` is fine and says there is no log to read

### Requirement: The channels to the person are checked

Doctor checks how a question or a stop reaches the person. Only the terminal is a warning
attended, and an error in autonomous operation, which needs a channel besides it. A channel
`command` in the local settings counts as none: egon has no adapter for it yet, and doctor warns
wherever the settings name it that egon does not send over it, with the channels that work as the
way on. For Telegram it checks that the token belongs to a bot, that someone's answers count,
that the bot has no webhook, and in a group that the bot is a plain member with privacy mode on
and the group is not public; each of these is an error. It warns where an autonomous project of
the same repository on the same Mac polls the same bot. For notifications on the Mac it reads
what macOS allows the notifier and warns where nothing would show, with the steps that make macOS
ask.

#### Scenario: Autonomous without a channel

- **WHEN** the operation is autonomous and the local settings name no channel
- **THEN** doctor reports an error

#### Scenario: Autonomous with the command channel alone

- **WHEN** the operation is autonomous and the local settings name `channels.command` and neither
  the local page nor Telegram
- **THEN** doctor reports the same error in `channels` as without any channel
- **AND** a warning in `channels` says that egon does not send over `channels.command` yet

#### Scenario: The command channel beside one that works

- **WHEN** the local settings name `channels.local` and `channels.command`
- **THEN** the local settings load without an error, and doctor reports a warning in `channels`
  that egon does not send over `channels.command` yet, whose fix names `channels.local` and
  `channels.telegram`
- **AND** no error in `channels`

#### Scenario: No command channel

- **WHEN** the local settings name `channels.local` and no `channels.command`
- **THEN** no check in `channels` mentions `channels.command`

#### Scenario: A webhook

- **WHEN** the Telegram bot has a webhook
- **THEN** doctor reports an error and says to delete it

#### Scenario: macOS never asked

- **WHEN** macOS has never asked for the notifier's permission
- **THEN** doctor warns that nothing shows, with the commands that make macOS ask

### Requirement: Doctor describes who runs with which model

Doctor shows, as a table, which model and effort the sessions `pick`, `build` and `review` run
with, and for every FR in `ready/` what it is built with and whether that comes from the profile
or from the FR. An FR that asks for a model or effort the profile does not allow is a warning:
egon does not take it. A review model weaker than the strongest build model gets a hint. Doctor
also says where sessions compact their context, and warns when a session of a past run loaded
more than egon and Claude Code's built-ins.

#### Scenario: A choice the profile does not allow

- **WHEN** an FR in `ready/` asks for a build model outside the profile's limit
- **THEN** doctor warns, names the FR and the limit, and says egon does not take it

### Requirement: The instance and its reservations are checked

Doctor names the instance this checkout is and which FRs its run takes by itself. It warns about
a branch on origin that is reserved under this instance's name while no run state for the FR is
here, and about a reservation of another instance that is older than 24 hours, whose FR is not
done and has no open pull request. Another instance's reservation that is not left behind is no
finding. Where GitHub cannot be asked, doctor warns that it could not ask.

#### Scenario: A reservation elsewhere

- **WHEN** `fr/0015` on origin was reserved by another instance an hour ago
- **THEN** doctor has no finding for it

### Requirement: Autonomous operation is checked from both sides

In an autonomous project doctor checks, by trying as the agent, that the agent can write to its
work folder and can read none of the core's secret files (errors), and that the agent's commands
run in its own launchd domain: a Mac without the wrapper for it is a warning, a wrong domain or a
name the wrapper does not keep an error. `egon doctor --autonomous`, run by a person in their
checkout without sudo, adds what `egon host install` needs on this Mac and where this
repository's autonomous project stands: not set up yet, set up without a loaded daemon, stopped,
or running.

#### Scenario: The agent can read a secret

- **WHEN** the agent user can read a secret file of the core's
- **THEN** doctor reports an error that names the file

#### Scenario: Stopped

- **WHEN** a person runs `egon doctor --autonomous` and the project's daemon was stopped with
  `egon host stop`
- **THEN** doctor warns that it does not run, with `egon host start <project>`

### Requirement: The run state is checked

Doctor reports a halted queue and every FR that is `Failed` as warnings, each with `egon resume`
as the way on once the cause is fixed, and names who holds the run's lock. For every FR that is
`running`, `waiting_input` or `waiting_approval` it checks that the FR's worktree exists, that
git lists it, and that it is on `fr/<id>`; otherwise that is an error naming the FR, with
`egon doctor --fix` as the fix where `--fix` can repair it. An FR that is merged with a green
`post_merge` and whose worktree is already gone is no error: the next run finishes it. Doctor
warns when `egon cleanup` would remove something, and about files of this checkout that a merged
pull request of egon's proposed (drafts, specs, files of the design) and that still lie here.

#### Scenario: A halt and a Failed FR

- **WHEN** the queue is halted and FR 0003 is `Failed`
- **THEN** doctor has a warning for each, with `egon resume` and `egon resume 0003`

#### Scenario: Cut off in finish

- **WHEN** an FR is merged, `post_merge` is green, and its worktree is gone
- **THEN** doctor reports no error and says the next run finishes it

#### Scenario: A worktree on another branch

- **WHEN** the worktree of an FR in progress is on another branch than `fr/<id>`
- **THEN** doctor reports an error and says that a person needs to look, and that `--fix` does not
  change it

### Requirement: A real session on request

`egon doctor --live` also starts one small real session, as egon's sessions run, when a Claude
token and a profile are there. A session that does not run is an error; one that loaded more than
egon and Claude Code's built-ins is a warning. Without `--live` no session is started and no
tokens are spent.

#### Scenario: The token is refused

- **WHEN** `egon doctor --live` runs and the session fails
- **THEN** doctor reports an error in `live session` that says to check the token and the login

### Requirement: --fix recreates the missing worktree of an FR in progress

`egon doctor --fix` recreates the missing worktree of every FR that is `running`, `waiting_input`
or `waiting_approval`, at the path its run state names and on `fr/<id>`: from the local branch,
or, where only origin has the branch, from origin's, creating the local branch at that commit. A
folder in the way that git does not list is removed first only when it holds nothing but macOS's
own files.

It takes origin's branch only where the run state shows no work of the FR that this branch
cannot be shown to hold. The run state shows work in two ways. It names commits: the FR's tests
commit, the commits the FR was last verified, finalized and reviewed on, and, for an FR built in
a person's conversation, the commit of the hand-over it records. And it records a build session
of the FR that ended after the FR was last verified, or that ended at all where the FR never
was: what such a session committed, no commit in the run state names. Origin's branch is taken
where it contains every one of those commits and no such session ended. An FR whose run state
shows no work, one that is only reserved or whose first build has not ended, is recreated from
origin's branch as it is.

Not repaired, and left as an error with the reason: a folder in the way with files of its own,
an FR with no branch here or on origin, a worktree on the wrong branch, and an FR whose local
branch is gone while its run state shows work that origin's branch cannot be shown to hold. For
the last, the reason says what that work is: a commit origin's branch lacks, by its first seven
characters, or else a build session that ended since the last verify. Where an FR is left without a
branch to recreate its worktree from, and a local branch `fr/<id>-blocked-<n>` descends from the
reservation the run state names and contains every commit it names, the reason names that
branch, the one with the highest number, as where the FR's work may be, and the fix names the
way on with it: `git branch -m fr/<id>-blocked-<n> fr/<id>`, then `egon doctor --fix`. In each
of these cases the fix says that a person decides which branch holds the FR's work. `--fix`
itself never renames a branch. `egon doctor` without `--fix` reports the same reason and the
same fix, and says of no worktree that `--fix` recreates it where `--fix` would not.

#### Scenario: From the local branch

- **WHEN** FR 0001 is `waiting_approval`, its worktree is gone and `fr/0001` exists locally
- **THEN** after `egon doctor --fix` git lists the worktree on `fr/0001`, and the checks report no
  error for FR 0001

#### Scenario: Only origin has the branch

- **WHEN** the local branch is gone too, origin has `fr/0001`, and the run state shows no work
  of the FR: it names no commit, and no build session ended
- **THEN** `--fix` creates `fr/0001` at origin's commit and the worktree on it

#### Scenario: A folder with a file of its own in the way

- **WHEN** a folder with `notes.txt` lies at the worktree's path
- **THEN** nothing changes, and the error names `notes.txt`

#### Scenario: No branch anywhere

- **WHEN** neither a local `fr/0001` nor origin's exists
- **THEN** nothing changes, and the error stays with the reason

#### Scenario: Origin's branch holds the work

- **WHEN** the local branch is gone, the run state names a reviewed commit that origin's
  `fr/0001` contains, and the last build session ended before the FR was last verified
- **THEN** `--fix` creates `fr/0001` at origin's commit and the worktree on it

#### Scenario: Origin has the reservation alone, and the work is on a kept branch

- **WHEN** the run state of FR 0001 names its reservation and a finalized commit, the local
  `fr/0001` is gone, origin's `fr/0001` is at the reservation commit, and `fr/0001-blocked-1`
  descends from the reservation and contains the finalized commit
- **THEN** `egon doctor --fix` creates neither a branch nor a worktree, and prints a line
  `not fixed: FR 0001: …` that names the first seven characters of the finalized commit and
  `fr/0001-blocked-1`
- **AND** the checks after it report an error for FR 0001 whose fix names
  `git branch -m fr/0001-blocked-1 fr/0001`, and the branch `fr/0001-blocked-1` is still there
- **AND** `egon doctor` without `--fix` reports the same error and nowhere says that `--fix`
  recreates the worktree

#### Scenario: Built, and never verified

- **WHEN** the run state of FR 0001 names its reservation and none of the commits, a build
  session of the FR has ended, the local `fr/0001` is gone, origin's `fr/0001` is at the
  reservation commit, and `fr/0001-blocked-1` descends from the reservation
- **THEN** `--fix` creates neither a branch nor a worktree, and the line `not fixed: FR 0001: …`
  says that a build session ended without a verify after it, and names `fr/0001-blocked-1`

#### Scenario: A fix round after the push

- **WHEN** the run state names a reviewed commit that origin's `fr/0001` contains, a build
  session of the FR ended after the FR was last verified, and the local `fr/0001` is gone
- **THEN** `--fix` creates neither a branch nor a worktree, and the reason says that a build
  session ended since the last verify

#### Scenario: A kept branch of an earlier try

- **WHEN** the run state of FR 0001 names its reservation, a build session of the FR has ended,
  the local `fr/0001` is gone, origin's `fr/0001` is at the reservation commit, and a branch
  `fr/0001-blocked-1` exists that does not descend from that reservation
- **THEN** `--fix` creates neither a branch nor a worktree, the reason names no branch
  `fr/0001-blocked-<n>`, and the fix says that a person decides

#### Scenario: A hand-over that origin lacks

- **WHEN** FR 0001 is built in a person's conversation, its run state records a hand-over at a
  commit that origin's `fr/0001` does not contain, and the local `fr/0001` is gone
- **THEN** `--fix` creates neither a branch nor a worktree, and the reason names the first seven
  characters of that commit

### Requirement: --fix puts the checkout's local leftovers right

`egon doctor --fix` also:

- appends the missing entries `.egon/` and the local settings' path to git's exclude file, each
  once; a second `--fix` appends nothing;
- puts back what a merged pull request of egon's proposed from this checkout, as long as the file
  is unchanged since: a draft the checkout's commit does not have is removed, and a spec, a file
  of the design or an FR edited where it lies goes back to the committed version, so that
  `git pull` brings the merged one. A file changed since stays, and stays a warning.

#### Scenario: The exclude entries

- **WHEN** git's exclude file has neither entry
- **THEN** `--fix` appends both, and a second `--fix` leaves the file byte for byte the same

#### Scenario: A draft the base has now

- **WHEN** a draft that `egon ready` proposed lies unchanged in the checkout and its pull request
  is merged
- **THEN** `--fix` removes it and says so

### Requirement: --fix says what it did, then checks again

Before the checks, `egon doctor --fix` prints one line per repair: `fixed: …` for each one made
and `not fixed: …` with the reason for each it could not make, or `Nothing to repair.`. The
checks that follow show the state after the repairs. With `--json` the output holds the repairs
and the checks.

#### Scenario: One repair

- **WHEN** `--fix` recreates the worktree of FR 0001
- **THEN** the output starts with `fixed: FR 0001: …`, and the checks follow

### Requirement: --fix is a person's, and never beside a run

`egon doctor --fix` is refused inside a session of egon, and while another living process holds
the run's lock; it holds the lock while it repairs. A refused `--fix` changes nothing.

#### Scenario: Inside a session

- **WHEN** a session runs `egon doctor --fix`
- **THEN** it is refused, while `egon doctor` without `--fix` still runs there

#### Scenario: A run holds the lock

- **WHEN** a living process holds the run's lock
- **THEN** `egon doctor --fix` is refused and changes nothing

### Requirement: --fix decides nothing for a person

`egon doctor --fix` never lifts a halt or a `Failed` FR, never installs a tool, logs in, stores a
secret or changes a permission, never touches GitHub, the profile or the agent configuration, and
never deletes work: what finished FRs left behind is `egon cleanup`'s, which doctor only names.
All of these stay findings after `--fix`.

#### Scenario: A halt and a Failed FR

- **WHEN** the queue is halted, an FR is `Failed`, and a person runs `egon doctor --fix`
- **THEN** both are in the run state as before and are still reported

#### Scenario: Leftovers

- **WHEN** `egon cleanup` would remove a folder
- **THEN** the folder still exists after `egon doctor --fix`, and the warning stays

### Requirement: A missing worktree is reported with the repair that exists

A command that needs the worktree of an FR and finds none ends with an error that says so. For
an FR in progress the error names `egon doctor --fix` only where `--fix` would recreate the
worktree, by the rule it goes by; where it would not, the error names `egon doctor`, which
reports why and how to go on. For an FR that is not in progress the error names neither.

#### Scenario: The repair exists

- **WHEN** the worktree of FR 0001, which waits for an approval, is gone, its local branch
  `fr/0001` is there, and `egon run` starts
- **THEN** the run ends with "FR 0001 has no worktree at …" and a step that names
  `egon doctor --fix`

#### Scenario: The repair does not exist

- **WHEN** the worktree and the local branch of FR 0001, which is in progress, are gone, the run
  state names a finalized commit, origin's `fr/0001` is at the reservation commit, and
  `egon run` starts
- **THEN** the run ends with "FR 0001 has no worktree at …" and a step that names `egon doctor`,
  and the error nowhere names `egon doctor --fix`

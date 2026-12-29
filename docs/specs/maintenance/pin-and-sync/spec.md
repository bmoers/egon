# The pinned release, and a checkout that follows the base

## Purpose

A project pins one release of egon: a release tag in `.claude/settings.json` on its base branch.
Every clone of the project is meant to run exactly that release. This capability keeps the
clones there: `egon update` installs the pinned release in a clone and proposes a newer one as a
pull request, `egon run`, `egon sync` and the skills refuse to work as a release the base does
not pin, and the daemon of an autonomous Mac installs a raised pin itself.

`egon sync` also brings a person's checkout to the base after a merge, so that nobody has to know
the order of the steps: it puts back the files that egon's merged pull requests proposed from
this checkout and fast-forwards. Raising the pin is the one change to the agent configuration
that egon proposes; a person starts it and a code owner merges it, never egon.

## Requirements

### Requirement: The pin is a release tag on the base

The pin is read from the base on origin, never from the checkout: the entry of the marketplace
`egon` in `.claude/settings.json`, with the GitHub repository it comes from and its `ref`. A
release tag has the form `vX.Y.Z`, and releases are compared as numbers. `egon update` refuses a
base that pins no egon, and a pin that is not a release tag.

#### Scenario: Compared as numbers

- **WHEN** the tags are `v0.1.5`, `v0.1.9` and `v0.1.10`
- **THEN** the newest release is `v0.1.10`

#### Scenario: No pin

- **WHEN** `.claude/settings.json` on the base declares no egon marketplace
- **THEN** `egon update` refuses and says to pin one first, as the README says under
  Installation

#### Scenario: A pin that is a branch

- **WHEN** the base pins `main`
- **THEN** `egon update` refuses and says the pin is not a release tag

### Requirement: egon update shows where the clone stands

`egon update` fetches origin and prints first three lines with their values aligned: `installed:`
with the release Claude Code installed for this clone, or `none`; `pinned on <base>:` with the
pin; `newest release:` with the newest release tag of the repository the pin names. Releases
carry the `v`.

#### Scenario: Behind the newest release

- **WHEN** the clone runs 0.1.5, `main` pins `v0.1.5`, and the newest tag is `v0.1.10`
- **THEN** the output starts with `installed:       v0.1.5`, `pinned on main:  v0.1.5` and
  `newest release:  v0.1.10`

### Requirement: egon update installs the release the base pins

When the base pins a release this clone does not run, `egon update` installs it with Claude
Code's own commands and then checks that Claude Code records that release for this clone; if it
does not, the command fails and names `claude plugin list`. It says
`Installed egon <tag> in this clone.` It never installs a release newer than the pin. Where the
install only re-sorted or re-wrote the pin in the checkout's `.claude/settings.json`, the
committed file goes back, so that no local change keeps `git pull` from bringing the pin; any
other change Claude Code made to that file is left and named.

#### Scenario: After the pin was raised

- **WHEN** a code owner merged the pull request that raises the pin to `v0.1.10`, and a person
  runs `egon update` in a clone that runs 0.1.5
- **THEN** the output says `Installed egon v0.1.10 in this clone.`, and the clone runs 0.1.10

#### Scenario: A fresh clone without the app's settings

- **WHEN** the profile wants the GitHub App, this clone's local settings name none yet, and a
  release newer than the pin exists
- **THEN** `egon update` installs the pinned release through the person's own GitHub login, opens
  no pull request, and says the newer release is available and that the app's settings are needed
  to propose it

#### Scenario: A newer profile

- **WHEN** the profile on the base has a key this release does not know
- **THEN** `egon update` says what it could not read, reads only the base and the identity from
  the profile, and goes on to install the pinned release

### Requirement: After installing, the checkout follows the base where that is safe

After `egon update` installed a release whose pin the checkout does not have yet, the checkout
follows the base by itself when it is on the base branch, has no uncommitted change to a tracked
file, and a fast-forward is possible. Otherwise it stays, and the output says why and that
`git pull` brings the pin.

#### Scenario: Follows

- **WHEN** the checkout is on `main`, clean, and one commit behind the merged pin
- **THEN** after `egon update` the checkout is at `origin/main`, and no step asks for `git pull`

#### Scenario: Uncommitted changes

- **WHEN** the checkout has an uncommitted change to a tracked file
- **THEN** it stays where it was, and the output names
  `the checkout has uncommitted changes` and `git pull`

### Requirement: egon update proposes a newer release as a pull request that changes only the pin

When a release newer than the pin exists, `egon update` opens a pull request
`chore: pin egon <tag>` from the branch `chore/pin-egon-<tag>` that changes the `ref` of the egon
marketplace in `.claude/settings.json` and nothing else, byte for byte, with a link to what
changed between the two releases. It says `Opened <url> (pin <old> → <new>).` Where a pull
request for that tag is open already, it opens no second one and says
`The PR for <tag> is open: <url>`. Where the pin cannot be raised by changing that one place
alone, it fails and says to raise the pin by hand in a pull request. egon never merges a pin
pull request: `.claude/` belongs to a code owner. It leaves no worktree or local branch behind.

#### Scenario: Opened

- **WHEN** `main` pins `v0.1.5` and `v0.1.10` is out
- **THEN** a pull request `chore: pin egon v0.1.10` exists whose only change is the `ref`, and the
  output says `Opened <url> (pin v0.1.5 → v0.1.10).`

#### Scenario: Open already

- **WHEN** `egon update` runs again before the merge
- **THEN** there is still one pull request, and the output says
  `The PR for v0.1.10 is open: <url>`

### Requirement: A pin pull request that is superseded is closed

When `egon update` proposes a release, it closes egon's own open pin pull requests for older
releases, each with a comment that names the new pull request, and deletes their branches. When
the pin is already the newest release, it closes egon's open pin pull requests for that release
or older ones as superseded, with a comment that says the base pins it already. Each is named in
the output as `Closed <url> (pin <tag>): superseded.`

#### Scenario: A newer release comes out

- **WHEN** a pin pull request for `v0.1.10` is open and `v0.1.12` is released
- **THEN** `egon update` opens one for `v0.1.12`, closes the one for `v0.1.10` with a comment that
  names the new one, and deletes its branch

#### Scenario: The pin was raised another way

- **WHEN** the base pins `v0.1.10` by another commit and egon's pull request for `v0.1.10` is
  still open
- **THEN** `egon update` closes it with `Superseded: main pins v0.1.10 already.`

### Requirement: egon update names every step left for the person

After what it did, `egon update` ends with a block "Your turn" that holds every step left for the
person, each with the command to copy, and has no such block when nothing is left:

- after opening or naming the pin pull request: merge it on GitHub, then `egon update` installs
  the release here (for the core's clone of an autonomous project: `egon host do update`);
- after installing, where the checkout could not follow the base: `git pull`, with why it stayed;
- after installing, for every other clone on this machine whose folder still exists and whose
  installed egon is another release: `egon update` there, with the release it runs;
- where this Mac runs the repository autonomously and was set up for an older release than the
  one installed here needs: `egon host install --yes`.

When the clone runs the pin and the pin is the newest release, the output says
`egon <tag> is installed and the newest release.` Where the installed release brings a newer
shortcut `egon` than the one on the PATH, `egon update` renews the shortcut and says so; it never
replaces a shortcut with an older one.

#### Scenario: Another clone on the machine

- **WHEN** `egon update` installed `v0.1.10`, and another clone on this machine runs 0.0.1
- **THEN** the block names that clone's folder, `v0.0.1`, and `egon update` there
- **AND** a clone whose folder no longer exists is not named

#### Scenario: Up to date

- **WHEN** the clone runs the pin and no newer release exists
- **THEN** the output ends with `egon v0.1.10 is installed and the newest release.` and has no
  block "Your turn"

### Requirement: egon update is a person's command

`egon update` is refused inside a session of egon, and it holds the run's lock: it does not run
beside a run, and no run starts beside it.

#### Scenario: Inside a session

- **WHEN** a session of egon runs `egon update`
- **THEN** it is refused, and nothing is installed or proposed

### Requirement: A run refuses a release the base does not pin

`egon run`, started from an installed release, compares that release with the base's pin at its
start and at every look while it watches. Where the base pins another release tag, an attended
run ends as refused with `<base> pins egon <pinned>; this run is egon <running>`, tells the
person over the channels with `egon update, then egon run` as the way on, and takes no FR. A
profile on the base that this release cannot read does not get in the way of the comparison: it
is an error only when the pin is this release's own. A run from a working tree, as someone
developing egon starts it, compares nothing, and neither does a run against a pin that is not a
release tag.

#### Scenario: At the start

- **WHEN** `main` pins `v0.1.10` and `egon run` is the installed release 0.1.5
- **THEN** the run ends as refused, the message says
  `main pins egon v0.1.10; this run is egon v0.1.5`, and no FR is reserved

#### Scenario: While watching

- **WHEN** a run finds nothing to do, the pin is raised on the base, and the run looks again
- **THEN** it ends as refused at that look

#### Scenario: From a working tree

- **WHEN** egon runs from a working tree and the base pins another release
- **THEN** the run goes on as without a pin

### Requirement: An autonomous daemon follows the pin itself

Where an autonomous run finds that the base pins another release, it installs exactly that
release in its own clone, never a newer one, and opens no pull request. It then tells the person
over the channels that egon follows the pin, with the new and the old release, and ends; the
Mac's service manager starts the daemon again as the new release. It installs only from the
GitHub repository this daemon's egon was registered from: a pin that names another repository,
or something that is not a repository as `owner/name`, is not installed, and a person installs it
with `egon host do update`. Where the install fails, or the pinned release is installed already
while the old one still runs, the run tells the person that the pin requires the release and why
it is not running, takes no FR, and looks again later.

#### Scenario: A person merged the pin pull request

- **WHEN** the daemon runs 0.1.5, a person merged the pin to `v0.1.7`, and `v0.1.10` is out too
- **THEN** the daemon installs `v0.1.7`, opens no pull request, says so over the channels, and
  ends

#### Scenario: Another source

- **WHEN** the pin names a repository other than the one this daemon's egon came from
- **THEN** nothing is installed, and the notice names `egon host do update`

#### Scenario: Installed, but the old one runs

- **WHEN** the pinned release is installed already and the run is still the old release
- **THEN** the run does not end to be started again: it tells the person that the release is
  installed while the old one still runs, takes no FR, and looks again later

### Requirement: egon sync refuses while the base pins another release

`egon sync`, started from an installed release, fetches origin and compares that release with
the base's pin before it changes anything. Where the base pins another release tag, it ends with
exit 1 and says `<base> pins egon <pinned>, and this clone runs egon <running>: egon sync and the
skills stop until it runs the pinned release`, with two steps: `egon update`, then a new Claude
Code session, since a running session keeps the release it started with. Nothing in the checkout
changes: no file is put back and the branch stays at its commit. As for a run, a working tree
and a pin that is no release tag are not compared, and a profile this release cannot read is
refused for the pin first, and as a profile error only under its own pin.

#### Scenario: Another pin

- **WHEN** the installed release is `v0.45.2` and `origin/main` pins `v0.45.3`
- **THEN** `egon sync` ends with exit 1, names `main`, `v0.45.3`, `v0.45.2`, `egon update` and a
  new session, and the checkout is as before

#### Scenario: A pin that is no release tag

- **WHEN** `origin/main` pins a branch or a commit
- **THEN** `egon sync` does not compare and goes on

#### Scenario: A newer profile and another pin

- **WHEN** the profile on `origin/main` has a key the installed release does not know, and the pin
  names another release
- **THEN** `egon sync` refuses for the pin, not with a profile error

#### Scenario: A newer profile under the same pin

- **WHEN** the profile has such a key and the pin names the installed release
- **THEN** `egon sync` ends with the profile error

### Requirement: egon sync puts back what egon's merged pull requests proposed from this checkout

Files that egon proposed from this checkout in a pull request and that stay in it until the merge
(a blocked FR edited where it lies, a spec, files of the design, a draft a person had egon put
back) would then keep `git pull` from bringing the merged version. Once the base has them, `egon
sync` puts each unchanged file back to what this checkout's commit has: a file the commit does not
have is removed, any other goes back to its committed version. It says so in a line per file, and
in one line for all files of the design. A file the person changed since stays as it is. A draft
that `egon ready` put aside is settled by the rules of `project/drafts`.

#### Scenario: A merged design

- **WHEN** egon proposed seven files of the design from this checkout and their pull request is
  merged
- **THEN** `egon sync` says it put back this checkout's committed version of 7 file(s) of the
  design, and the checkout then holds the merged files with nothing left to commit

#### Scenario: Changed since

- **WHEN** a person changed a proposed spec after egon proposed it, and the earlier version is
  merged
- **THEN** `egon sync` leaves the file, and says one file changed here and that `egon doctor`
  names it

### Requirement: egon sync follows the base only by a fast-forward

After putting files back, `egon sync` brings the checkout to `origin/<base>` when the checkout is
on the base branch, has no uncommitted change to a tracked file, and a fast-forward is possible.
It then says `this checkout is at origin/<base>`, with the number of commits brought in when
there are any. Otherwise the checkout stays, and `egon sync` says why and that it never merges,
rebases or overwrites the person's changes; it still ends with exit 0.

#### Scenario: Behind the base

- **WHEN** the checkout is on `main`, clean, and one commit behind
- **THEN** `egon sync` says `this checkout is at origin/main now: 1 commit(s) brought in`

#### Scenario: On another branch

- **WHEN** the checkout is on `my-work`
- **THEN** `egon sync` says the checkout stays where it is because it is on `my-work`, not on
  `main`, and changes no branch

### Requirement: egon sync says what still waits

At its end `egon sync` says, each in one line and only where there is something: how many files
of this checkout wait in pull requests egon opened and stay until those are merged; how many were
proposed in pull requests whose branch is gone, which `egon doctor` names with what to do; and
how many changed here since egon proposed them, which are the person's. A draft put aside whose
pull request is open is not among them: nothing of it is in the checkout, and nothing is to do.

#### Scenario: A pull request not merged yet

- **WHEN** egon proposed a spec from this checkout and its pull request is open
- **THEN** `egon sync` says one file waits in a pull request egon opened, and leaves it

#### Scenario: A draft put aside

- **WHEN** the only pull request that waits is that of a draft put aside
- **THEN** `egon sync` says nothing of it

### Requirement: egon sync is a person's command

`egon sync` is refused inside a session that egon's run started, like every command that writes.

#### Scenario: Inside a session

- **WHEN** a session of egon's run calls `egon sync`
- **THEN** it is refused, and the checkout is as before

### Requirement: The skills start with egon sync and stop where it refuses the pin

The skills a person uses in a conversation to write an FR, to move FRs to `ready/`, to make the
design, to write specs and to build an FR in the conversation (`/egon:new`, `/egon:ready`,
`/egon:design`, `/egon:specs`, `/egon:implement`) each run `egon sync` first. Where it refuses
because the base pins another release, the skill tells the person so in a sentence, gives
`egon update` and then a new Claude Code session as the way on, and stops: it writes, commits and
opens nothing. Where `egon sync` only says that the checkout stays where it is, the skill tells
the person why and goes on, unless that keeps the work from the base, and then asks.

#### Scenario: Another pin

- **WHEN** the clone runs the release before the one the base pins, and a person starts
  `/egon:new`
- **THEN** the skill stops at its first step and names `egon update` and a new session

#### Scenario: The checkout stays

- **WHEN** `egon sync` says the checkout is on another branch
- **THEN** the skill tells the person why and goes on

### Requirement: Doctor names a pin that is not the running release

`egon doctor` reports an error while the base's pin does not name the release doctor runs as,
and a warning for a project that pins no release.

#### Scenario: After a merged pin pull request

- **WHEN** the base pins `v0.1.10` and the clone still runs 0.1.5
- **THEN** `egon doctor` reports an error that names both

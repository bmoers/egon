# Reservation of an FR

## Purpose

Several instances of egon work on one repository: two people, or a person and an autonomous
Mac. The reservation makes sure that each FR is built by one instance only, says who holds it
and since when, and keeps every instance away from an FR that is not its own.

An instance is one checkout with its run state. The reservation is the branch `fr/<id>` on
origin: as long as it exists, the FR is reserved. Nothing is taken over by a time limit: a
reservation nobody works on any more is named to the people who can free it, and a person
decides.

## Requirements

### Requirement: An instance has a name

Every checkout that runs egon has a name. The local settings may set it as `instance`: letters,
digits, `.`, `_` and `-`, at most 39 characters, starting with a letter or a digit. Without the
setting the name is `autonomous` in autonomous operation, and attended the GitHub login of the
person's own `gh` login, also where egon acts as a GitHub App. The name is for people: no rule
depends on it. `egon doctor` shows it.

#### Scenario: The default, attended

- **WHEN** the local settings name no instance and `gh` answers the login `mona`
- **THEN** the instance is `mona`

#### Scenario: The default, autonomous

- **WHEN** the operation is autonomous and the local settings name no instance
- **THEN** the instance is `autonomous`
- **AND** GitHub is not asked for a login

#### Scenario: A name that is not one

- **WHEN** the local settings say `instance: "a b"`, or a name of 40 characters
- **THEN** reading the local settings fails and names the key

#### Scenario: One name per run

- **WHEN** a run reserves two FRs one after the other
- **THEN** GitHub was asked once who the person is

### Requirement: Without a name nothing is reserved

Attended, without `instance` and without a `gh` login, egon reserves nothing. `egon run`,
`egon implement start` and `egon doctor` say so and name both ways out: logging in to GitHub, or
setting `instance`. For `egon run` this is a refusal, not an unexpected end: no notice goes to
the channels and no last failure is recorded. A GitHub that cannot be reached is not a missing
login: the error says that GitHub could not be asked, with GitHub's or `gh`'s words.

#### Scenario: Not logged in

- **WHEN** attended, the local settings name no instance, and `gh` has no login
- **THEN** `egon run` ends as refused, with `gh auth login` and `instance` named
- **AND** the channels got no notice, and `egon status` names no last failure

#### Scenario: GitHub out of reach

- **WHEN** the question for the person's login gets no answer, or reaches its time limit
- **THEN** the error says that GitHub could not be asked who the person is, and speaks of no
  missing login

#### Scenario: The queue is shown whatever the name

- **WHEN** the name cannot be had (no login, local settings that do not parse, GitHub out of
  reach)
- **THEN** `egon next` shows the queue, lists every FR branch that is not open here as reserved
  elsewhere, says in one line why, and ends without an error

### Requirement: The reservation is a commit that names its instance

To reserve an FR, egon creates a commit on GitHub with the base commit as its only parent and
the base's files unchanged, whose message is `chore(fr): reserve <id>` with the trailer
`Egon-Instance: <name>`, and then the branch `fr/<id>` at that commit. Only GitHub's
confirmation that the branch was created is the reservation; any other answer means the FR is
taken. The run state keeps the commit, the instance's name and the commit's date, and the FR's
work starts at that commit. A reservation made in a conversation (`egon implement start`) is
the same.

#### Scenario: Reserved

- **WHEN** an FR is reserved
- **THEN** `fr/<id>` on origin is one commit ahead of the base with no file changed, and its
  message has the trailer with the instance's name
- **AND** the FR's working copy starts at that commit, and the run state names it

#### Scenario: Taken

- **WHEN** GitHub refuses to create the branch because it exists
- **THEN** the FR is not reserved here, and no run state, working copy or branch of it is left
  here

#### Scenario: The commit is refused

- **WHEN** GitHub does not create the commit
- **THEN** reserving fails, no branch is asked for, and nothing is reserved

#### Scenario: The commit cannot be fetched

- **WHEN** the branch was created and three tries to fetch its commit fail
- **THEN** egon deletes the branch it made, fails, and leaves no run state, working copy or
  branch here
- **AND** where the branch cannot be deleted either, the failure names it for a person to remove

### Requirement: The reservation is not the branch's work

Where the oldest commit of an FR branch has a reservation's form (one parent, that parent's
files, a reservation's message for this FR), the checks of the branch's commits leave it out:
the tests commit is the first after it, and a branch with the reservation alone has no commits.
It is recognised by its form, whoever made it. The reservation never reaches the base. A branch
without such a commit is judged as a whole.

#### Scenario: Tests first

- **WHEN** the branch is the reservation, a `test` commit and a `feat` commit
- **THEN** `egon verify` finds no problem with the commits, and the tests commit is the `test`
  one

#### Scenario: Only the reservation

- **WHEN** a build session committed nothing
- **THEN** `egon verify` says the branch has no commits

#### Scenario: A session that rewrites the reservation

- **WHEN** the branch's oldest commit is no longer the reservation the run state names
- **THEN** `egon verify` reports a rewritten history

### Requirement: An instance works only on its own reservation

An instance knows its own reservation by the commit in its run state. Before every push of
`fr/<id>`, and whenever a run or `egon implement finish` looks at an FR of its own that has no
merged pull request and no blocking state, egon asks origin for the branch. A branch that is
gone, or one that does not contain this instance's reservation, makes the FR `Failed`: nothing
is pushed, no branch is created, the FR's commits stay on the local branch, and the message says
which of the two it is and, where the branch has a reservation commit, whose it is and since
when. For an FR reserved by a release from before the reservation commit, the base commit of its
run state stands in for the reservation, and a reservation commit on its branch is someone
else's.

#### Scenario: The branch is gone

- **WHEN** `fr/<id>` was deleted on origin while the FR was in work
- **THEN** the FR is `Failed`, no branch is created on origin, and the local commits exist

#### Scenario: Reserved again by someone else

- **WHEN** `fr/<id>` was deleted and reserved again by another instance on the same base commit
- **THEN** the FR is `Failed` before any push, and the message names the other instance and the
  date of its reservation

#### Scenario: Its own

- **WHEN** `fr/<id>` on origin is this instance's reservation or descends from it
- **THEN** the push goes on

#### Scenario: Merged, the branch removed by GitHub

- **WHEN** the FR's pull request is merged and GitHub removed the branch
- **THEN** the run goes on with what follows the merge, without this check

#### Scenario: Reserved by an earlier release

- **WHEN** the run state names no reservation and `fr/<id>` on origin descends from its base
  commit without a reservation commit
- **THEN** the push goes on

### Requirement: Letting an FR go removes only the instance's own branch

Where egon lets an FR go (the end of a block, a release, the finish after a merge), it deletes
`fr/<id>` on origin only while the branch is this instance's own. `egon resume <id> --rebuild`
lets an FR go whose branch is gone or someone else's: the run state is moved aside, the FR's
commits stay on a kept local branch `fr/<id>-blocked-<n>`, and a branch that is someone else's
stays where it is. An FR built in a conversation is let go by `egon implement cancel <id>`. The
notice, `egon status` and the local page name the command that fits the FR.

#### Scenario: Letting go of an FR someone else reserved again

- **WHEN** an FR is `Failed` because another instance reserved it again, and a person runs
  `egon resume <id> --rebuild`
- **THEN** the FR is released here, its commits are on `fr/<id>-blocked-<n>`, and the other
  instance's `fr/<id>` on origin is as it was

### Requirement: A block keeps the reservation until it is merged

An FR that egon blocks stays reserved while its blocking pull request is open: `fr/<id>` stays
on origin, so no other instance takes the FR while it still lies in `ready/` on the base. Once
the blocking pull request is merged, egon removes the branch, while it is this instance's own.
The FR's work is kept on a local branch `fr/<id>-blocked-<n>`, also where nothing was built
yet.

#### Scenario: While the blocking pull request is open

- **WHEN** an FR was blocked and its blocking pull request is not merged yet
- **THEN** `fr/<id>` exists on origin, and another instance's `egon next` lists the FR as
  reserved elsewhere, not as eligible

#### Scenario: Merged

- **WHEN** the blocking pull request is merged and the run finishes the block
- **THEN** `fr/<id>` is gone on origin, the FR lies in `blocked/`, and its work is on
  `fr/<id>-blocked-<n>`

#### Scenario: Someone else's meanwhile

- **WHEN** `fr/<id>` on origin is another instance's reservation when the block finishes
- **THEN** the branch stays, and the event log says that it was left

#### Scenario: Closed, then let go

- **WHEN** the blocking pull request was closed without a merge and a person runs
  `egon resume <id> --rebuild`
- **THEN** the FR is released and `fr/<id>` is gone on origin

### Requirement: An FR reserved elsewhere is left alone

Open for an instance are the FRs it has run state or a blocking state for. Every other `fr/<id>`
on origin is judged by its reservation commit: the oldest commit of the branch that is not on
the base, if it has a reservation's form and names an instance.

| The branch                                                                    | It is                                  |
| ----------------------------------------------------------------------------- | -------------------------------------- |
| names another instance                                                        | reserved elsewhere, by that instance   |
| names this instance                                                           | this instance's, its run state lost    |
| has no reservation commit; a local branch or working copy of the FR lies here | this instance's, its run state lost    |
| has no reservation commit; nothing of the FR lies here                        | reserved elsewhere, by someone unknown |

An FR reserved elsewhere is never driven, never `Failed` here and not eligible, its branch,
pull request and working copy are never touched, and it does not hold this instance's queue: as
long as one of its own FRs is open an instance takes no other, but FRs reserved elsewhere do not
count. The run names such an FR once, with the instance and the date, and again only when the
set of such FRs changes. Another instance's name and date are data: shown as one line, never
acted on.

#### Scenario: Someone else's

- **WHEN** `fr/0015` on origin was reserved by `mona`, and this instance is `autonomous`
- **THEN** the run names it once with `mona` and the reservation's date, and takes the next
  eligible FR

#### Scenario: No reservation commit, nothing here

- **WHEN** `fr/0015` is at the base commit and nothing of FR 0015 lies here
- **THEN** it is reserved elsewhere, by someone unknown

#### Scenario: A message that only looks like a reservation

- **WHEN** the branch's oldest commit has a reservation's first line but changes a file, or its
  trailer holds a control character or is 200 characters long
- **THEN** the branch counts as one without a reservation commit, and nothing of the trailer is
  shown

#### Scenario: After a catch-up

- **WHEN** another instance merged the base into its `fr/0015` and pushed
- **THEN** its reservation commit is still found

### Requirement: A reservation of this instance without run state is named, not failed

Where a branch's reservation commit names this instance and no run state for the FR is here
(the run state was lost, or the checkout is new), the run names it at its start with the two
ways out, restoring the run state or deleting the branch, and goes on with other FRs;
`egon doctor` warns about it. A branch without a reservation commit whose local branch or
working copy lies here stays `Failed` with "run state missing".

#### Scenario: Mine, run state lost

- **WHEN** `fr/0015` names this instance and there is no run state for FR 0015
- **THEN** the run says so once, does not end `Failed`, and takes another FR
- **AND** `egon doctor` has one warning for it

#### Scenario: No reservation commit, a local branch

- **WHEN** `fr/0015` has no reservation commit and a local branch `fr/0015` exists
- **THEN** the FR is `Failed` with "run state missing"

### Requirement: Reservations elsewhere are shown

`egon status` and the local page list the FRs reserved elsewhere under a heading of their own,
with the instance, since when, and when the run last looked; without a run that looked, they
list none. `egon next` names such a branch as reserved elsewhere with instance and date, whether
its FR lies in `ready/` or not, and calls only a branch of this instance a leftover.
`egon doctor` and `egon cleanup` do not count a branch reserved elsewhere among leftovers.

#### Scenario: status

- **WHEN** a run saw `fr/0015` reserved by `mona` and ended
- **THEN** `egon status` lists it under "Reserved elsewhere" with `mona`, and its JSON output has
  it

#### Scenario: next, for an FR built from a draft elsewhere

- **WHEN** `fr/0015` is reserved by `mona` and FR 0015 lies in no folder of the base
- **THEN** `egon next` names it as reserved elsewhere, not as a leftover branch

#### Scenario: doctor

- **WHEN** `fr/0015` is reserved by `mona`
- **THEN** `egon doctor` has no finding for it

### Requirement: An FR that overlaps one built elsewhere waits

An entry of `touches` covers another when both are the same, or when it is a folder and the
other lies below it. Two FRs overlap when an entry of one covers an entry of the other, in
either direction. A name that only starts like a folder's does not overlap it. An eligible FR
whose `touches` overlap those of an FR that is reserved elsewhere and lies in `ready/` on the
base is not taken by a run: it waits, named with the FR it waits for and the entries, and the
run takes another FR that is free. An FR reserved elsewhere that is not in `ready/` on the base
is not compared. The run names waiting FRs once, when the set changes, and `egon next` lists
them. No setting turns the rule off.

#### Scenario: The same file

- **WHEN** FR 0015 is reserved elsewhere and names `src/price.ts`, and FR 0016 in `ready/` names
  `src/price.ts` too
- **THEN** the run does not reserve 0016, and says once that 0016 waits for 0015 because of
  `src/price.ts`
- **AND** `egon next` has the line `waiting: 0016 on 0015 elsewhere (src/price.ts)`

#### Scenario: A file in the other's folder

- **WHEN** one FR names `src/billing/` and the other `src/billing/tax.ts`
- **THEN** they overlap in `src/billing/tax.ts`

#### Scenario: A folder in the other's folder

- **WHEN** FR 0015, reserved elsewhere, names `src/` and FR 0016 names `src/billing/`
- **THEN** 0016 waits for 0015 because of `src/billing/`

#### Scenario: A name that only starts alike

- **WHEN** one FR names `src/billing/` and `docs/a.md`, the other `src/bill.ts` and `docs/b.md`
- **THEN** they do not overlap

#### Scenario: Another FR is free

- **WHEN** FR 0016 waits for FR 0015, and FR 0017 names `docs/tax.md` alone
- **THEN** the run builds 0017

#### Scenario: The other FR is let go

- **WHEN** `fr/0015` is gone from origin at the run's next look
- **THEN** 0016 is eligible

#### Scenario: Built from a draft elsewhere

- **WHEN** `fr/0020` is reserved elsewhere and FR 0020 lies in no folder of the base
- **THEN** no FR waits for it

### Requirement: A person who names an FR is not held back by an overlap

`egon implement start <id>` and `egon reserve <id>` take an FR that overlaps one built
elsewhere, and say in one line which FR elsewhere overlaps it in which entries.

#### Scenario: A person names it

- **WHEN** FR 0016 waits for FR 0015 because of `src/price.ts`, and a person runs
  `egon implement start 0016`
- **THEN** 0016 is reserved, and the output names 0015 and `src/price.ts`

### Requirement: A reservation left behind is named, never freed

A reservation elsewhere is left behind when its reservation commit is older than 24 hours, its
FR does not lie in `done/` on the base, and the FR has no open pull request, neither its own nor
its blocking one. The run names it with its instance, its date and the ways on: on the machine
that holds it, `egon resume <id> --rebuild` or `egon implement cancel <id>`; where that machine
is gone, deleting `fr/<id>` on origin. `egon doctor` warns the same, and `egon status` lists it
as left behind. Nothing is taken over, freed or deleted by it, and the FR stays not eligible. A
branch without a reservation commit has no age and is never named. GitHub is asked for pull
requests only of a reservation that is old and not merged; where GitHub does not answer, the run
goes on.

#### Scenario: Old, no pull request

- **WHEN** `fr/0015` was reserved by `mona` 30 hours ago and has no open pull request
- **THEN** the run names it as left behind, with `mona` and the date, and `egon doctor` has one
  warning for it

#### Scenario: Old, in review on GitHub

- **WHEN** such a reservation has an open pull request
- **THEN** it is not named as left behind

#### Scenario: Old, being blocked

- **WHEN** an open blocking pull request of the FR exists
- **THEN** it is not named as left behind

#### Scenario: Young

- **WHEN** the reservation is 23 hours old
- **THEN** GitHub is not asked for its pull requests, and it is not named as left behind

#### Scenario: Merged

- **WHEN** the reservation is 30 hours old and FR 0015 lies in `done/` on the base while
  `fr/0015` is still on origin
- **THEN** it is not named as left behind, and GitHub is not asked for its pull requests

### Requirement: Each reservation left behind is named once

A run that starts again does not name a reservation left behind again that an earlier run of
this checkout named: not in the terminal, not on the local page, not over a channel. `egon
status` and `egon doctor` show it as long as it is there. A reservation of the same FR with
another date is another one and is named. There is no reminder after a time.

#### Scenario: The run starts again

- **WHEN** a run named `fr/0015` as left behind and ended, and a new run looks at the same
  branch
- **THEN** it sends no notice of a reservation left behind
- **AND** `egon status` lists FR 0015 with "left behind"

#### Scenario: Another reservation of the same FR

- **WHEN** `fr/0015` is gone and reserved again, and that reservation is left behind later
- **THEN** it is named

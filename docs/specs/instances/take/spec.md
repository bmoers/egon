# Whose FR, and which FRs an instance takes

## Purpose

Where several people run egon on one repository, each gets the FRs they handed over built by
their own egon, with its questions on their own channels, and an autonomous Mac builds what
anyone hands over. An FR says who moved it to `ready/`, and each instance is set to take its own
person's FRs or all of them.

Whose an FR is, is a line in the FR, `ready_by`, on the base; what an instance takes is a
setting of the machine, `take`. Both decide only what `egon run` chooses by itself: a person who
names an FR takes it.

## Requirements

### Requirement: An FR may say who moved it to ready

An FR's front matter may carry `ready_by: <GitHub login>`: letters, digits, `-` and `_`, at
most 39 characters, starting with a letter or a digit. `egon validate` and every check of an FR
refuse another form and name the key. An FR without it is anyone's. The login is data: it is
compared and shown as one line, never run.

#### Scenario: A login

- **WHEN** an FR has `ready_by: mona`
- **THEN** it is valid, and it is `mona`'s

#### Scenario: Not a login

- **WHEN** an FR has `ready_by: "mona lisa"`, an empty value, a list, a name of 40 characters or
  one that starts with `-`
- **THEN** `egon validate` names `ready_by` and what it must be

#### Scenario: Without it

- **WHEN** an FR has no `ready_by`
- **THEN** it is valid, and every instance may take it

### Requirement: egon ready writes whose the FRs are

`egon ready` sets `ready_by` to the GitHub login of the person who runs it, from their own `gh`
login, also where egon acts as a GitHub App. The line is the last of the front matter of every
FR it moves to `ready/`, and replaces one that is there: for a draft, and for an FR that comes
back from `blocked/`. Every other line of the front matter stays byte for byte. A login that
YAML would read as something else than text (digits alone, `true`) is written in quotes. The
pull request's description says whose the FRs are from here on. An FR that a person moved to
`ready/` by hand has the line only if they wrote it.

#### Scenario: A draft

- **WHEN** `mona` runs `egon ready 0015` for a draft without `ready_by`
- **THEN** the file in `ready/` of the pull request has `ready_by: mona` as the last line of its
  front matter, and is otherwise the draft without its review record

#### Scenario: Back from blocked

- **WHEN** an FR in `blocked/` has `ready_by: mona` and `ben` brings it back with `egon ready`
- **THEN** the file in `ready/` has `ready_by: ben`, once

#### Scenario: The description

- **WHEN** `ben` moves one FR
- **THEN** the pull request's description says "It is ben's from here on (`ready_by`)", and who
  builds it with `take: mine` and with `take: all`

#### Scenario: Again

- **WHEN** the same person runs `egon ready` for the same FR while its pull request is open
- **THEN** the pull request is unchanged

### Requirement: egon ready refuses where it cannot write the line

Without a `gh` login, `egon ready` refuses before it opens anything and names `gh auth login`.
It also refuses an FR whose `ready_by` cannot be replaced without changing what the rest of the
front matter means, such as one written over several lines, and says to write it as one line or
to remove it.

#### Scenario: No login

- **WHEN** `gh` has no login
- **THEN** `egon ready` refuses with `gh auth login`, and no branch or pull request is made

#### Scenario: A ready_by over several lines

- **WHEN** a draft's `ready_by` is followed by lines that belong to it, which would be read as
  part of the key above once the line is replaced
- **THEN** `egon ready` refuses and names the FR, and no pull request is made

### Requirement: Logins compare without regard to case

Whether an FR is the person's own is decided by comparing its `ready_by` with the person's
login without regard to upper and lower case.

#### Scenario: Case

- **WHEN** the FR says `ready_by: Mona` and the person's login is `mona`
- **THEN** the FR is that person's own

### Requirement: An FR is handed over by a pull request

There is no command that hands an FR in `ready/` to someone else. A pull request changes its
`ready_by`, and a person merges it; every instance reads the line from the FR on the base.

#### Scenario: Handed to someone else

- **WHEN** a merged pull request changed FR 0009 in `ready/` from `ready_by: ben` to
  `ready_by: mona`
- **THEN** an instance that takes `mine` as `ben` leaves 0009 to `mona`

### Requirement: The local settings say which FRs an instance takes

`take` in `.claude/egon.local.md` is `mine` or `all`:

| Value  | `egon run` takes by itself                                             | Default    |
| ------ | ---------------------------------------------------------------------- | ---------- |
| `mine` | eligible FRs whose `ready_by` is the person's login, and those without | attended   |
| `all`  | every eligible FR                                                      | autonomous |

Another value fails when the settings are read. `take: mine` with `operation: autonomous` is
refused there too, naming `take`: an autonomous Mac has no login of a person.

#### Scenario: Defaults

- **WHEN** the local settings have no `take`
- **THEN** it is `mine` attended and `all` autonomous

#### Scenario: Autonomous and mine

- **WHEN** the local settings say `operation: autonomous` and `take: mine`
- **THEN** reading them fails and names `take`

### Requirement: Taking mine needs the person's login

With `take: mine`, `egon run` needs the person's GitHub login. Without one it refuses at its
start, before it prepares anything, and names both ways out: `gh auth login`, or `take: all` in
the local settings. This is a refusal, not an unexpected end: no notice goes to the channels and
no last failure is recorded. With `take: all` and an `instance` of its own, and in autonomous
operation, GitHub is not asked who the person is. Otherwise it is asked once per run, for the
instance's name and for the login alike.

#### Scenario: Mine without a login

- **WHEN** attended, `instance: studio`, no `take`, and `gh` has no login
- **THEN** `egon run` ends as refused, with both ways out, and no notice goes to the channels

#### Scenario: All without a login

- **WHEN** attended, `instance: studio`, `take: all`, and `gh` has no login
- **THEN** the run goes on, and `gh` is not asked

#### Scenario: Asked once

- **WHEN** attended, without `instance` and with `take: mine`
- **THEN** GitHub is asked once, and the answer is the instance's name and the login to compare

### Requirement: A run leaves someone else's FR to them

With `take: mine`, an FR in `ready/` whose `ready_by` is another login than the person's is not
taken by a run: it is never reserved, it is neither eligible nor refused, and it does not hold
the queue. Whose it is comes before its problems: an FR of someone else that would be refused
is left to them too, and their own egon tells them. An FR without `ready_by` is taken, and with
`take: all` every FR is, in the order the run chooses among eligible FRs. An FR of the person's
own that depends on someone else's waits until that one lies in `done/`, as for any dependency.

#### Scenario: Mine and theirs

- **WHEN** `ready/` has 0015 (`ready_by: mona`) and 0016 (`ready_by: ben`), and the instance
  takes `mine` as `ben`
- **THEN** the run builds 0016 and never reserves 0015

#### Scenario: Nobody's

- **WHEN** an FR has no `ready_by`
- **THEN** an instance takes it, with `mine` or with `all`

#### Scenario: All

- **WHEN** the instance has `take: all`
- **THEN** it builds 0015 and 0016, and names nobody's

#### Scenario: Theirs, with a problem

- **WHEN** 0015 is `mona`'s and would not pass `egon validate`, and the instance takes `mine` as
  `ben`
- **THEN** the run lists 0015 as left to `mona`, not as refused

#### Scenario: Mine depends on theirs

- **WHEN** 0016 is `ben`'s and depends on 0015, which is `mona`'s and lies in `ready/`
- **THEN** `ben`'s run does not take 0016 until 0015 lies in `done/`

### Requirement: FRs left to someone else are named once

While a run has an FR of its own to take, it names the FRs it leaves to others once, and again
only when their set changes: "left to whoever moved them to ready/: 0015 is mona's", with the
way on that their egon builds them, or one set to `take: all`. Where nothing else can be taken,
the run's line of nothing to take names them, and the way on is that one, not moving another FR
to `ready/`.

#### Scenario: Named once

- **WHEN** a run with `take: mine` as `ben` builds 0016 and then 0017 while 0015 is `mona`'s
- **THEN** it says once that 0015 is mona's

#### Scenario: Only theirs

- **WHEN** every FR that could be taken is someone else's
- **THEN** the run starts no session and ends with "nothing to take; left to whoever moved them
  to ready/: 0015 is mona's"

### Requirement: egon next lists the FRs left to someone else

`egon next` lists such FRs by whose they are, as `left to <login>: <id>, <id>`, apart from
eligible, waiting and refused ones; its JSON output has them with the login. Where the instance
takes `all`, or the person's login cannot be had, no FR is told apart as someone else's, and the
queue is shown all the same.

#### Scenario: next

- **WHEN** 0015 is `mona`'s and the instance takes `mine` as `ben`
- **THEN** `egon next` says `left to mona: 0015` and does not list 0015 as eligible

#### Scenario: next with take all

- **WHEN** the instance takes `all`
- **THEN** `egon next` lists 0015 as eligible and has no line "left to"

### Requirement: A person who names an FR takes it

`egon implement start <id>` takes the FR it is given, whoever moved it to `ready/` and whatever
`take` says: the person is in the conversation and says which one. Where its `ready_by` is
another login than the person's, it says whose it is in one line and goes on. For the person's
own FR, for one without `ready_by`, and where the person's login is not known, nothing is said.
No other command takes someone else's FR against `take`.

#### Scenario: Someone else's, in a conversation

- **WHEN** `ben` runs `egon implement start 0015` and 0015 has `ready_by: mona`
- **THEN** it is reserved for the conversation, and the output says "FR 0015 is mona's
  (ready_by): you named it, so it is built here all the same."

#### Scenario: The person's own

- **WHEN** `ben` runs `egon implement start 0016` and 0016 has `ready_by: ben`
- **THEN** it is reserved for the conversation, and nothing is said about whose it is

### Requirement: egon doctor says what the instance takes

`egon doctor` shows, beside the instance's name, what its run takes by itself: with `mine`, the
login it compares ("take: mine: its run takes the FRs <login> moved to ready/, and those without
ready_by"); with `all`, that it takes every eligible FR, whoever moved it to `ready/`. With
`take: mine` and no login, it reports the refusal as an error, with both ways out as its fix.

#### Scenario: Mine

- **WHEN** the instance takes `mine` and the person's login is `ben`
- **THEN** `egon doctor` has a line that its run takes the FRs `ben` moved to `ready/`, and
  those without `ready_by`

#### Scenario: Mine without a login

- **WHEN** attended, `take: mine`, and `gh` has no login
- **THEN** `egon doctor` has an error for the instance that names `gh auth login` and
  `take: all`

### Requirement: egon reserve leaves someone else's FR to them

`egon reserve <id>` keeps to `take`, as a run does. With `take: mine`, it refuses an FR whose
`ready_by` is another login than the person's: it ends as refused, names the FR and whose it is,
and gives the ways on: `take: all` in `.claude/egon.local.md`, a pull request that changes the
FR's `ready_by`, or `egon implement start <id>`. It refuses before it reserves anything: no
`fr/<id>` on origin, no worktree and no run state of the FR. Whose the FR is comes before its
problems, as in a run. With `take: all`, for an FR without `ready_by` and for the person's own
(compared without regard to case), it reserves, and says nothing about whose the FR is. With
`take: mine` and no login of the person, it refuses as a run does, with `gh auth login` and
`take: all` as the ways out.

#### Scenario: Someone else's, with take mine

- **WHEN** `ben` runs `egon reserve 0015`, 0015 has `ready_by: mona`, and the local settings have
  no `take`
- **THEN** the command ends as refused, its message names 0015, `mona`, `ready_by`, `take: all`,
  a pull request that changes `ready_by`, and `egon implement start 0015`, and origin has no
  `fr/0015`, and there is no worktree and no run state of 0015

#### Scenario: Someone else's, with take all

- **WHEN** `ben` runs `egon reserve 0015`, 0015 has `ready_by: mona`, and the local settings say
  `take: all`
- **THEN** the command does not refuse 0015 for whose it is and goes on to reserve it, and its
  output has no line about whose it is

#### Scenario: The person's own, and nobody's

- **WHEN** `ben` runs `egon reserve` for an FR with `ready_by: Ben`, and for one without
  `ready_by`, with `take: mine`
- **THEN** neither is refused for whose it is, and nothing is said about whose it is

#### Scenario: Take mine without a login

- **WHEN** the local settings say `instance: studio` and no `take`, `gh` has no login, and a
  person runs `egon reserve 0015`
- **THEN** the command ends as refused and names `gh auth login` and `take: all`, and nothing is
  reserved

#### Scenario: Someone else's, with a problem

- **WHEN** 0015 has `ready_by: mona` and would not pass `egon validate`, and `ben` runs
  `egon reserve 0015` with `take: mine`
- **THEN** the command refuses it as mona's, with the message of R2.1, not for its problems

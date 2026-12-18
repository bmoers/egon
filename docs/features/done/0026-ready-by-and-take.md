---
id: "0026"
title: An FR says who moved it to ready, and an instance takes its own person's FRs unless it is set to take all
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - templates/egon.local.md
  - templates/fr.md
  - skills/
  - docs/architecture/
  - README.md
  - CLAUDE.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

Two people who run egon on one repository each get the FRs they handed over built by their own
egon, with their questions on their own channels, and an autonomous Mac builds what anyone hands
over.

## Context

- ADR-013 §2.2 (`ready_by`) and §2.3 (`take`), accepted on 2026-12-18; §2.1 for the login of an
  instance. Built before this: the instance's name, the reservation commit, a branch reserved
  elsewhere (FR 0024), and a block that keeps its reservation (FR 0025).
- `core/steps/ready.ts` (`findMove`) makes the text an FR has in `ready/`: the draft's or the
  blocked FR's without its review record and its Blocked section.
- `core/fr.ts` reads an FR's front matter and refuses unknown keys.
- `core/queue.ts` (`queueView`) says which FRs are eligible; `core/run.ts` names the refused ones
  once and hands the eligible ones to `pick`.
- `core/local.ts` reads `.claude/egon.local.md`; `core/instance.ts` has `personLogin`, the login
  of the person's own `gh`, and `NoInstanceName`, a refusal that does not end a run as an
  unexpected error.
- Today every instance takes the next eligible FR, whoever moved it to `ready/`: two instances
  meet at the same FR, and a question goes to the channels of whichever won.

## Scope

- `ready_by` in an FR's front matter: read, checked, written by `egon ready`.
- `take: mine | all` in the local settings, its defaults, and the login it needs.
- The queue: an eligible FR of someone else is left to them and named once.
- `egon next`, `egon doctor`.
- A person who names an FR (`egon implement start`, `egon reserve`) takes it whoever's it is.
- ADR-003 §2.2 and §2.3, ADR-013's status, the templates, the skills that write FRs or the local
  settings, README, What's next.

## Out of scope

- The overlap of `touches` and the notice of a reservation left behind (ADR-013 §2.6, §2.7): the
  FR after this.
- Handing an FR over by a command: a pull request changes the field (ADR-013 §2.2).
- Teams, several logins per instance, or any list of people in the profile.

## Approach

- `ready_by` is data: the core compares it, without regard to case, and never runs it or shows
  it but as one line.
- One question to `gh` per run serves the instance's name and its login.
- `take` decides only what `egon run` chooses by itself; nothing else in the queue's rules
  changes (serial per instance, `depends_on`, refused FRs).

## Requirements

### R1: `ready_by` in the front matter

An FR may carry `ready_by: <GitHub login>`: letters, digits, `-` and `_`, at most 39 characters,
starting with a letter or a digit. `egon validate` and every check of an FR refuse another form
and name the key. An FR without it is anyone's.

#### R1.1: A login

- **WHEN** an FR has `ready_by: mona`
- **THEN** it is valid, and its owner is `mona`

#### R1.2: Not a login

- **WHEN** an FR has `ready_by: "mona lisa"`, an empty value or a list
- **THEN** `egon validate` names `ready_by` and what it must be

### R2: `egon ready` writes it

`egon ready` sets `ready_by` to the login of the person who runs it in the text every FR gets in
`ready/`, replacing one that is there: for a draft, and for an FR that comes back from
`blocked/`. Nothing else of the front matter changes, byte for byte. Without a `gh` login it
refuses before it opens anything and says how to log in. The pull request's description says
whose the FRs are.

#### R2.1: A draft

- **WHEN** `mona` runs `egon ready 0015` for a draft without `ready_by`
- **THEN** the file in `ready/` of the pull request has `ready_by: mona` as the last line of its
  front matter, and is otherwise the draft without its review record

#### R2.2: Back from blocked

- **WHEN** an FR in `blocked/` has `ready_by: mona` and `ben` brings it back
- **THEN** the file in `ready/` has `ready_by: ben`, once

#### R2.3: No login

- **WHEN** `gh` has no login
- **THEN** `egon ready` refuses with `gh auth login`, and no branch or pull request is made

#### R2.4: Again

- **WHEN** the same person runs `egon ready` for the same FR while its pull request is open
- **THEN** the pull request is unchanged

### R3: `take` in the local settings

`take: mine | all` in `.claude/egon.local.md`. Without it: `mine` attended, `all` autonomous.
`take: mine` with `operation: autonomous` is refused when the settings are read. With `mine`,
`egon run` needs the person's login: without one it refuses at its start, as it does without a
name, and names `gh auth login` and `take: all`.

#### R3.1: Defaults

- **WHEN** the local settings have no `take`
- **THEN** it is `mine` attended and `all` autonomous

#### R3.2: Autonomous and mine

- **WHEN** `operation: autonomous` and `take: mine`
- **THEN** reading the settings fails and names `take`

#### R3.3: Mine without a login

- **WHEN** attended, `instance: studio`, no `take`, and `gh` has no login
- **THEN** `egon run` ends as refused, with both ways out, and no notice goes to the channels

#### R3.4: All without a login

- **WHEN** attended, `instance: studio`, `take: all`, and `gh` has no login
- **THEN** the run goes on, and `gh` is not asked

### R4: The queue leaves someone else's FR to them

With `take: mine`, an eligible FR whose `ready_by` is another login than the instance's is not
taken: it is neither eligible nor refused, and it does not hold the queue. The run names such
FRs once, when the set changes ("0015 is mona's"), and goes on. An FR without `ready_by`, and
every FR with `take: all`, is taken as before. An FR of the instance's person that depends on
someone else's waits for that one to be in `done/`, as for any dependency.

#### R4.1: Mine and theirs

- **WHEN** `ready/` has 0015 (`ready_by: mona`) and 0016 (`ready_by: ben`), and the instance's
  login is `ben` with `take: mine`
- **THEN** the run builds 0016, never reserves 0015, and says once that 0015 is mona's

#### R4.2: Case

- **WHEN** the FR says `ready_by: Mona` and the login is `mona`
- **THEN** it is the instance's own

#### R4.3: Nobody's

- **WHEN** an FR has no `ready_by`
- **THEN** every instance takes it, with `mine` or `all`

#### R4.4: All

- **WHEN** the instance has `take: all`
- **THEN** it builds 0015 and 0016 in the order `pick` chooses, and names nobody's

#### R4.5: Only theirs

- **WHEN** every eligible FR is someone else's
- **THEN** the run ends with nothing to take, and its notice names whose they are

### R5: `egon next` and `egon doctor`

`egon next` lists an FR left to someone else as "left to <login>: <id>", apart from eligible,
waiting and refused. `egon doctor` shows `take` beside the instance's name, and with `mine` the
login it compares.

#### R5.1: next

- **WHEN** 0015 is mona's and the instance takes `mine` as `ben`
- **THEN** `egon next` says `left to mona: 0015` and does not list it as eligible

### R6: A person who names an FR takes it

`egon implement start <id>` and `egon reserve <id>` take the FR they are given, whoever moved it
to `ready/`. Where its `ready_by` is another login than the instance's, they say whose it is in
one line and go on.

#### R6.1: Someone else's, in a conversation

- **WHEN** `ben` runs `egon implement start 0015` and 0015 has `ready_by: mona`
- **THEN** it is reserved for the conversation, and the output has one line that 0015 is mona's

### R7: The documents

ADR-003 §2.2 has `take` and §2.3 `ready_by`; ADR-013's status and the index say what is built
and what is left; `templates/egon.local.md` has `take`; the skills that write FRs leave
`ready_by` to `egon ready`, and the setup skill asks for `take` only where more than one egon
works on the repository; README and What's next say it. The review decides this by reading
them against R1 to R6.

### R8: Checks

`node --test 'test/*.test.ts'`, the type check and `claude plugin validate .` pass.

## Stop conditions

- A requirement here would make an instance reserve, drive or change an FR that another
  instance reserved: stop and name it (ADR-013 §2.5).
- `ready_by` would have to be read from anywhere but the FR's file on the base: stop and name
  it (ADR-001).

## Owner checklist

- Before the release, in the sandbox: two FRs in `ready/`, one with the owner's login and one
  with another; a run with `take: mine` builds the first and names the second; a run with
  `take: all` builds it. Done on 2026-12-18 (sandbox-open #15 to #17).
- After the release, on every Mac that runs egon attended without a `gh` login: log in, or set
  `take: all`.
- With the pins raised: tell everyone who runs egon on a shared repository that FRs already in
  `ready/` have no `ready_by` and are taken by whoever comes first.

## Review record

- Built in conversation with Boris on 2026-12-18, after FR 0024 and FR 0025. No review session
  ran: egon's own repository has no profile.
- Decided while building, by Claude, for Boris to confirm: `egon reserve <id>` takes a named FR
  whoever's it is, as `egon implement start` does (ADR-013 §2.3 names only the latter).

## Implementation notes

- **Front matter** (R1, R2): `ready_by`, `GITHUB_LOGIN`, `sameLogin` and `withReadyBy` in
  `core/fr.ts`; `ready()` asks `personLogin` first and sets the line in every move's text before
  the FRs are checked as they will lie.
- **take** (R3): `take` in `core/local.ts`; `whoIsHere` in `core/instance.ts` gives the name,
  `take` and the login with one question to gh, and none where nobody needs asking;
  `NoPersonLogin` and `NoInstanceName` are `StartRefused`, which a run passes on as a refusal.
- **Queue** (R4): `queueView` takes the login and returns `others`; `core/run.ts` names them
  once (`leftToOthers`) and in the line of "nothing to take".
- **Shown** (R5, R6): `egon next`, `egon doctor`; `Started.whose` of `egon implement start`;
  `egon reserve`.
- **Tests:** `test/take.test.ts`, `test/ready.test.ts`.
- **Security review:** `/security-review` on the branch, 2026-12-18, by a subagent that had not
  seen the build: no finding. One observation below its bar, fixed: a `ready_by` written over
  several lines left its other lines behind when `egon ready` replaced the first, and YAML read
  them as part of the key above (a wider `touches`, a `build.effort`). `ready()` now refuses
  unless the front matter means the same before and after, but for `ready_by`.
- **Live:** `egon ready`, `egon next`, `egon doctor` and two runs in the open sandbox, as the app
  (CLAUDE.md, 2026-12-18). It showed that a run which ends with nothing but someone else's FRs
  said "move an FR to ready/" as its next step; it names their egon and `take: all` now.
- **Review:** `/code-review high` on the branch, 2026-12-18, in the conversation that built it:
  four small findings, no important one, all fixed. Whose an FR is comes before its problems in
  the queue, so someone else's refused FR is left to them; `personLogin` checks the login by
  `GITHUB_LOGIN`; the characters of a login were read in GitHub's docs (CLAUDE.md);
  `someoneElses` in `core/fr.ts` serves `egon implement start` and `egon reserve`, and has its
  test.

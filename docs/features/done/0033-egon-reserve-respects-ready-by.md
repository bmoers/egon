---
id: "0033"
title: egon reserve respects ready_by
origin: owner
depends_on: []
touches:
  - core/commands/github.ts
  - test/take.test.ts
  - docs/architecture/ADR-013-several-instances.md
  - docs/whats-next.md
new_dependencies: []
build: { model: sonnet, effort: medium }
ready_by: bmoers
---

## Goal

With `take: mine`, `egon reserve <id>` refuses an FR that someone else moved to `ready/`, says
whose it is and how to go on, and reserves nothing. Only `egon implement start <id>`, where a
person in a conversation says which FR they build, takes a named FR whoever's it is.

## Context

- ADR-013 §2.3 (`docs/architecture/ADR-013-several-instances.md`): `take` is about what
  `egon run` chooses by itself, and a person who names an FR in `egon implement start <id>` takes
  it, whoever moved it to `ready/`. It names no other command.
- FR 0026 made `egon reserve <id>` behave the same, decided while building and left for the owner
  to confirm (`docs/features/done/0026-ready-by-and-take.md`, review record). ADR-013 §4 records
  it: "`egon reserve <id>` takes a named FR whoever's it is, as `egon implement start` does
  (2.3): both are a person naming the FR." The owner did not confirm: `egon reserve` is a step of
  the core, not a person in a conversation.
- The spec `docs/specs/instances/take/spec.md`, requirement "A person who names an FR takes it",
  states today's behaviour for both commands, with the scenario "Someone else's, reserved".
- The code today, `core/commands/github.ts`, command `reserve` (lines 49 to 84): it asks
  `personLogin` (line 65), builds the queue's view without a login to compare (`queueView(set,
  remote, elsewhere)`, line 70, under the comment "A person names the FR, so take does not
  decide"), and for someone else's FR prints "FR <id> is <login>'s (ready_by): you named it, so
  it is reserved here all the same." (lines 76 and 77) before it reserves. It never reads `take`.
- What is there to use: `whoIsHere` (`core/instance.ts`) gives the instance's name, `take` and,
  with `take: mine`, the login, and refuses `take: mine` without a login (`NoPersonLogin`, with
  `gh auth login` and `take: all` as the ways out). `queueView` (`core/queue.ts`) takes that
  login as `mine` and returns someone else's FRs as `others`, whose it is before its problems.
  `egon next` (`core/commands/next.ts`) and the run (`core/run.ts`, line 416) use both this way.
- `egon run` does not go through the command: it calls the step `reserve` of
  `core/steps/reserve.ts` itself (`core/run.ts`, line 678), for an FR its own queue chose. So
  does `egon implement start` (`core/steps/implement.ts`, `startConversation`). Neither changes.
- Nothing else calls `egon reserve`: no skill, no template and no brief names it, and
  `core/cli.ts` lists it under "For the core and its sessions, not for people". Its one test from
  the command line is `test/block.test.ts` ("reserve from the command line respects the halt and
  the queue").
- The test world's origin is a local path, so the command ends at `connect` there (FR 0025's
  review record: "the command needs an origin on GitHub, which the test world has not"). A test
  of the command sees everything it does before that: the halt, the queue, and whose the FR is.
  `test/take.test.ts` has the helpers (`makeWorld`, `settings`, `fake.user`, `fake.userEnd`, FRs
  with `ready_by`).

## Scope

- `egon reserve <id>`: read what the instance takes, and with `take: mine` refuse someone else's
  FR before anything is reserved.
- ADR-013 §2.3 and §4, and What's next where it says who takes a named FR.

## Out of scope

- `egon implement start <id>`: unchanged, it takes the FR it is given and says whose it is.
- `egon run`, `egon next`, `egon doctor`: unchanged.
- The overlap of `touches`: `egon reserve <id>` still takes an FR that overlaps one built
  elsewhere and says so (ADR-013 §2.6, spec `instances/reservation`, "A person who names an FR is
  not held back by an overlap"). Whether that should change too is a decision of its own.
- A command that hands an FR to someone else: a pull request does (spec `instances/take`, "An FR
  is handed over by a pull request").

## Requirements

### R1: A person who names an FR takes it

Spec: instances/take, changed

`egon implement start <id>` takes the FR it is given, whoever moved it to `ready/` and whatever
`take` says: the person is in the conversation and says which one. Where its `ready_by` is
another login than the person's, it says whose it is in one line and goes on. For the person's
own FR, for one without `ready_by`, and where the person's login is not known, nothing is said.
No other command takes someone else's FR against `take`.

#### R1.1: Someone else's, in a conversation

- **WHEN** `ben` runs `egon implement start 0015` and 0015 has `ready_by: mona`
- **THEN** it is reserved for the conversation, and the output says "FR 0015 is mona's
  (ready_by): you named it, so it is built here all the same."

#### R1.2: The person's own

- **WHEN** `ben` runs `egon implement start 0016` and 0016 has `ready_by: ben`
- **THEN** it is reserved for the conversation, and nothing is said about whose it is

### R2: egon reserve leaves someone else's FR to them

Spec: instances/take, added

`egon reserve <id>` keeps to `take`, as a run does. With `take: mine`, it refuses an FR whose
`ready_by` is another login than the person's: it ends as refused, names the FR and whose it is,
and gives the ways on: `take: all` in `.claude/egon.local.md`, a pull request that changes the
FR's `ready_by`, or `egon implement start <id>`. It refuses before it reserves anything: no
`fr/<id>` on origin, no worktree and no run state of the FR. Whose the FR is comes before its
problems, as in a run. With `take: all`, for an FR without `ready_by` and for the person's own
(compared without regard to case), it reserves, and says nothing about whose the FR is. With
`take: mine` and no login of the person, it refuses as a run does, with `gh auth login` and
`take: all` as the ways out.

#### R2.1: Someone else's, with take mine

- **WHEN** `ben` runs `egon reserve 0015`, 0015 has `ready_by: mona`, and the local settings have
  no `take`
- **THEN** the command ends as refused, its message names 0015, `mona`, `ready_by`, `take: all`,
  a pull request that changes `ready_by`, and `egon implement start 0015`, and origin has no
  `fr/0015`, and there is no worktree and no run state of 0015

#### R2.2: Someone else's, with take all

- **WHEN** `ben` runs `egon reserve 0015`, 0015 has `ready_by: mona`, and the local settings say
  `take: all`
- **THEN** the command does not refuse 0015 for whose it is and goes on to reserve it, and its
  output has no line about whose it is

#### R2.3: The person's own, and nobody's

- **WHEN** `ben` runs `egon reserve` for an FR with `ready_by: Ben`, and for one without
  `ready_by`, with `take: mine`
- **THEN** neither is refused for whose it is, and nothing is said about whose it is

#### R2.4: Take mine without a login

- **WHEN** the local settings say `instance: studio` and no `take`, `gh` has no login, and a
  person runs `egon reserve 0015`
- **THEN** the command ends as refused and names `gh auth login` and `take: all`, and nothing is
  reserved

#### R2.5: Someone else's, with a problem

- **WHEN** 0015 has `ready_by: mona` and would not pass `egon validate`, and `ben` runs
  `egon reserve 0015` with `take: mine`
- **THEN** the command refuses it as mona's, with the message of R2.1, not for its problems

### R3: The documents

Spec: none

ADR-013 §2.3 says that `egon reserve <id>` keeps to `take` and that only
`egon implement start <id>` takes a named FR whoever's it is; the sentence of §4 that says
`egon reserve <id>` takes a named FR whoever's it is, is corrected and names this FR; What's
next says the same where it says who takes a named FR. ADR-013 §2.6 on the overlap stays as it
is. The review decides this by reading them against R1 and R2.

## Stop conditions

- Refusing in `egon reserve` would need a change to `egon run`, to `egon implement start` or to
  the step `reserve` of `core/steps/reserve.ts`: stop and name it.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 9
fix_rounds: 0
tokens: 2429782
cost_usd: 1.37
session_seconds: 332
stopped: 0
```

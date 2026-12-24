---
id: "0052"
title: egon cleanup --kept removes the kept work of blocked attempts whose FR is done
origin: owner
depends_on: ["0042"]
touches:
  - core/cleanup.ts
  - core/commands/cleanup.ts
  - test/cleanup.test.ts
  - docs/architecture/ADR-005-stop-conditions.md
  - docs/whats-next.md
new_dependencies: []
build: { model: sonnet, effort: high }
ready_by: bmoers
---

## Goal

A person who no longer needs the kept work of blocked attempts removes it with one command:
`egon cleanup --kept` lists the branches `fr/<id>-blocked-<n>` whose FR lies in `done/` on the
base, and `egon cleanup --kept --yes` deletes them. Without `--kept` nothing about them changes,
and the kept work of an FR that is not done never goes.

## Context

- What a kept branch is. When egon blocks an FR or lets one go, it renames the local branch
  `fr/<id>` to `fr/<id>-blocked-<n>`, so that the commits of that attempt, which may exist
  nowhere else, stay for a person (`keepWork`, `core/steps/block.ts`, lines 65 to 89; `releaseFr`,
  `core/steps/release.ts`). ADR-005 §2.2 (`docs/architecture/ADR-005-stop-conditions.md`, lines
  74 to 76): back in `ready/`, the FR starts anew from the base, and "the old local branch stays
  as `fr/<id>-blocked-<n>` until a human deletes it".
- `egon cleanup` never removes one. The plan looks at every local branch `fr/<four digits>` and
  `fr/<four digits>-blocked-<n>` (`BRANCH`, `core/cleanup.ts`, line 31; the loop in lines 135 to
  150). A branch that a worktree has checked out is kept first (line 142); a kept branch is kept
  next, whatever else holds, with the reason "the work of a blocked FR, kept for a person" (lines
  143 to 144). The header of the file says "always", with the owner's decision of 2026-12-03
  (lines 6 to 7). The spec says the same: `docs/specs/maintenance/cleanup/spec.md`, requirement
  "The kept work of a blocked FR is never removed".
- So the only way to delete one is `git branch -D`, on an autonomous Mac as the project's core
  user. In a client project that runs autonomously, eleven such branches of nine FRs had gathered
  by 2026-12-22; every one of those FRs lay in `done/` by then, built anew after its block and
  merged. The list grows by one with every block, and `egon cleanup` prints it in full each time.
- The owner decided on 2026-12-22 that a person can ask cleanup for it, once the FR is done: the
  valid code is on the base then, and the kept branch holds an attempt that was replaced. It
  stays a person's decision, since the commits exist nowhere else: `--yes` alone removes, as the
  spec's purpose says, "exactly what holds no work".
- Whether an FR is done is read from the base, not from the run state. The run state of a
  blocked attempt is moved aside when the block is finished (`archiveRunState`,
  `core/steps/block.ts`), and an FR may have been built by another instance. `doneAt`
  (`core/steps/release.ts`, lines 29 to 32) answers it: FR `<id>` lies in `done/` on a ref, and
  in no other folder. It reads the paths of the features folder at that ref (`listFrPaths`,
  `core/store.ts`, line 138). The base and the features path come from the profile on the base
  (`loadBaseProfile`, `core/repo.ts`), and `fetchOrigin` brings origin's branches up to date.
  Cleanup reads neither today: it asks origin only for its branch names (`originBranches`,
  `core/cleanup.ts`, lines 57 to 67), and keeps a branch `fr/<id>` with the reason "origin cannot
  be read" where that fails (line 145).
- The command: `core/commands/cleanup.ts`. It takes one flag, `--yes` (line 21). Without it, it
  prints the plan and takes no lock (lines 23 to 35); with it, it works the plan out again under
  the run's lock and removes (lines 36 to 46; `applyCleanup`, `core/cleanup.ts`, lines 166 to
  200, deletes a branch with `git branch -D`, lines 194 to 197). Its usage and summary are in
  lines 17 and 18 and show in `egon help`.
- FR 0042 (`docs/features/ready/0042-host-commands-and-cleanup-follow-the-terminal-form.md`)
  gives the list its new form and replaces the two requirements that describe the output,
  "Without --yes nothing changes" (its R4) and "With --yes it removes what the list names" (its
  R5). This FR builds on it: R3 here replaces "Without --yes nothing changes" as FR 0042 leaves
  it, with its three scenarios carried, because the last line of a list made with `--kept` names
  another command. "With --yes it removes what the list names" stays as FR 0042 leaves it: the
  list it removes is the one of the same flags.
- What stays as it is: a worktree, a clone and a branch `fr/<id>` go by their own rules; nothing
  on origin is touched, and neither are run state, briefs or session logs (the spec's purpose),
  so the run state that was moved aside beside a kept branch stays; `egon doctor` warns of what
  `egon cleanup` would remove (requirement "Doctor names the leftovers and leaves them"), which
  never includes kept work; and on an autonomous Mac a person runs cleanup through
  `egon host do cleanup`, which passes its flags on (requirement "Only a person removes, and not
  beside a run").
- The tests: `test/cleanup.test.ts`. "T5" (lines 107 to 123) pins that `fr/0002-blocked-1` stays
  with `--yes`. Its world is a repository with a local origin (`makeRepo`,
  `test/helpers/repo.ts`), in which a test can put an FR's file into `done/` on the base.
- The part of the goal this serves: `docs/mission-vision.md`. What egon keeps for a person, the
  person must be able to let go of without leaving egon's commands.

## Scope

- In `core/cleanup.ts`: with `--kept`, a kept branch whose FR lies in `done/` on the base is an
  item to remove; without it, its line says that the FR is done and names the command.
- In `core/commands/cleanup.ts`: the flag `--kept`, the last line of a list made with it, and the
  command's usage and summary.
- The tests in `test/cleanup.test.ts`.
- ADR-005 §2.2 and What's next.

## Out of scope

- What `egon cleanup` and `egon cleanup --yes` remove without `--kept`: unchanged.
- The kept work of an FR that is not done (in `ready/`, `blocked/`, `draft/` or in no folder):
  never removed by cleanup. A person deletes such a branch by hand, as before.
- Choosing single branches or FRs: `--kept` takes every kept branch whose FR is done.
- The run state that was moved aside for a blocked attempt, its briefs and its session logs:
  they stay.
- `egon doctor`: it neither counts nor names kept work.
- A branch `fr/<id>-blocked-<n>` on origin: egon never pushes one, and cleanup touches nothing
  there.
- Removing kept work by itself after some time: it stays a person's decision.

## Approach

- One flag, `--kept`, and not `--yes` alone: `--yes` keeps its promise to remove only what holds
  no work. With `--kept` a person says that the kept work of done FRs may go.
- Done is read from the base as origin has it, with `doneAt`. Where at least one kept branch
  exists, cleanup fetches origin and reads the profile on the base, with and without `--kept`:
  the line of a kept branch needs the same answer in both. Where origin cannot be read, no kept
  branch goes and each says so, as the branches `fr/<id>` do today.
- The run state plays no part for a kept branch, and neither does a branch of that name on
  origin.

## Requirements

### R1: The kept work of a blocked FR is never removed

Spec: maintenance/cleanup, removed

This requirement goes because R2 takes its place under a name that stays true: the kept work of
a blocked attempt still never goes by `--yes` alone, and never while its FR is not done, but a
person can now ask cleanup for it once the FR is done.

### R2: The kept work of a blocked attempt goes only on request and once its FR is done

Spec: maintenance/cleanup, added

A branch `fr/<id>-blocked-<n>` holds the commits of an attempt egon gave up, which may exist
nowhere else. `egon cleanup` and `egon cleanup --yes` never delete it. With `--kept`, such a
branch is among what cleanup removes where FR `<id>` lies in `done/` on the base, as origin has
it when cleanup looks, and in no other folder of the features path, and where no worktree that
stays has the branch checked out: `egon cleanup --kept` lists it as to remove, and
`egon cleanup --kept --yes` deletes it. Every number `<n>` of that FR goes by the same rule. What
the FR's run state says, and whether origin has a branch of that name, play no part.

A kept branch whose FR lies anywhere else, in `ready/`, `blocked/` or `draft/` or in no folder,
stays with `--kept` too, with the reason `the work of a blocked FR, kept for a person`. Where the
base on origin cannot be read, every kept branch stays, with the reason `origin cannot be read`.
A kept branch that a worktree has checked out stays, with that as its reason.

The reason of a kept branch whose FR is done says so: to remove, with `--kept`, it is
`the work of a blocked attempt; FR <id> is done`; kept, without `--kept`, it is
`the work of a blocked attempt; FR <id> is done: egon cleanup --kept removes it`. `--kept`
changes nothing else: folders, clones and the branches `fr/<id>` go by their own rules with and
without it.

#### R2.1: Without --kept

- **WHEN** `fr/0002-blocked-1` exists, FR 0002 lies in `done/` on the base, and a person runs
  `egon cleanup --yes`
- **THEN** the branch is still there, and its line under what is kept says
  `the work of a blocked attempt; FR 0002 is done: egon cleanup --kept removes it`

#### R2.2: Listed

- **WHEN** `fr/0002-blocked-1` exists, FR 0002 lies in `done/` on the base, and a person runs
  `egon cleanup --kept`
- **THEN** the branch is among the items to remove, with the reason
  `the work of a blocked attempt; FR 0002 is done`, and it is still there

#### R2.3: Removed, and what stays

- **WHEN** `fr/0002-blocked-1`, `fr/0003-blocked-1` and `fr/0004-blocked-1` exist, FR 0002 lies
  in `done/` on the base, FR 0003 in `blocked/` and FR 0004 in `ready/`, and a person runs
  `egon cleanup --kept --yes`
- **THEN** `fr/0002-blocked-1` is gone, and the other two are still there, each with the reason
  `the work of a blocked FR, kept for a person`

#### R2.4: Every number

- **WHEN** `fr/0002-blocked-1` and `fr/0002-blocked-2` exist, FR 0002 lies in `done/` on the
  base, and a person runs `egon cleanup --kept --yes`
- **THEN** both branches are gone

#### R2.5: Origin does not answer

- **WHEN** `fr/0002-blocked-1` exists, origin cannot be read, and a person runs
  `egon cleanup --kept --yes`
- **THEN** the branch is still there, with the reason `origin cannot be read`

#### R2.6: Checked out

- **WHEN** a worktree has `fr/0002-blocked-1` checked out, FR 0002 lies in `done/` on the base,
  and a person runs `egon cleanup --kept --yes`
- **THEN** the branch is still there, and its reason names the worktree

### R3: Without --yes nothing changes

Spec: maintenance/cleanup, changed

`egon cleanup` without `--yes` changes no file and no branch. It prints a first line
`egon cleanup · <n> to remove, <m> kept`, each item it would remove as a step without a mark
(`[<i>/<n>] <item>`, the reason as its detail), and below the heading `Kept` one line per item
that stays, with its reason in parentheses. A folder inside the checkout is named by its path
relative to the checkout, a branch as `branch <name>`. The last line is
`egon cleanup --yes removes <n> item(s).`, or `Nothing to clean up.` when it would remove none;
with nothing kept either, that line is the whole output. With `--kept` the list is the one of
`egon cleanup --kept --yes`, and its last line names that command:
`egon cleanup --kept --yes removes <n> item(s).` It takes no lock, so it also shows its list
while a run is going.

#### R3.1: A leftover folder, listed

- **WHEN** `.egon/worktrees/0005` holds only `.DS_Store` and git does not list it as a worktree,
  and a person runs `egon cleanup`
- **THEN** the first line says `1 to remove, 0 kept`, the step is `[1/1] .egon/worktrees/0005`
  with its reason below, the output ends with `egon cleanup --yes removes 1 item(s).`, and the
  folder still exists

#### R3.2: One to remove, one kept

- **WHEN** `egon cleanup` finds one worktree folder to remove and one branch to keep
- **THEN** the first line says `1 to remove, 1 kept`, the step is `[1/1] <the folder>` with its
  reason below, and under `Kept` stands the branch with its reason

#### R3.3: Nothing left

- **WHEN** no folder, clone or branch would be removed
- **THEN** the last line is `Nothing to clean up.`

#### R3.4: A list made with --kept

- **WHEN** `fr/0002-blocked-1` exists, FR 0002 lies in `done/` on the base, nothing else is left
  behind, and a person runs `egon cleanup --kept`
- **THEN** the first line says `1 to remove, 0 kept`, the step is
  `[1/1] branch fr/0002-blocked-1`, and the output ends with
  `egon cleanup --kept --yes removes 1 item(s).`

### R4: The documents

Spec: none

ADR-005 §2.2 says, where the old local branch stays "until a human deletes it", that
`egon cleanup --kept` does so for a person once the FR lies in `done/` on the base, and that
nothing else of egon's deletes it. What's next says the same where it describes the repairs:
`egon cleanup` removes the kept work of a blocked attempt only with `--kept` and only once its FR
is done. The command's usage is `cleanup [--yes] [--kept]`, and its summary names the kept work;
the header comments of `core/cleanup.ts` and `core/commands/cleanup.ts` say what the code does,
with the date of this decision, 2026-12-22, beside the one of 2026-12-03 it changes. The review
decides this by reading them against R2 and R3.

## Stop conditions

- "Without --yes nothing changes" on the base differs from R3 in more than the two sentences
  about `--kept` and R3.4: another FR changed it since FR 0042, and R3 would undo that. Stop and
  name the difference.
- A list made without `--yes` cannot answer whether an FR is done without taking the run's lock
  or changing a file or a branch of the checkout: stop and name it.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 14
fix_rounds: 0
tokens: 4304685
cost_usd: 1.81
session_seconds: 531
stopped: 0
```

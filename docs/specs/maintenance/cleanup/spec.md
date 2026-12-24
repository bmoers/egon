# Cleanup of what finished FRs left behind

## Purpose

egon removes an FR's working copies and its local branch itself when the FR is finished or
blocked. Older releases, crashes and Finder leave some behind. `egon cleanup` shows a person what
is left in the checkout, and with `--yes` removes exactly what holds no work and belongs to a
finished FR.

It looks at three things: the folders below `.egon/worktrees/`, the agent's clones, and the local
branches `fr/<id>` and `fr/<id>-blocked-<n>`. Everything it finds is listed, either to remove or
to keep, each with the reason. Nothing on origin is ever touched, and neither are run state,
briefs or session logs.

## Requirements

### Requirement: Without --yes nothing changes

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

#### Scenario: A leftover folder, listed

- **WHEN** `.egon/worktrees/0005` holds only `.DS_Store` and git does not list it as a worktree,
  and a person runs `egon cleanup`
- **THEN** the first line says `1 to remove, 0 kept`, the step is `[1/1] .egon/worktrees/0005`
  with its reason below, the output ends with `egon cleanup --yes removes 1 item(s).`, and the
  folder still exists

#### Scenario: One to remove, one kept

- **WHEN** `egon cleanup` finds one worktree folder to remove and one branch to keep
- **THEN** the first line says `1 to remove, 1 kept`, the step is `[1/1] <the folder>` with its
  reason below, and under `Kept` stands the branch with its reason

#### Scenario: Nothing left

- **WHEN** no folder, clone or branch would be removed
- **THEN** the last line is `Nothing to clean up.`

#### Scenario: A list made with --kept

- **WHEN** `fr/0002-blocked-1` exists, FR 0002 lies in `done/` on the base, nothing else is left
  behind, and a person runs `egon cleanup --kept`
- **THEN** the first line says `1 to remove, 0 kept`, the step is
  `[1/1] branch fr/0002-blocked-1`, and the output ends with
  `egon cleanup --kept --yes removes 1 item(s).`

### Requirement: With --yes it removes what the list names

`egon cleanup --yes` works out the same list again and removes what it names: folders first,
then clones, then branches. It prints the same first line and each step when it ends, with `✓`,
or with `✗` and why where the item could not be removed after all (a file written meanwhile, a
change made meanwhile, git refusing); such an item is kept, and the rest is still removed. What
stays is listed under `Kept`. The last line is `Removed <n> item(s).` or `Nothing to clean up.`

#### Scenario: Removed

- **WHEN** the list names `.egon/worktrees/0005` as to remove and a person runs
  `egon cleanup --yes`
- **THEN** the step shows as `[1/1] ✓ .egon/worktrees/0005`, and the folder is gone

#### Scenario: One item cannot go

- **WHEN** one of two items to remove cannot be removed
- **THEN** the other is removed, and the first shows with `✗` and why, and is still there

### Requirement: A folder git does not list goes only when it holds nothing

A folder below `.egon/worktrees/` that git does not list as a worktree is removed when it holds
only macOS's own files. One that holds any other file is kept, and the reason names up to ten of
its files.

#### Scenario: Only macOS's files

- **WHEN** such a folder holds only `.DS_Store`
- **THEN** `egon cleanup --yes` removes it

#### Scenario: A file of its own

- **WHEN** such a folder holds `notes.txt`
- **THEN** it is kept with `--yes` too, and its line names `notes.txt`

### Requirement: A worktree goes only for a finished FR and without changes

A worktree `.egon/worktrees/<id>` is removed when the run state of FR `<id>` is `complete` or
`blocked` and the worktree has no uncommitted changes. It is kept, with the reason, when the FR
is in any other state (`running`, `waiting_input`, `waiting_approval`, `failed`), when the FR
has no run state, when the folder's name is not an FR's ID, and when it has uncommitted changes,
whose first ten are named.

#### Scenario: Finished and in progress

- **WHEN** FR 0001 is `complete`, FR 0002 is `failed` and FR 0003 is `running`, each with a clean
  worktree
- **THEN** `egon cleanup --yes` removes only the worktree of 0001
- **AND** the lines of the others say `FR 0002 is failed` and `FR 0003 is running`

#### Scenario: Blocked

- **WHEN** FR 0004 is `blocked` and its worktree is clean
- **THEN** the worktree is removed

#### Scenario: An uncommitted change

- **WHEN** FR 0001 is `complete` and its worktree has an uncommitted change
- **THEN** the worktree is kept, and its line names the changed file

#### Scenario: No run state

- **WHEN** `.egon/worktrees/0009` is a worktree and FR 0009 has no run state
- **THEN** it is kept with the reason `no run state`

### Requirement: The old worktree for the base goes when clean

Earlier releases verified the base in a worktree `.egon/worktrees/base`; the agent verifies the
base in a clone of its own now. Where that worktree still exists, it is removed when it has no
uncommitted changes, and kept with the changes named otherwise.

#### Scenario: Clean

- **WHEN** `.egon/worktrees/base` is a worktree without changes
- **THEN** `egon cleanup` lists it as `would remove: .egon/worktrees/base (the old worktree for
  verify on the base; the agent verifies the base in a clone now)`, and `--yes` removes it

### Requirement: The agent's clones go by the same rule, the base's never

A clone of the agent's for FR `<id>` is removed when the FR's run state is `complete` or
`blocked` and the clone has no uncommitted changes. The agent's clone for verify on the base is
always kept. A clone is also kept when its FR is in another state or has no run state, when its
folder's name is not an FR's ID, when it has uncommitted changes, and when the folder holds no
clone at all, which a person needs to look at.

#### Scenario: Finished, running, changed

- **WHEN** the agent has the clones `base`, `0001` (FR `complete`, clean), `0002` (FR `running`)
  and `0003` (FR `complete`, with an uncommitted change)
- **THEN** `egon cleanup --yes` removes only `0001`
- **AND** the line of `base` says `the agent's clone for verify on the base`

### Requirement: A local FR branch goes only when its FR is complete and origin no longer has it

A local branch `fr/<id>` is deleted only when all of this holds: no worktree that stays has it
checked out, origin has no branch of that name, and the run state of FR `<id>` is `complete`.
Otherwise it is kept, with the first reason that applies: checked out in a worktree, origin
cannot be read, origin still has it, no run state, or the FR's state (a `blocked` or `failed` FR
keeps its branch). A branch that a worktree removed in the same run had checked out can go with
it. Branches whose names are not `fr/<four digits>` or `fr/<four digits>-blocked-<n>` are not
looked at.

#### Scenario: The five branches

- **WHEN** the local branches are `fr/0005` (FR `complete`, gone on origin), `fr/0006` (FR
  `complete`, still on origin), `fr/0007` (no run state), `fr/0008` (FR `blocked`, gone on
  origin) and `fr/0002-blocked-1`
- **THEN** `egon cleanup --yes` deletes only `fr/0005`

#### Scenario: Origin does not answer

- **WHEN** origin's branches cannot be read
- **THEN** every local `fr/<id>` is kept with the reason `origin cannot be read`

#### Scenario: Reserved elsewhere

- **WHEN** a local branch `fr/0015` exists and origin has `fr/0015`, reserved by another instance
- **THEN** the local branch is kept, and nothing on origin changes

### Requirement: Stale worktree registrations are pruned

After removing, `egon cleanup --yes` lets git forget every registered worktree whose folder no
longer exists.

#### Scenario: A worktree whose folder is gone

- **WHEN** git lists a worktree whose folder a person deleted, and `egon cleanup --yes` runs
- **THEN** git no longer lists that worktree

### Requirement: Only a person removes, and not beside a run

`egon cleanup`, with or without `--yes`, is refused inside a session of egon, like every command
that writes. `egon cleanup --yes` holds the run's lock while it removes: while another living
process holds the lock, it is refused and removes nothing. On an autonomous Mac a person runs it
through `egon host do cleanup`, which stops the daemon first and starts it again after.

#### Scenario: Inside a session

- **WHEN** a session of egon runs `egon cleanup`
- **THEN** it is refused, and nothing is listed or removed

#### Scenario: A run holds the lock

- **WHEN** a living process holds the run's lock and a person runs `egon cleanup --yes`
- **THEN** it is refused, and every folder and branch is as before

### Requirement: Doctor names the leftovers and leaves them

`egon doctor` warns when `egon cleanup` would remove something, with the number of items and
`egon cleanup` as the way on. Neither `egon doctor` nor `egon doctor --fix` removes them.

#### Scenario: One leftover

- **WHEN** `egon cleanup` would remove one folder
- **THEN** `egon doctor` has the warning `egon cleanup would remove 1 item(s) that finished FRs
  left behind`
- **AND** the folder still exists after `egon doctor --fix`

### Requirement: The kept work of a blocked attempt goes only on request and once its FR is done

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

#### Scenario: Without --kept

- **WHEN** `fr/0002-blocked-1` exists, FR 0002 lies in `done/` on the base, and a person runs
  `egon cleanup --yes`
- **THEN** the branch is still there, and its line under what is kept says
  `the work of a blocked attempt; FR 0002 is done: egon cleanup --kept removes it`

#### Scenario: Listed

- **WHEN** `fr/0002-blocked-1` exists, FR 0002 lies in `done/` on the base, and a person runs
  `egon cleanup --kept`
- **THEN** the branch is among the items to remove, with the reason
  `the work of a blocked attempt; FR 0002 is done`, and it is still there

#### Scenario: Removed, and what stays

- **WHEN** `fr/0002-blocked-1`, `fr/0003-blocked-1` and `fr/0004-blocked-1` exist, FR 0002 lies
  in `done/` on the base, FR 0003 in `blocked/` and FR 0004 in `ready/`, and a person runs
  `egon cleanup --kept --yes`
- **THEN** `fr/0002-blocked-1` is gone, and the other two are still there, each with the reason
  `the work of a blocked FR, kept for a person`

#### Scenario: Every number

- **WHEN** `fr/0002-blocked-1` and `fr/0002-blocked-2` exist, FR 0002 lies in `done/` on the
  base, and a person runs `egon cleanup --kept --yes`
- **THEN** both branches are gone

#### Scenario: Origin does not answer

- **WHEN** `fr/0002-blocked-1` exists, origin cannot be read, and a person runs
  `egon cleanup --kept --yes`
- **THEN** the branch is still there, with the reason `origin cannot be read`

#### Scenario: Checked out

- **WHEN** a worktree has `fr/0002-blocked-1` checked out, FR 0002 lies in `done/` on the base,
  and a person runs `egon cleanup --kept --yes`
- **THEN** the branch is still there, and its reason names the worktree

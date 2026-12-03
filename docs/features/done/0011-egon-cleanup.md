---
id: "0011"
title: egon cleanup removes what finished FRs left behind
origin: owner
depends_on: []
touches:
  - core/cleanup.ts
  - core/commands/cleanup.ts
  - core/cli.ts
  - core/worktree.ts
  - test/cleanup.test.ts
  - test/cli.test.ts
new_dependencies: []
---

## Goal

A person runs `egon cleanup` and sees what finished FRs left in the repository: worktree folders
and local `fr/` branches. With `--yes` egon removes exactly those, and never anything that
holds work or belongs to an FR still in progress.

## Context

The core removes an FR's worktree and its local branch in `finish` (`core/steps/finish.ts`) and
in `block` (`core/steps/block.ts`), through `removeWorktree` in `core/worktree.ts`. What older
versions, crashes or Finder left stays behind. On a client project on 2026-12-03 there were three
leftovers:

- `.egon/worktrees/0005` held only a `.DS_Store`, and git no longer listed it as a worktree;
- the local branch `fr/0005`, whose FR was merged;
- the local branch `fr/0002-blocked-1`.

Neither branch existed on `origin` any more. A branch `fr/<id>-blocked-<n>` is the work of a
blocked FR: `block()` deletes `fr/<id>` on origin and renames the local branch, so that the
build's commits, which may exist nowhere else, stay for a person. `removeWorktree` already deletes a folder that
holds only macOS's own files and refuses one with other files. A worktree of an FR that is
`failed` stays on purpose, for a person (ADR-005). `.egon/worktrees/base` is the core's worktree
for `verify` on the base. The run state of each FR (`frStates`) has its `status`.

## Scope

- A command `egon cleanup [--yes]`:
  - Without `--yes` it changes nothing and lists, one line each, what it would remove and what
    it keeps, with the reason.
  - With `--yes` it removes what the list names and says what it removed.
  - It is refused inside a session, as every command that writes, and it holds the run's lock
    while it removes.
- What it removes:
  - A folder under `.egon/worktrees/`, other than `base`, that git does not list as a worktree
    and that holds only macOS's own files.
  - A worktree under `.egon/worktrees/<id>` without uncommitted changes, when the FR's run
    state is `complete` or `blocked`.
  - A local branch `fr/<id>` that no worktree has checked out, that `origin` no longer has, and
    whose FR's run state is `complete`.
  - Afterwards `git worktree prune`.
- What it always keeps, with the reason in the list:
  - `.egon/worktrees/base`;
  - the worktree and branch of an FR that is `running`, `waiting_input`, `waiting_approval` or
    `failed`;
  - a worktree with uncommitted changes, and a folder with files other than macOS's own;
  - a branch that `origin` still has, and a local `fr/` branch without a run state;
  - every `fr/<id>-blocked-<n>`: the work of a blocked FR, kept for a person (Boris,
    2026-12-03).
- `egon help` lists the command.

## Out of scope

- Old run states, briefs and session logs in `<git common dir>/egon/`.
- Branches on `origin`; the core deletes them in `finish` and `block`.
- Doctor naming the leftovers (FR 0012).

## Acceptance requirements

1. `egon cleanup` without `--yes` leaves the file system and the refs unchanged and lists every
   item it would remove and every item it keeps, each with its reason.
2. `egon cleanup --yes` removes a folder under `.egon/worktrees/` that git does not list and
   that holds only `.DS_Store`, and keeps one that holds another file.
3. It removes the clean worktree of an FR whose run state is `complete` or `blocked`, and keeps
   the worktree of an FR that is `running`, `waiting_input`, `waiting_approval` or `failed`, and
   any worktree with uncommitted changes.
4. It deletes a local `fr/<id>` branch only when no worktree has it checked out, `origin` does
   not have it, and the FR's run state is `complete`. It never deletes `fr/<id>-blocked-<n>`.
5. It never touches `.egon/worktrees/base`.
6. It runs `git worktree prune` after removing.
7. It is refused inside a session, and while another living process holds the run's lock.
8. `npm test`, `npm run typecheck` and `claude plugin validate .` are green, and the PR
   description maps every requirement to its evidence.

## Test requirements

- T1: A repository with a folder `.egon/worktrees/0005` that holds only `.DS_Store` and is not a
  worktree → without `--yes` the list names it as to remove and the folder still exists; with
  `--yes` it is gone.
- T2: The same folder with a file `notes.txt` → kept, the list names the file; not removed with
  `--yes`.
- T3: Worktrees of an FR with status `complete`, one with `failed` and one with `running` →
  `--yes` removes only the first; the list names the others with their status.
- T4: A worktree of a `complete` FR with an uncommitted change → kept, the list names the change.
- T5: Local branches `fr/0005` (FR `complete`, gone on origin), `fr/0006` (FR `complete`, still
  on origin), `fr/0007` (no run state), `fr/0008` (FR `blocked`, gone on origin) and
  `fr/0002-blocked-1` (FR 0002 `blocked`, gone on origin) → `--yes` deletes only `fr/0005`; the
  list names `fr/0002-blocked-1` as the work of a blocked FR.
- T6: `.egon/worktrees/base` exists → it is in neither list as to remove and still exists after
  `--yes`.
- T7: With `EGON_SESSION` set, `egon cleanup` is refused like the other writing commands.
- T8: With the lock held by a living process of the same host → refused, nothing removed.

## Stop conditions

- Ask before removing anything in a case the lists above do not name.

## Owner checklist

None.

## Implementation notes

Built by hand in this repository on request (Boris, 2026-12-03), not by a run of egon; checked with `npm test`, the type check and `/code-review`.

Changed while building (Boris, 2026-12-03): the review found that `fr/<id>-blocked-<n>` is the
kept work of a blocked FR, not a branch to clean up; requirement 4 and T5 now keep it, and a
local `fr/<id>` goes only when its FR is `complete`.

Outside `touches`: `core/sessions.ts`, where `cleanup` joins `WRITING_COMMANDS`, the deny rules of every session; a test keeps that list equal to the commands that write. And `docs/whats-next.md`, which names the core's commands.

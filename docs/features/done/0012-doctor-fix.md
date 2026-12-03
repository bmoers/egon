---
id: "0012"
title: egon doctor --fix repairs what keeps egon run from running
origin: owner
depends_on: ["0011"]
touches:
  - core/doctor.ts
  - core/commands/doctor.ts
  - core/frctx.ts
  - core/worktree.ts
  - core/cleanup.ts
  - test/doctor.test.ts
  - test/run.test.ts
new_dependencies: []
---

## Goal

When `egon run` cannot go on because of the local state of the repository, a person runs
`egon doctor --fix` and egon repairs it, as far as the repair is local, safe and can run again
without harm. Everything that needs a person's decision, a login or GitHub stays a finding with
its instructions, as today.

## Context

`egon doctor` (`core/doctor.ts`) only reads: it reports each finding with a `fix` text, and
`/egon:setup` carries out fixes after the person's yes. A run on a client project on
2026-12-02 stopped with "FR 0002 has no worktree at …/.egon/worktrees/0002" (from `openFr` in
`core/frctx.ts`). The fix was one command by hand:
`git worktree add .egon/worktrees/0002 fr/0002`. Doctor did not report the missing worktree at
all; it looks at the run state only for a halt, Failed FRs and the lock. Doctor's check `git
exclude` reports missing entries in `<git common dir>/info/exclude` with a `printf` command to
run by hand. A stale lock of a dead process needs no fix: `acquireLock` in `core/runstate.ts`
takes it over. FR 0011 adds `egon cleanup`, which lists and removes leftovers of finished FRs.

## Scope

- A new check in doctor's area `run state`: for every FR that is `running`, `waiting_input` or
  `waiting_approval`, its worktree exists, git lists it as a worktree, and it is on `fr/<id>`.
  Otherwise an error naming the FR, with the fix `egon doctor --fix` when `--fix` can repair it.
- `egon doctor --fix` repairs, then runs the checks again and prints them:
  - **A missing worktree** of such an FR: `git worktree add` at the path of its run state on
    `fr/<id>`, from the local branch, or from `origin/fr/<id>` when only that exists. A folder at
    the path that git does not list and that holds only macOS's own files is removed first.
  - **Missing entries** `.egon/` and `.claude/egon.local.md` in `<git common dir>/info/exclude`:
    appended, each once.
- Before the checks, `--fix` prints one line per repair it made, and one per repair it could not
  make, with the reason.
- `--fix` is refused inside a session and while a living process holds the run's lock; it holds
  the lock while it repairs. `egon doctor` without `--fix` stays read-only.
- A warning in doctor when `egon cleanup` would remove something: the number of items and the
  fix `egon cleanup`. Doctor does not remove them, with or without `--fix`.
- When `openFr` refuses because an FR has no worktree, its message names `egon doctor --fix`.
- The header comment of `core/doctor.ts` says what `--fix` repairs and what it never touches.

## Out of scope

- Lifting a halt or a Failed FR: that is `egon resume`, a person's decision.
- Installing tools, logins, tokens, the Keychain, notification permissions, GitHub settings, the
  profile and the agent configuration: these stay instructions.
- A worktree on the wrong branch, and a folder with files of its own at the worktree's path:
  reported, never repaired.
- `/egon:setup` offering `--fix`: a later change.

## Acceptance requirements

1. For an FR that is `running`, `waiting_input` or `waiting_approval` and has no worktree, or
   only a folder git does not list, `egon doctor` reports an error naming the FR and
   `egon doctor --fix`, and changes nothing.
2. `egon doctor --fix` recreates that worktree on `fr/<id>`: from the local branch, or from
   `origin/fr/<id>` when only that exists. It removes a folder in the way only when it holds
   nothing but macOS's own files.
3. A folder with other files at the path, and an FR with neither a local nor an `origin` branch,
   stay as they are and remain errors with the reason.
4. `--fix` appends the missing entries to `<git common dir>/info/exclude`, each once; a second
   `--fix` appends nothing.
5. A halt, a Failed FR and every other finding are unchanged after `--fix` and still reported.
6. `--fix` prints one line per repair made or not made, then the checks after the repairs; it is
   refused inside a session and while a living process holds the run's lock.
7. Doctor warns with the number of items when `egon cleanup` would remove something, and names
   `egon cleanup`; it removes none of them.
8. When `egon run` stops because an FR has no worktree, its output names `egon doctor --fix`.
   `npm test`, `npm run typecheck` and `claude plugin validate .` are green, and the PR
   description maps every requirement to its evidence.

## Test requirements

- T1: FR 0001 `waiting_approval`, its worktree folder deleted and pruned, the local branch
  `fr/0001` present → `egon doctor` reports an error in `run state` naming 0001 and
  `egon doctor --fix`, and the folder is still missing. `egon doctor --fix` → `git worktree list`
  shows `.egon/worktrees/0001` on `fr/0001`; the checks after it report no error for 0001.
- T2: As T1, the local branch deleted, `origin/fr/0001` present → `--fix` creates `fr/0001` at
  the commit of `origin/fr/0001` and the worktree on it.
- T3: As T1, at the path a folder git does not list holding only `.DS_Store` → replaced by the
  worktree. With a file `notes.txt` in it instead → unchanged, the error names `notes.txt`.
- T4: As T1, with neither `fr/0001` nor `origin/fr/0001` → nothing changed, the error remains
  with the reason.
- T5: `info/exclude` without both entries → `--fix` appends both; a second `--fix` leaves the
  file byte for byte the same.
- T6: A halt and an FR `failed` → after `--fix` both are still in the run state and still
  reported.
- T7: With `EGON_SESSION` set, `egon doctor --fix` is refused; `egon doctor` still runs.
- T8: With the lock held by a living process of the same host, `egon doctor --fix` is refused and
  changes nothing.
- T9: A folder under `.egon/worktrees/` that `egon cleanup` would remove → doctor warns, names
  one item and `egon cleanup`; the folder still exists after `--fix`.
- T10: `egon run` with an FR in progress whose worktree is missing → its output contains
  `egon doctor --fix`.

## Stop conditions

- Ask before repairing anything beyond the two repairs named in Scope.

## Owner checklist

None.

## Implementation notes

Built by hand in this repository on request (Boris, 2026-12-03), not by a run of egon; checked with `npm test`, the type check and `/code-review`.

`egon run` stops with an error when an FR has no worktree (`openFr` throws); T10 checks that error's message, which the CLI prints as `egon run: …`. With `--json`, `--fix` prints `{ repairs, checks }`; without `--fix` the JSON stays the list of checks that `/egon:setup` reads.

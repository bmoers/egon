# ADR-012: Building an FR in conversation

**Status:** Accepted (Boris, 2026-12-18), after the open points of the draft were decided and
the live check passed (section 5); built on 2026-12-18, with the changes of that day marked\
**Date:** 2026-12-18\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon, every project with attended operation\
**Origin:** a use case of Boris (2026-12-18): plan with egon because its FRs and specs come out
well, then have Claude build the FR in the same conversation, without `egon run` in another
shell

## 1. Context

- Today an FR is built only by `egon run`: the core reserves `fr/<id>`, starts a `build`
  session as a `claude -p` child process with a fixed command, runs its checks, finalizes,
  starts an independent `review` session, pushes, opens the PR and merges after the gate
  (ADR-002, ADR-004 §2.4).
- The FR comes out of a conversation (`/egon:new`, ADR-003 §2.3), with the specs read first
  (ADR-011 §2.9). At its end the person knows the FR well, and so does the conversation. Some
  want to go on building right there: look at it as it grows, steer it, decide on the spot.
- Built in a conversation without egon, the FR loses what egon does after the build:
  - **The specs fall behind.** The core writes them from the FR's requirements in `finalize`,
    word for word (ADR-011 §2.5). Without it, every later FR is written against specs that no
    longer say what the system does; `/egon:specs` can catch up, a capability at a time, at the
    cost of a conversation each.
  - The FR stays in `draft/` or `ready/`, without `## Implementation notes`; in `ready/`,
    `egon run` would take it again.
  - Tests first, scope, no weakening, the agent configuration untouched, `verify` in the core's
    env: rules of the core (ADR-004 §2.4 no. 3, §2.5), none of them checked.
  - No independent review: the conversation that wrote the code would also judge it.
- A conversation is not a session of the core. It runs with the person's own Claude Code: their
  plugins, their model, their permission mode, their `gh` login and Keychain, none of the
  isolation of ADR-002 §2.5. The core cannot hold it to a rule while it runs; it can check what
  comes out.
- Skills started by a person already hand their result to the core, which opens a pull request:
  `egon ready`, `egon specs`, `egon design`, `egon update` (ADR-006 §2.6,
  `core/steps/propose.ts`).

## 2. Decision

### 2.1 `/egon:implement <id>`

A skill a person starts in their own Claude Code session. Claude builds the FR there, with the
person; the core reserves the FR before, and checks, finalizes, reviews, publishes and merges it
after. The rules are the build session's; what differs is who is present and where the core
checks.

| Step                   | `egon run`                                    | `/egon:implement`                                                        |
| ---------------------- | --------------------------------------------- | ------------------------------------------------------------------------ |
| Start                  | the core takes the FR from `ready/`           | a person names the FR, in `draft/` or `ready/` (2.2)                     |
| Reservation, worktree  | `reserve` (ADR-004 §2.4 no. 1)                | the same, by `egon implement start <id>`                                 |
| Build                  | session `build`, isolated, deny rules         | the person's conversation in the FR's clone (`skills/build/`)            |
| Questions              | over a channel (ADR-008)                      | in the conversation; no channel                                          |
| Checks, finalize       | the core                                      | the same, by `egon implement finish <id>` (2.4)                          |
| Review                 | session `review`, fresh                       | the same session, started by `finish` (2.5)                              |
| Push, PR, CI           | the core                                      | the same, by `finish`                                                    |
| Fix round              | the `build` session, continued, at most N     | back to the conversation, no counter (2.6)                               |
| Merge                  | the core after `merge-gate`, per `merge`      | the same, by `finish` or `egon run` (2.7)                                |
| `post_merge`, `finish` | the core                                      | the same, by `finish` or `egon run`                                      |

### 2.2 Start

- `egon implement start <id>` refuses where the profile on `origin/<base>` says
  `implement: off` (2.9). It checks the FR as `egon ready` does (`egon validate` with the rules
  for `ready/`), then reserves `fr/<id>` on origin through the API exactly as `reserve` does:
  only HTTP 201 is a reservation. So `egon run`, here or on an autonomous Mac, never takes an FR
  that is built in a conversation, and two conversations never build one FR.
- **An FR from `draft/`** is allowed (Boris, 2026-12-18): the person hands it over by starting
  the build, the step ADR-001 §2.1 gives a human. It need not be on the base; the pull request
  then brings it straight to `done/`. An FR in `blocked/` only as in `egon ready`, after a
  person changed what its `## Blocked` names.
- The worktree is the core's, `.egon/worktrees/<id>` on `fr/<id>` from `origin/<base>`, with
  `setup` run and the baseline of the agent configuration taken (ADR-004 §2.3). **The
  conversation works in the FR's clone**, `.egon/work/<id>`, where a build session works
  (ADR-010 §2.4, `core/work.ts`): the worktree is the copy the core checks, finalizes and pushes
  from, and nobody else works in it; the core takes the clone's branch as after a session.
  Corrected on 2026-12-18 while building it: the draft named the worktree. The person's checkout
  stays as it is. The conversation writes only below the clone's path, which `start` prints.
  Claude Code treats that path as the checkout and loads its `CLAUDE.md` once it reads a file
  there (section 5).
- The FR's text is kept in the run state as it was handed over, as the profile is (a snapshot):
  an FR in `draft/` of the checkout alone is not on the base, and the review must judge the text
  the build was handed. `finish` takes the file of the checkout again, checks it with
  `egon validate`, and keeps the new text: a person may change the FR while it is built (2.3).
  The checkout's file counts where the person wrote or changed it; an unchanged copy of the
  checkout's commit yields to the base's text, which `start` and `finish` fetch first (2026-12-18,
  after the code review).
- `egon implement exec <id> <command>` runs `setup`, `verify` or `uat` in the clone as
  `egon exec` does in a session: the same env, the same time limits, and only its result counts.
  `egon exec` itself stays a command of sessions, found by `EGON_WORK`.
- The run state records the FR with the mode `conversation`, so `egon status`, the page and
  `egon doctor` see it. `egon run` starts no session for it: until the person hands it over, it
  waits for the person, and after that it carries it on as `finish` does (2.4). The queue is
  serial (ADR-002 §2.3): while an FR is built in conversation, `egon run` on this machine takes
  no other.
- Attended only (ADR-002 §2.5): the conversation is the person's, on their machine.
- **A reservation of another machine** (Boris, 2026-12-18): a run that finds `fr/<id>` on
  origin without run state of its own, without a local branch `fr/<id>` and without the FR's
  worktree or clone takes it as an FR in work elsewhere, a conversation or a run on another
  Mac. It says so once, leaves it, and the queue goes on. Until then such a branch made the FR
  Failed ("run state missing") and held the queue; where the local branch or a folder of the FR
  is there, the run state was lost here, and that stays Failed.
- **A step towards ADR-013:** the rule above is the part of ADR-013 §2.5 this ADR needs, so a
  conversation does not make another machine's run Failed, read from what lies here. ADR-013,
  once built, replaces it: its reservation commit names the instance (§2.4), so a reservation of
  this instance whose run state was lost is told apart by that commit, not by a branch or folder
  left here, and is named instead of Failed; nothing of the rule above is undone. Built with
  FR 0024: the rule above now holds for a branch without a reservation commit alone.

### 2.3 Building

- The skill reads `skills/build/SKILL.md` and follows it from `egon brief` on: tests first, in
  a commit of type `test` alone; `## Approach` binds; only paths in `touches`; no weakening;
  never the FR's specs, `.claude/`, `CLAUDE.md`, `AGENTS.md`, `.mcp.json`; `egon exec verify`
  and `egon exec uat` are what count. Two things differ:
  - **A question goes to the person in the conversation**, not as a structured status. The
    person answers it there.
  - **The FR stays the measure.** A decision taken in the conversation that changes what the
    FR asks for goes into the FR before `finish`, by the person or on their word; the review
    sees only the FR (2.5). The skill names such a decision when it notices one. Where a stop
    condition applies (ADR-005), the skill names it, and the person decides: change the FR, or
    `egon implement cancel <id>` (2.8).
- The model and effort are the person's session's; `sessions.build` does not apply.
- The skill never pushes, calls `gh` or opens a pull request: its `allowed-tools` name only the
  core's commands. **That is a rule in a prompt** and nothing more: the person's session can do
  all of it. What the core needs it checks in `finish` (2.4); what reaches GitHub past the core
  comes with the person's login and is the person's doing.

### 2.4 `egon implement finish <id>`, step by step

`finish` never waits (Boris, 2026-12-18). Each call reads the FR's run state, goes as far as it
can now, and ends saying where the FR stands and what it waits for; the next call goes on from
there. The skill calls it when the build is done, and again after a while when it waits for CI;
the person can call it too, and `egon run` carries a handed-over FR on the same way. While an
`egon run` holds the project's lock, `finish` refuses and says so (Boris, 2026-12-18): one
process works on the run state at a time; `egon implement exec` holds it too. While the queue is
halted (ADR-005), `finish` refuses as `egon run` does. Once a person merged the FR's PR, `finish`
makes no hand-over and goes on with what follows the merge (2.7). After its steps the clone takes
the core's commits (finalize, a catch-up), so the person's next commit builds on them; added on
2026-12-18 after the code review. The steps, each as in `egon run`:

0. The hand-over: the FR's text from the checkout, checked and kept (2.2), and the clone's
   branch taken into the worktree, as after a build session.
1. The worktree is clean; the commits are Conventional Commits without a CI skip marker, and the
   branch's first one carries the tests alone, with type `test` (ADR-004 §2.4 no. 3).
2. `verify` in the core's env (ADR-002 §2.5), and with `local` in `test_env` the cycle `up`,
   `uat`, `down` (ADR-004 §2.2). `scope` against `touches`; the agent configuration against its
   baseline. Whatever fails goes back to the conversation as the text the core prints; nothing
   is pushed. A secret is the review's to find (`/security-review`), as in `egon run`.
3. `finalize`: the FR to `done/`, `## Implementation notes`, the specs and their index from
   the base (ADR-011 §2.5), one commit. The `metrics` block gets `build: conversation`; it
   counts tokens and cost of the core's sessions only, since the core never sees the
   conversation's.
4. Session `review` on that commit (2.5).
5. Findings: back to the conversation (2.6). None: push `fr/<id>` with an explicit refspec,
   never forced, and open the PR with the review's title, its evidence and the section "Built
   in conversation" with who started it.
6. CI, and with `remote` in `test_env` the deployment and `uat` against it (ADR-004 §2.2). Still
   running: `finish` ends here and says so. Red: back to the conversation.
7. `merge-gate` and `merge` per the profile's `merge` (2.7), then `post_merge` and `finish` of
   ADR-005.

A call that finds nothing new to do says what the FR waits for and changes nothing. A push the
conversation made itself to `fr/<id>` is a state the core did not make: it refuses, as it does
with a ref that looks wrong in a run, and names it.

### 2.5 The review stays independent, always

The review is the session `review` of ADR-004 §2.4 no. 5, started by the core with its isolation
and its brief: it sees the FR, the diff and the check results, never the conversation. That is
what ADR-002 §2.1 calls independent, and it is the one judge the conversation cannot be. It runs
on every commit `finish` would publish, with the rule of ADR-004 §2.7 for a follow-up review; the
person cannot skip it (Boris, 2026-12-18).

**A question of the review is a finding** (Boris, 2026-12-18): it says the FR is unclear, and the
answer belongs in the FR, not in a channel. `finish` shows it to the person; the person changes
the FR or has it changed on their word, and the next `finish` keeps the new text and reviews it
again. No channel and no answer: the FR stays the only measure.

### 2.6 Fix rounds

- Findings of the review, a red check of `finish` and a red CI go back to the conversation:
  `finish` prints them, and the skill shows them to the person and fixes them there. Then
  `finish` again: `finalize` writes notes and specs anew from the base, the review runs again,
  and a pushed branch gets a further commit, never a force push.
- No counter of fix rounds: the person is present and decides when to stop. The review's
  `stop` is named to the person, never moved to `blocked/` by the core (2.8).
- A base that moved on is caught up as in `egon run` (ADR-004 §2.7); a conflict goes to the
  conversation.

### 2.7 Merge as the profile says

- The FR is merged as the profile's `merge` says (Boris, 2026-12-18): with `merge: auto` by the
  core after `merge-gate`, with `--match-head-commit`, as any FR. Every case in which an FR of
  `egon run` waits for a person waits here too: `merge: manual`, a path under CODEOWNERS, the
  agent configuration, an owner checklist, the unprotected values of ADR-006 §2.1.
- **Why the gate holds:** it rests on what the core checked itself, the independent review, CI
  and the rules of `main`, and all of them are the same here. What differs is that the build
  ran with the person's rights; that is the residual gap of attended operation (ADR-002 §2.5,
  H1), which a project accepts by running attended at all, and the person was present.
- Whoever merges, `post_merge` and `finish` follow by the next `finish` or `egon run`.

### 2.8 Cancel

`egon implement cancel <id>` gives the FR up as egon lets go of an FR merged without it
(`releaseFr`): it closes an open PR with a comment that says so, removes the reservation on
origin, keeps the local commits as `fr/<id>-blocked-<n>`, the name `block()` gives the work of a
blocked attempt (ADR-005) and `egon cleanup` never deletes, removes the worktree and the clone
where they are clean, moves the run state aside, and leaves the FR where it was. Only a person
starts it. Nothing is moved to `blocked/`: the person was there and knows why. Changed while
building it (2026-12-18): the draft named the branch `fr/<id>-cancelled-<n>`, a name `egon
cleanup` would not know.

### 2.9 The profile's `implement`

`implement: on | off` in `.claude/egon.md`, default `on` (Boris, 2026-12-18). With `off`,
`egon implement start` refuses. Read from `origin/<base>` as the whole profile is, so an FR
branch cannot turn it on. A project with production access, which runs only autonomously
(ADR-002 §2.5), sets `off`. `egon doctor` names the value.

### 2.10 What does not change

- The hard rules of `CLAUDE.md` and ADR-005, ADR-006: egon never merges by bypass, never tags,
  never touches production; secrets never get pushed; the agent configuration is a human's.
- The core's checks are the same code as in `egon run`; `/egon:implement` adds no check of its
  own and relaxes none.
- `egon run` and its sessions stay as they are.

## 3. Alternatives

| Alternative                                                    | Why not                                                                                                                                        |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Build by hand in the conversation, then `/egon:specs`          | Works today, without a change. The specs catch up by a conversation per capability, nothing is checked, the FR has to be moved by hand.        |
| The conversation finalizes itself: moves the FR, writes specs  | The specs follow the FR word for word because code writes them (ADR-011 §2.5); in a prompt, that would be a rule that holds by persuasion only |
| The conversation starts `egon run` itself                      | Builds in another session again, which is what the person wants to avoid                                                                       |
| The person's checkout on a branch instead of a worktree        | Mixes the person's own work with the FR's; the core's checks and `finalize` assume its worktree                                                |
| No review, or one the person may skip                          | The conversation's code would pass its own judge; the evidence per requirement would be missing from the PR                                    |
| Only a person merges, whatever `merge` says                    | The gate's checks are the same as in `egon run`; the build's rights are the accepted gap of attended operation (2.7)                           |
| `finish` waits for CI and merges in one call                   | A Bash call in the conversation ends after ten minutes at most; a call that is stopped while it waits needs a second one anyway (2.4)          |

## 4. Consequences

- Planning and building in one conversation, with the person steering; the specs stay what the
  system does, the review stays independent, and the FR is merged as any other.
- The core gets the commands `egon implement start`, `finish` and `cancel`, a mode
  `conversation` in the run state, the profile key `implement`, and a skill. `finish` reuses
  `verify`, `scope`, `finalize`, `review`, `publish`, the CI wait and the merge as they are; the
  work is in their order and in the run state, not in new checks.
- `egon run` learns to leave an FR of mode `conversation` alone until its PR is published, and
  to carry it on from there.
- The build runs with all of the person's rights, as any work of theirs in Claude Code does.
  The core sees only its result. A project for which that is not acceptable sets
  `implement: off`.
- The cost of a build in conversation is not in the FR's metrics; only the review's is.
- The build skill serves two readers, the session of the core and a conversation; a change to
  it is checked against both.

## 5. Decisions and what is left

Decided by Boris on 2026-12-18:

| Point                    | Decision                                                      |
| ------------------------ | ------------------------------------------------------------- |
| An FR from `draft/`      | allowed (2.2)                                                 |
| Review on every `finish` | always, not to be skipped (2.5)                               |
| Merge                    | as the profile's `merge` says (2.7)                           |
| Waiting for CI           | `finish` goes step by step and never waits (2.4)              |
| A switch in the profile  | `implement: on \| off`, default `on` (2.9)                    |
| Name                     | `/egon:implement`, next to the core's `/egon:build`           |

**The live check**, 2026-12-18, Claude Code 2.1.350, Sonnet, `claude -p` with the owner's full
setup (user settings, plugins, hooks) in a throwaway repository below `~/Apps` with a worktree at
`.egon/worktrees/0001` on `fr/0001`, `.egon/` in `.gitignore`; the working folder the checkout.
The conversation works in the clone `.egon/work/<id>` instead (2.2), a repository of its own below
the same `.egon/`; Claude Code goes by the path, and that is not checked live:

- **The worktree is treated as the checkout.** The same five calls (Read, Edit, Write, a
  `git -C <worktree> add` and `commit`, `cd <worktree> && node …`) gave the same result below
  the worktree as at the checkout's root, in each mode:

  | Mode          | Read | Edit, Write | Bash (`git commit`, `node`) |
  | ------------- | ---- | ----------- | --------------------------- |
  | `acceptEdits` | ok   | ok          | refused, as at the root     |
  | `auto`        | ok   | ok          | ok, as at the root          |
  | `default`     | ok   | refused     | refused, as at the root     |

  `claude -p` cannot prompt, so a refusal there is a prompt in a conversation. In `auto` the
  commit landed on `fr/0001`.
- **Both `CLAUDE.md` files load:** the checkout's at the start, the worktree's after the first
  Read below it, as a system reminder (docs: "How CLAUDE.md files load", subdirectories under
  the working folder load on demand). The worktree's is the base's at the reservation, and an
  FR never changes it (`touches`, the agent configuration), so it says the same as the
  checkout's when the checkout is up to date, and the newer one when not.
- **Only the checkout's project skills:** a skill in the worktree's `.claude/skills/` did not
  appear after the Read; the one of the same name from the checkout stayed. `/egon:implement`
  and the build skill come from the plugin, not from the project.
- By the way: in a repository below Claude Code's own temporary folder
  (`/private/tmp/claude-<uid>/…`) the project's `CLAUDE.md` did not load at all; a live check
  of instructions belongs below the home folder.

Nothing found in the check changes a decision above.

### The first live run, 2026-12-19

v0.45.2 pinned and installed in `bmoers/egon-sandbox-open` (`merge: auto-unprotected`,
`required_checks: [ci]`, `test_env: none`, Bun), FR 0007 from `blocked/`, where `egon run` had
stopped it with stop 6: its script line in `package.json` was outside `touches`. Over Remote Control
no new session could be started, so a Claude Code conversation in egon's own repository (Opus,
`auto`) read `skills/implement/SKILL.md` of the cache and followed it, with `cd` into the sandbox.
Not checked therefore: the slash command in a session of the project, its `allowed-tools`, and the
project's `CLAUDE.md` loading there.

- `egon implement start 0007` reserved it (`fr/0007`, the reservation commit naming the instance)
  and made the clone `.egon/work/0007`. The copy in the checkout was unchanged, so the FR's text
  was the base's.
- The person's decision, taken by the conversation on Boris's word: `package.json` into
  `touches`, and the FR's goal and context brought in line, in the file of the checkout.
- In the clone: the test of R1.1 committed alone and red, then the code; `egon implement exec 0007
  verify` 19 green.
- `finish --summary …`: "handed over: round 0 at 75218f9, with the FR text as it is in the
  checkout"; finalize moved the FR from `blocked/` to `done/` with the new `touches`, without
  `## Blocked`, and `build: conversation` in its notes; the review (Sonnet, medium) gave no
  finding in 24 s for 0.20 USD; the app opened #19 with "Built in conversation" and the summary
  under "How it was built". Then it waited for `ci` and ended.
- The second `finish`, 1.5 minutes later, merged #19 as the app; the third did the checks after
  the merge and finished it. 46 s from start to hand-over, about three minutes to the merge.
- **The edited copy stayed in the checkout:** `conversation.local` is set at `start` only, where
  the copy differs from the base. Changed after that, it was handed over but never remembered,
  so it stayed after the merge, and `git pull` and `egon sync` refused. Since then the hand-over
  records it.
- **The notice of the merge said "the run continues with the queue"**, which `finish` never does.
  Since then it says "nothing to do".
- A `finish` after the first prints "handed over: round 0 at <sha>" with the finalize commit
  again, while nothing new was handed over. It changes nothing; left as it is.

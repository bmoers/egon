# ADR-005: Stop conditions, status and cleanup

**Status:** Accepted\
**Date:** 2026-11-30\
**Updated:** 2026-12-01, after the concept review;
2026-12-11, the test stages of ADR-004 §2.2 in 2.3 and 2.4; merging without protection in 2.3;
2026-12-14, red CI egon cannot explain or fix is a question first; stop 12; an FR done by hand
is let go, and a closed PR waits for `resume --rebuild` or `--block` (2.1, 2.2, 2.3; Boris);
 2026-12-18, the reservation `fr/<id>` stays until the blocking PR is merged (2.2; ADR-013 §2.7,
 FR 0025; Boris);
 2026-12-24, an FR whose PR a person merged is finished, not let go, and egon sees a merged or
 closed PR while it waits for an answer too (2.2; FR 0049);
 2026-12-24, a red `uat` on the test system with the fix rounds used up is a question first (2.1,
 2.3; ADR-004 §2.7, FR 0038);
 2026-12-25, so are findings of the review with the fix rounds used up (2.1, 2.3; ADR-004 §2.7,
 FR 0046);
 2026-12-27, a stop is recorded before it is carried out, and the FR's own is put away once the FR
 is blocked (2.2; FR 0043);
 2026-12-28, a block that was cut off takes up its own earlier try (2.2; FR 0050);
 2026-12-28, a worktree or a clone with uncommitted changes stays and does not keep a merged FR from
 being finished (2.4), and the same unexpected end three times in a row makes its FR `Failed` (2.3;
 FR 0058)\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon, every project\
**Origin:** the build process of the first client project (chosen by Boris); adapted from the
ADRs of an earlier project

## 1. Context

egon merges on its own and halts only on stop conditions. The list must be narrow enough that
it does not halt all the time, and complete enough that it never reads a requirement in its
own favor. Questions are not a stop as long as they are answered (ADR-008).

## 2. Decision

### 2.1 General stop conditions

They apply to every FR; an FR can name more in `## Stop conditions`. A session reports a stop
condition with its number and evidence; the core carries it out.

1. The FR is ambiguous, and a question does not resolve it.
2. A requirement or scenario of the FR (a test or acceptance requirement in the earlier form,
   ADR-011 §2.7) would have to change, or its `## Approach` cannot work, even if the answer to a
   question suggests it.
3. A contract or decision of the project (for example `docs/contracts/`, `docs/architecture/`)
   would have to change without the FR naming it in `touches`. If the FR names it, it is not a
   stop: the PR waits for the owner's review (ADR-006).
4. A dependency, a binary, an Action, a secret or a permission would be needed that is not
   listed in `new_dependencies`.
5. A dependency, including an indirect one, has a license outside the project's allowed list.
6. A path outside `touches` would have to change, or the branch has changed the agent's
   configuration (ADR-004 2.3).
7. The fix loop is exhausted (ADR-004). Not when red CI or a red `uat` on the test system is
   what is left: the core asks a person first (2.3). Findings of the review are a question first
   too, and stop 7 follows when the person answers it with block.
8. A secret is in the diff that the FR does not require as test data, or the security review
   has a finding that survives triage against the FR and cannot be fixed within the FR
   (ADR-004 2.6).
9. The check after the merge fails, or a run on `main` after the merge is red (ADR-006). Then
   no next FR starts.
10. A UI would need a component, a token or a screen that is not confirmed in the design
    system (ADR-007).
11. A question stays unanswered for `limits.answer_hours` (ADR-008).
12. A person chose to block the FR: in answer to the core's question about a check that stays
    red and that egon could neither explain nor fix, or about a `uat` on the test system that is
    red with the fix rounds used up, or with `egon resume <id> --block` after closing its pull
    request without a merge (2.2, 2.3). Only the core sets it, like 7, 9 and 11.

### 2.2 What a stop triggers

| Where                   | Action                                                                                                                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| before the first push   | FR to `blocked/` with an appended `## Blocked` (reason, finding, what it takes to go on), as a PR of its own without code; the reservation `fr/<id>` stays on origin until that PR is merged, then it is deleted |
| with an open PR         | FR to `blocked/` as above; once the run state says `blocked`, close the PR with the reason as a comment (the commits stay reachable through the PR); `fr/<id>` stays and goes as above                           |
| after the merge (no. 9) | move nothing; record the halt of the queue as a file in the run state, report                                                                                                                                    |

The reservation outlives the block until the FR lies in `blocked/` (Boris, 2026-12-18; ADR-013
§2.7): as long as the blocking PR is open the FR is still in `ready/`, and without `fr/<id>`
another instance would take it as eligible. The core deletes the branch only while it is its own.

**A stop can be cut off anywhere** (FR 0043): by a fetch that hangs, a GitHub that refuses, a run
that is stopped. So it is carried out in this order, whoever starts the block, the run or a
person's command:

1. The stop is recorded in the FR's run state (its condition, its evidence, what it takes to go
   on), before anything changes.
2. The blocking PR: fetch, the branch `fr/<id>-block` from the base with its one commit, which is
   noted with the recorded stop, the push, the PR.
3. The run state says `blocked`, with the stop and that PR, and the record of 1 goes. The run
   sends its notice.
4. The FR's own is put away: its PR gets the reason as a comment and is closed, its worktree and
   the agent's clone go when they hold no uncommitted change, its local branch `fr/<id>` becomes
   `fr/<id>-blocked-<n>`.

Cut off before 3, the FR keeps its status, PR, worktree, clone and branch. The run's next look
carries the recorded stop out again, right after its looks at the FR's PR and its reservation,
which decide first as for every FR; no session, no check and no question comes before it. Cut
off after 3, each look at the blocked FR first does what is left of 4, at the latest before the
reservation goes. Where a person merged the FR's PR before egon closed it, nothing is put away:
egon closes the blocking PR and finishes the FR, as after every merge of its PR. A block a
person starts with `egon resume <id> --block` after closing the blocking PR is recorded and
carried out again in the same way; nobody is asked a second time. An FR whose blocking PR is
open is not blocked again. An FR built in conversation is never blocked by a run and gets no record
(ADR-012 §2.6).

**A block that was cut off takes up its own earlier try** (FR 0050), so that the FR ends with one
blocking PR. The worktree of `fr/<id>-block` and the local branch are made anew, also over a
commit that try did not finish. On origin, egon knows its own try by the commit noted in the run
state alone, never by a name, a message or a title: where `fr/<id>-block` is at that commit,
nothing is pushed, that commit stays the head also when the base has moved, and an open PR from
the branch is the blocking PR. Where origin has no such branch, the commit is made anew from the
base as it is then. Another stop for the same FR replaces the record without its commit, and takes
up nothing on origin. Any other branch `fr/<id>-block` on origin is a person's to look at and
remove, and so is a worktree of it with a change other than the FR's own file on its way to
`blocked/`: the block ends with an error that names it, without a force push and without deleting
anything, and so does every later look until it is gone.

Always: a notice over the channels (ADR-008), an entry in the run state, no further attempts
at this FR.

- A human brings an FR back from `blocked/` to `ready/` after changing it. egon never does on
  its own; `egon ready <id>`, started by that human, opens the pull request that moves it, without
  its `## Blocked`, and the human merges it (ADR-003 §2.3).
  Back in `ready/`, the FR starts anew from `main`: a new reservation, a new tests commit,
  counters at zero. The old local branch stays as `fr/<id>-blocked-<n>` until a human deletes
  it. `egon cleanup --kept` does so for a person once the FR lies in `done/` on the base
  (with `--yes`; without it the branches are only listed), and nothing else of egon's
  deletes it (Boris, 2026-12-22).
- Only a human lifts the halt after no. 9: `egon resume`. The merged FR that triggered it is
  then completed with `finish`, without repeating `post_merge`. After red checks, the halt and
  its notice name the commands that re-run the failed GitHub Actions jobs
  (`gh run rerun <run> --failed`; a person runs them, egon never does), and `resume` looks at
  the checks of the merge commit first: while one is red or still running, it refuses and says
  so. `egon resume --accept-red` lifts the halt anyway, for a red that only a later FR can fix
  (Boris, 2026-12-02). After a red `post_merge` command, the person's word counts.
- **An FR done by hand is let go** (Boris, 2026-12-14). When an FR with run state lies in
  `done/` on the base and no PR of it was merged, the run closes its open PRs with a word why,
  removes its worktree, clone and blocking PR's branches, deletes `fr/<id>` on origin, keeps the
  local branch as `fr/<id>-blocked-<n>` and the run state beside it, as after a blocking PR, says
  so in one line and goes on with the queue. Until then such an FR held the queue on its closed
  PR, every round, and no command let it go (a client project, 2026-12-14). An FR whose PR a
  person merged on GitHub is not let go but finished, as one egon merged: the check after the
  merge, then `finish`. egon sees that merge at its next look, and also while it waits for an
  answer about the FR: the question ends (ADR-008 §2.1), and stop 11 no longer applies.
- **A PR closed without a merge, the FR still in `ready/`:** the queue waits, and the notice names
  the person's two ways. `egon resume <id> --rebuild` lets the FR go as above, and the next run
  takes it anew from the base, counters at zero. `egon resume <id> --block` opens a blocking PR:
  stop 12 after a closed code PR, the stop it had after a closed blocking PR. Both refuse an FR
  whose PR is open or merged, or that lies elsewhere than in `ready/`. egon sees the closed PR
  while it waits for an answer about the FR too: the question ends without an answer (ADR-008
  §2.1), and the same notice follows, not stop 11.
- A human lifts an FR's `Failed` after fixing the cause: `egon resume <id>`. The counters
  stay. As long as an FR is `Failed`, `run` refuses and says how to go on; in autonomous
  operation, this keeps every launchd tick from trying again (Boris, 2026-12-01).

### 2.3 Not a stop, but a status

| Case                                                                                                               | Status                                                                                           |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| A session asks a question                                                                                          | Waiting for Input; the question goes over the channels, the answer resumes the session (ADR-008) |
| Red CI egon cannot explain or fix: no log, the fix rounds used up, a CI round without a commit (ADR-004 §2.7)      | Waiting for Input; the core asks (re-run, one more round, block), the PR stays open              |
| Findings of the review are left with the fix rounds used up (ADR-004 §2.7)                                         | Waiting for Input; the core opens the PR and asks (one more round, block); block is stop 7       |
| `remote`: `uat` is red on the test system with the fix rounds used up (ADR-004 §2.7)                               | Waiting for Input; the core asks (`uat` again, one more round, block), the PR stays open         |
| The PR waits for a code owner's review                                                                             | Waiting for Approval; after the approval the merge gate again, then the merge                    |
| `merge: manual`, or `main` without protection (ADR-006)                                                            | Waiting for Approval; the human merges                                                           |
| `auto-unprotected*` on a base without protection: a path of the agent configuration, or of CODEOWNERS (ADR-006)    | Waiting for Approval; the human merges (CODEOWNERS paths not with `auto-unprotected-codeowners`) |
| Session crashed, tool missing, network down                                                                        | Failed; restart once, then report                                                                |
| Session or command over the time limit                                                                             | Failed; the core stops its own session and reports                                               |
| The account's usage limit reached                                                                                  | wait until the reset, report once; no restart, no fix                                            |
| A check ends without a result (cancelled, time limit, startup failure)                                             | Failed; report, no fix round; the human restarts it                                              |
| `remote`: no deployment of the commit in time, its URL outside `deploy_url`, or a test system that does not answer | Failed; report, no fix round (ADR-004 §2.2)                                                      |
| `remote`: another deployment took the instance during `uat`                                                        | Failed; the notice names the deploy job to run again, then `egon resume <id>` (ADR-004 §2.2)     |
| `local`: `down` is red                                                                                             | a notice; the result of `uat` stands, and the next `down` tries again (ADR-004 §2.2)             |
| The run state is missing for a started FR                                                                          | Failed; report, set nothing to zero (ADR-001)                                                    |
| The same unexpected end of the run three times in a row on one FR (FR 0058)                                        | Failed with that error; report, attended and autonomous, and wait for `egon resume <id>`         |

### 2.4 After the merge: `finish`

Run `down` once more (with `local` in `test_env`; no instance outlives its cycle, but one may be
left, ADR-004 §2.2), remove the worktree and the agent's clone (never with uncommitted changes),
delete the local and the remote branch. `block` runs `down` the same way before it removes the
worktree. Then the core reports what the FR's `## Owner checklist` names for after the merge, if
anything (ADR-003).

**A worktree or a clone with uncommitted changes stays, and the FR is finished all the same**
(FR 0058). egon leaves the folder as it is, does the rest of the step, sets the FR `complete` and
goes on with the queue; the local branch `fr/<id>` stays only while a worktree that stayed has it
checked out. The person is told once, by one event `left` and one notice after `merged`, with the
folder, its first ten changes and the way on: `egon cleanup` (autonomous `egon host do cleanup`)
shows the folder, and removes it once its changes are gone. Telegram sends this notice too, without
a path or a file's name. Until then such a folder ended the run, and every later start ended at the
same line: one deleted file in a clone held a client project's queue for hours (2026-12-26). What a person
checked out in the worktree since does not matter either: merged, nothing is taken from it any more,
and egon moves no branch there. Commits made in it on no branch get one, `fr/<id>-kept-<n>`, before a
clean worktree goes, and the notice `merged` names it.
A finished FR that comes back to `ready/` is reserved again only once such a folder is gone.

**The core records which of its own commands changed the clone.** When it runs a command of the
profile in an FR's clone itself (`setup`, `verify`, `pr`, `uat`, `post_merge`, the local cycle), it
compares the clone's uncommitted changes with those before the command and keeps the new ones as an
event `clone-changed` with the command's name; the notice names the last such command. It is a
record only: the command's result stays what it is, and the clone is not put back.

## 3. Consequences

- egon never answers a session's question, and never one of its own.
- The client project: a blocking PR changes only `fr/`, which its scope gate allows for PRs
  without an FR. Whether such a PR also triggers a release is the client project's decision.
- What happens to an FR from the agent when a limit applies (the client project moves it to
  `draft/`) is settled in ADR-009.

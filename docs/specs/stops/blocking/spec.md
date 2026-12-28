# Blocking

> Started by FR 0043. Run /egon:specs to complete this spec with what was there before.

## Purpose

When a stop condition holds for an FR, egon blocks it: the FR moves from `ready/` to `blocked/`
through a pull request of its own that says why it stopped and what it takes to go on, and what
was built until then is kept for a person. This capability is how a stop is carried out, for the
people who find an FR in `blocked/`: they find its reason, its work and nothing half done, also
where the machine, the network or GitHub failed on the way.

Which conditions stop an FR, and how a person brings a blocked FR back, are decided elsewhere.
Here is what egon does from the moment a stop holds until the FR lies in `blocked/`.

## Requirements

### Requirement: A block touches nothing of the FR's own until the run state says blocked

A block first does everything that makes the FR blocked and can fail for a reason outside egon:
it fetches origin, makes the branch `fr/<id>-block` from the base with the one commit that moves
the FR from `ready/` to `blocked/` and appends `## Blocked`, pushes it, opens the blocking pull
request, and writes into the run state that the FR is `blocked`, with the stop and that pull
request. Only then, in the same go, the FR's own is put away: the FR's pull request, where it
has one, gets the reason as a comment and is closed, its worktree and the agent's clone are
removed where they hold no uncommitted change, and its local branch `fr/<id>` becomes
`fr/<id>-blocked-<n>`. A block that ends before the run state says `blocked`, for whatever
reason, leaves the FR in the status it had, and its worktree, the agent's clone, the local
branch `fr/<id>` with its commits and the FR's pull request as they were. The order is the same
whoever starts the block, the run or a person's command.

#### Scenario: The fetch fails

- **WHEN** FR 0001, with commits on its local branch and no pull request, is blocked, and the
  fetch from origin fails
- **THEN** the block ends with an error, the run state of FR 0001 says `running`, git lists its
  worktree on `fr/0001`, the local branch `fr/0001` has its commits, no branch
  `fr/0001-blocked-1` exists, and no pull request was opened

#### Scenario: Blocked again after the fetch failed

- **WHEN** the fetch failed in a block of FR 0001, origin answers again, and FR 0001 is blocked
  again
- **THEN** the run state says `blocked`, there is one blocking pull request, and the FR's
  commits are on `fr/0001-blocked-1`

#### Scenario: The blocking pull request cannot be opened

- **WHEN** FR 0001 has an open pull request, and GitHub refuses to open the blocking pull
  request
- **THEN** the FR's pull request is open and has no comment that starts with `Blocked.`, and its
  worktree and its local branch `fr/0001` are as before

#### Scenario: A block that goes through

- **WHEN** FR 0001, with an open pull request and commits on `fr/0001`, is blocked and nothing
  fails
- **THEN** the run state says `blocked` and names the stop and the blocking pull request
- **AND** the FR's pull request is closed and has one comment that starts with `Blocked.`, the
  worktree is gone, and the commits are on `fr/0001-blocked-1`

### Requirement: A stop is recorded before it is carried out

Before a block changes anything, egon writes the stop into the FR's run state: its condition,
its evidence and what it takes to continue, whether a session reported the stop or the core came
to it itself (the fix rounds used up, a question nobody answered, a person's answer to block).
The record goes in the step in which the run state says `blocked`. While it is there, the run
carries that stop out at its next look at the FR, right after the two looks every FR in progress
gets first, at its pull request and at its reservation on origin, which decide as they do for
every FR. Nothing of the FR is built, checked, reviewed or asked again before it is blocked: no
session starts, `verify`, `uat` and `pr` do not run, and no question goes out. The FR's
`## Blocked` then holds the recorded condition, evidence and way on. Where the block ends with
an error again, the stop stays recorded, and the next look carries it out in the same way. An
FR built in a person's conversation is never blocked and gets no record.

#### Scenario: A stop a session reported

- **WHEN** a build session ends with stop condition 4, and the block is cut off at its fetch
- **THEN** the run state holds a stop with the condition `4`, the session's evidence and what it
  takes, and the FR is not `blocked`
- **AND** at the next run no session starts, the FR is blocked, and `## Blocked` of the FR on the
  base names stop condition 4 with that evidence

#### Scenario: A stop the core came to

- **WHEN** `limits.fix_rounds` is 1, `verify` is red after the build and again after fix round
  1, and the block for stop condition 7 is cut off at its fetch
- **THEN** at the next run no session starts and `verify` does not run again, and the FR is
  blocked with stop condition 7, its evidence starting "After 1 fix round(s):"

#### Scenario: A person's answer to block

- **WHEN** a person answered egon's question about a red check with block, and the block is cut
  off at its fetch
- **THEN** at the next run no question is asked and no session starts, and the FR is blocked
  with stop condition 12

#### Scenario: A pull request closed meanwhile

- **WHEN** a stop is recorded for FR 0001, and a person closed its pull request before the next
  run
- **THEN** the run ends with "PR #1 was closed without a merge", its notice names `--rebuild`
  and `--block`, and no blocking pull request is opened

#### Scenario: The record goes

- **WHEN** a block of FR 0001 goes through
- **THEN** the run state says `blocked`, names the stop and the blocking pull request, and holds
  no stop that is still to be carried out

### Requirement: What a block does not take up of an earlier try is left to a person

A block takes up what is egon's own of an earlier try, and nothing else. egon never pushes over
a branch `fr/<id>-block` on origin, and never takes one as its own by its name: where origin has
that branch at a commit the FR's run state does not note as this block's, the block ends with an
error that names the branch and says that a person needs to look at it and remove it. A worktree
of the blocking branch that holds an uncommitted change other than the FR's own file stays as it
is, and the error names up to ten of its files. A person removes what was left. Because the
stop is recorded, nothing of the FR runs before such an end: no session starts, no check runs
and nothing is asked. Nothing is pushed and no pull request is opened, the FR's own stays as it
was, the stop stays recorded, and every later look ends the same way until the leftover is gone;
the look after that blocks the FR.

#### Scenario: A branch of that name from elsewhere

- **WHEN** origin has `fr/0001-block` at a commit the run state of FR 0001 does not note, and
  FR 0001 is blocked
- **THEN** the block ends with an error that names `fr/0001-block`, the branch on origin is at
  the commit it was at, and no pull request was opened
- **AND** the run state is not `blocked` and still holds the stop, and the FR's worktree and its
  local branch `fr/0001` are as before

#### Scenario: After a person removed it

- **WHEN** a person deleted that branch on origin, and the run looks at FR 0001 again
- **THEN** no session starts, and the FR is blocked with the recorded stop

#### Scenario: Someone's file in the worktree

- **WHEN** the worktree of the blocking branch that the try before left holds an untracked
  `notes.txt`
- **THEN** the block ends with an error that names `notes.txt`, the file is still there, and
  nothing was pushed

### Requirement: The FR's own is put away once it is blocked

Once the run state says `blocked`, putting the FR's own away is owed until it is done. egon does
what is left of it first at every look at the blocked FR, before it looks at the blocking pull
request, and at the latest before it removes the FR's reservation and moves the run state aside:
the FR's pull request gets the reason as a comment, once per block, and is closed where it is
open; the worktree and the agent's clone are removed where they hold no uncommitted change, and
stay, with an event, where they do; the local branch `fr/<id>` becomes `fr/<id>-blocked-<n>`,
once, and the run state names that branch. A run that blocks an FR sends its notice `stopped`
when the run state says `blocked`, before anything is put away, and not again at a later look.
When the block is finished, no local branch `fr/<id>` is left, the FR's commits are on
`fr/<id>-blocked-<n>`, and the run state moved aside carries the same number.

#### Scenario: Cut off before the work was put away

- **WHEN** the run state of FR 0001 says `blocked` and names a blocking pull request that waits
  for a person's review, while its worktree and its local branch `fr/0001` are still there
- **THEN** after the next run the worktree is gone, `fr/0001-blocked-1` holds the FR's commits,
  no branch `fr/0001` is left here, and the run state names `fr/0001-blocked-1`

#### Scenario: Closing the FR's pull request fails

- **WHEN** FR 0001 has an open pull request, and GitHub refuses to close it after the run state
  said `blocked` and the comment was written
- **THEN** the notice `stopped` was sent
- **AND** at the next run the FR's pull request is closed and has exactly one comment that
  starts with `Blocked.`, the work is on `fr/0001-blocked-1`, and no second notice `stopped` is
  sent
- **AND** a run after that, with the blocking pull request still open, adds no comment and
  makes no branch `fr/0001-blocked-2`

#### Scenario: Merged before the work was put away

- **WHEN** the blocking pull request of FR 0001 is merged while its worktree and its local
  branch `fr/0001` are still there, and the run finishes the block
- **THEN** `fr/0001` is gone here and on origin, the FR's commits are on `fr/0001-blocked-1`,
  and the run state is moved aside as `0001-blocked-1`

### Requirement: A block that was cut off is taken up where it stopped

A block that was cut off is carried out again from its start, and each step takes up what the
try before left, so that the FR ends with one blocking pull request and nothing is done twice:

- A worktree of the blocking branch and a local branch `fr/<id>-block` that the try before left
  are egon's own and are made anew. The worktree is removed for that where its only uncommitted
  changes are the FR's own file, leaving `ready/` or arriving in `blocked/`: a commit the try
  before did not finish.
- Before it pushes, egon notes the blocking commit in the run state, with the recorded stop.
  That commit is how egon knows its own earlier try: where origin has `fr/<id>-block` at exactly
  that commit, nothing is pushed, and that commit stays the head of the blocking pull request,
  also where the base has moved since. Where origin has no such branch, the blocking commit is
  made anew from the base as it is then.
- Where an open pull request from that branch exists, it is the blocking pull request, and no
  second one is opened.

#### Scenario: Cut off before the push

- **WHEN** the try before left the worktree of the blocking branch with its commit and nothing
  on origin, and the base got a commit since
- **THEN** the next try blocks the FR, `fr/0001-block` on origin is one commit ahead of the base
  as it is now, and there is one blocking pull request

#### Scenario: A commit that was not finished

- **WHEN** the worktree the try before left holds the FR's file moved to `blocked/`, staged and
  not committed
- **THEN** the next try blocks the FR, and there is one blocking pull request

#### Scenario: Pushed, no pull request yet

- **WHEN** the try before pushed `fr/0001-block` and was cut off before the pull request was
  opened, and the base got a commit since
- **THEN** the next try leaves `fr/0001-block` on origin at the commit it was at, opens the
  blocking pull request with that commit as its head, and there is one blocking pull request

#### Scenario: The pull request is open already

- **WHEN** an open pull request from `fr/0001-block` exists, the branch is at the commit the run
  state notes, and the run state does not say `blocked` yet
- **THEN** the next try opens no pull request, and the run state names that pull request as the
  blocking one

#### Scenario: In a run, after a session's stop

- **WHEN** a build session ended with stop condition 4, and the block was cut off after the
  worktree of the blocking branch was made
- **THEN** at the next run no session starts and no question goes out, the FR is blocked with
  stop condition 4, and there is one blocking pull request

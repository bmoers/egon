# Finish

> Started by FR 0058. Run /egon:specs to complete this spec with what was there before.

## Purpose

Once the pull request of an FR is merged, by egon or by a person, egon finishes the FR: it
removes the working copies it made for it, deletes the FR's branches, lets the person's checkout
follow the base and tells the person what the FR's owner checklist names for after the merge.
This capability is what a person can rely on after a merge: the FR is done, the queue goes on,
and nothing that may hold work is removed.

## Requirements

### Requirement: A merged FR is finished whatever its working copies hold

After the merge, egon removes the FR's worktree and the agent's clone of the FR where they have
no uncommitted changes. One that has uncommitted changes stays where it is, unchanged, and the
rest of the step happens all the same: the FR's reservation on origin goes, the person's
checkout follows the base where that is a fast-forward, the FR's run state says `complete`, and
the run goes on with the queue. The local branch `fr/<id>` is deleted, except while a worktree
that stayed still has it checked out. This holds for `egon run` and for `egon implement finish`.

#### Scenario: A tracked file deleted in the clone

- **WHEN** the pull request of FR 0001 is merged, its clone has a tracked file deleted and not
  committed, and FR 0002 is in `ready/`
- **THEN** the same run finishes FR 0001: its run state says `complete`, the event `finished` is
  recorded, and its worktree and the local branch `fr/0001` are gone
- **AND** the clone is still there with the file deleted and nothing else changed
- **AND** the run takes FR 0002

#### Scenario: An untracked file in the worktree

- **WHEN** the pull request of FR 0001 is merged and its worktree holds an untracked file that is
  not one of macOS's own
- **THEN** FR 0001 is `complete`, the worktree is still there with the file, the local branch
  `fr/0001` is still there, and the clone is gone

#### Scenario: Nothing left

- **WHEN** the pull request of FR 0001 is merged and neither its worktree nor its clone has an
  uncommitted change
- **THEN** both are removed, and no event `left` is recorded

#### Scenario: In conversation

- **WHEN** `egon implement finish 0001` reaches the merge and the clone has an uncommitted change
- **THEN** it ends with the FR merged and finished, and the clone is still there with the change

### Requirement: What stays is said once

For every FR whose worktree or clone stayed, egon records one event `left` and sends one notice
of the kind `info`, after the notice `merged`. The notice's line names the FR, each folder that
stayed with its path, and the first ten of its uncommitted changes as git lists them; where R3
recorded a command for the clone, it names the last such command. Its next step says that
`egon cleanup` shows the folder and removes it once its changes are gone; for an autonomous
project it names `egon host do cleanup`. Nothing says it a second time: not a later look of the
same run, not a later run.

#### Scenario: The notice

- **WHEN** FR 0001 is finished and its clone stayed with `package.json` deleted
- **THEN** exactly one notice of the kind `info` for FR 0001 follows the notice `merged`; its
  line holds the clone's path and ` D package.json`, and its next step names `egon cleanup`
- **AND** one event `left` for FR 0001 is recorded

#### Scenario: A second run

- **WHEN** a run starts after FR 0001 was finished with its clone left
- **THEN** it sends no notice about that clone and records no event `left`

#### Scenario: Autonomous

- **WHEN** the project is autonomous and the clone of FR 0001 stayed
- **THEN** the notice's next step names `egon host do cleanup`

### Requirement: A command of the core that changes the clone is recorded

When the core itself runs a command of the profile in an FR's clone, not a session's own call,
it compares the clone's uncommitted changes after the command with those before it. Changes
that were not there before are recorded as one event `clone-changed` with the FR, the command's
name and the first ten of those changes. The command's result, and what the run does with it,
are the same as without the record. The notice of R2 names the command of the last such event of
the FR.

#### Scenario: post_merge deletes a tracked file

- **WHEN** the profile's `post_merge` deletes the tracked file `package.json` in the clone of
  FR 0001 and ends with 0
- **THEN** an event `clone-changed` for FR 0001 names `post_merge` and ` D package.json`
- **AND** `post_merge` counts as passed, FR 0001 is finished, and the notice of R2 names
  `post_merge`

#### Scenario: A command that leaves the clone as it was

- **WHEN** a command of the profile the core runs in the clone changes no file git lists
- **THEN** no event `clone-changed` is recorded

#### Scenario: A change that was there before

- **WHEN** the clone has the uncommitted change ` D a.txt` before a command, and after it
  ` D a.txt` and `?? b.txt`
- **THEN** the event `clone-changed` of that command names `?? b.txt` and not ` D a.txt`

### Requirement: A merged FR shows the stage after the merge

From the moment egon knows that the pull request of an FR is merged, by itself or by a person,
the FR's run state says the stage `deploy`, also while `post_merge` and the finishing are still
to come or failed.

#### Scenario: Merged and not finished yet

- **WHEN** the pull request of FR 0001 is merged and the run ends with an unexpected error before
  the FR is finished
- **THEN** the run state of FR 0001 says the stage `deploy`, and `egon status` shows it so

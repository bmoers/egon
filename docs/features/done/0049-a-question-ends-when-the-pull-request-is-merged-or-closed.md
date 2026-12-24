---
id: "0049"
title: A question ends when the pull request of its FR is merged or closed
origin: owner
depends_on: []
touches:
  - core/run.ts
  - core/channels.ts
  - core/state.ts
  - core/commands/status.ts
  - test/run-question.test.ts
  - test/run.test.ts
  - test/helpers/run-world.ts
  - docs/architecture/ADR-005-stop-conditions.md
  - docs/architecture/ADR-008-questions-and-channels.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: medium }
ready_by: bmoers
---

## Goal

A person who merges or closes the pull request of an FR while egon waits for an answer about
that FR is heard at once: the question ends, and the run goes on as it does for every pull
request a person merged or closed, instead of waiting on and carrying out stop condition 11 at
the deadline.

## Context

- **Where egon waits.** Step 2 of `advance` (`core/run.ts`, lines 1052 to 1078) waits for the
  answer to the FR's open question with `awaitAnswer` (line 1056), for a session's question and
  for the core's own alike. Without an answer within `limits.answer_hours` it carries out stop
  condition 11 (lines 1062 to 1071). `awaitAnswer` (`core/channels.ts`, lines 215 to 280) asks
  the channels and the clock and nothing else: it returns with an answer or at the deadline.
- **Which questions are about an FR with an open pull request.**
  - The core's question about red CI, always (FR 0023; ADR-004 §2.7; ADR-008 §2.1). Its record
    is `ci` of a `QuestionRecord` (`core/state.ts`, lines 133 to 156) in `FrState.questions`
    (line 299). The pull request is `FrState.pr` (line 282): `publish` writes it
    (`core/steps/publish.ts`, line 93) before step 11 looks at the CI, and `askCi` comments on
    it and names its link in the question's context (`core/run.ts`, lines 1561 and 1582).
  - A session's question, where the session runs after the first push: the build session of a
    fix round for red CI, for a red deployment or `uat` on the test system or for a conflict,
    and the review after it (`handle`, `core/run.ts`, lines 1491 to 1504). A question of the
    first build has no pull request.
- **Where a merged or closed pull request is seen.** At the start of a look only, in step 1 of
  `driveSteps` (`core/run.ts`, lines 994 to 1008): merged, `afterMerge` follows (lines 1798 to
  1824), the check after the merge and the finish; closed, the run ends at the FR with the
  notice that names the person's two ways. Step 1 comes before step 2, so a run that starts
  later sees it. The run that waits does not.
- **What happens today at the deadline when a person merged the pull request while the run
  waited** (read in the code, not run). Stop condition 11 is carried out for an FR that is
  merged. `stopFr` (`core/run.ts`, lines 1741 to 1761) reads the FR from `ready/` on the
  `origin/<base>` the run fetched before it waited (line 1751; a run fetches when it starts and
  before it takes an FR, lines 423 and 477, not while it waits). `block` then comments on the
  merged pull request and asks GitHub to close it (`core/steps/block.ts`, lines 104 to 107),
  puts the FR's work away (`keepWork`, line 113: the worktree and the clone go, the branch is
  renamed), fetches (line 116), and moves the FR's file out of `ready/` in a worktree of the
  base (lines 120 to 122), where the file lies in `done/` by then. What GitHub answers when a
  merged pull request is closed is not checked. Where the person closed the pull request
  instead, the same stop blocks the FR with stop condition 11, and the two ways the spec gives a
  person who closes a pull request are never named (`review/fix-rounds`, "An FR whose pull
  request a person closed waits for their decision").
- **Why now.** FR 0038, in `ready/`, adds a question about a red `uat` on the test system, and
  a draft, FR 0046, one about findings of the review after the last fix round, where merging
  the pull request by hand is how a person accepts the findings. Both are questions about an FR
  whose pull request is open, so R1 covers them as it is worded; this FR depends on neither and
  stands on the question about red CI. It serves the mission (`docs/mission-vision.md`, "Our
  mission"): egon reports only when a stop condition applies, and a merged FR has none.
- **How a channel learns that a question is closed without its own answer:** `answered` of the
  channel interface (`core/channels.ts`, lines 134 and 268), called for the other channels when
  one channel's answer was taken. The local page then shows the question as answered there and
  takes no answer (`core/local-channel.ts`, lines 349 to 352 and 430; spec `channels/local-page`,
  "An answer counts once, from the page itself"); Telegram replies to the question that it "has
  already been answered or is no longer open" and takes its buttons off (`core/telegram.ts`,
  lines 371 to 376); the terminal prints the answer's text and its place. Nothing closes a
  question in the channels when its deadline passes or its FR goes away.
- **What counts as an open question.** One without an answer: step 2 looks for it so
  (`core/run.ts`, line 1053), and so does `egon status` (`core/commands/status.ts`, lines 22
  and 23).
- **What "let go" is in the code.** `releaseIfDone` (`core/run.ts`, lines 961 to 972) lets go
  an FR in `done/` on the base whose pull request is not merged (line 968). An FR whose pull
  request a person merged is finished by step 1. The specs say that in two places
  (`testing/remote-stage`, "egon's merge waits for a green remote uat", scenario "Merged by
  hand"; `merge/unprotected-base`, "With auto-unprotected a path with a code owner waits for a
  person", scenario "After the person's merge"). `review/fix-rounds`, "An FR a person merged by
  hand is let go", says it more widely than the code: it lets go every FR in `done/` that "egon
  did not merge". R2 replaces that requirement, with its scenario, so that it and R1 do not say
  the opposite of each other. No behaviour changes by R2.
- **The two requirements about red CI stay as they are** (`review/fix-rounds`, "Red CI egon can
  neither explain nor fix is a question to a person" and "The person's answer about red CI
  decides how it goes on", with its scenario "No answer"). They speak of what egon does with the
  pull request and of a question that is still open at its deadline. R1 adds a case they do not
  speak of: the question ends before the deadline.
- **Tests to follow:** `test/run-ci.test.ts` (the question about red CI), with `makeWorld`,
  `mergeByHand` and the fake channel of `test/helpers/run-world.ts` (lines 34 and 168) and
  `failOn` of `test/helpers/fake-github.ts` (lines 70 and 119).

## Scope

- The wait for an answer about an FR that has a pull request looks at that pull request and
  ends when it is merged or closed.
- The end of such a question: in the run state, in the channels, in `egon status`; also where a
  later run finds the pull request merged or closed.
- Tests in `test/run-question.test.ts`.
- ADR-005 §2.2, ADR-008 §2.1 and What's next.

## Out of scope

- A question about an FR without a pull request: it waits as before.
- What follows a merged or a closed pull request (`afterMerge`, the notice of a closed pull
  request, `egon resume <id> --rebuild` and `--block`): unchanged.
- The answers to a question, and stop condition 11 for a question that is open at its
  deadline: unchanged.
- The adapters of the channels and the `Channel` interface; how the local page words a question
  that was settled on GitHub.
- A pull request a person closed and opens again.

## Approach

- `awaitAnswer` stays without a call to GitHub of its own: step 2 of `advance` gives it a check
  to run when the channels gave no answer, for an FR that has a pull request, whatever kind the
  question is. The end of the wait by that check is a third outcome beside an answer and the
  deadline.
- What follows is step 1 of `driveSteps` as it is: after the wait ended, the driver looks
  again. No second place decides what a merged or a closed pull request means.
- `core/telegram.ts`, `core/local-channel.ts` and the `Channel` interface are not changed: the
  end of a question without an answer reaches the channels through `answered`.
- No new status and no new kind of notice.

## Requirements

### R1: A question ends when the pull request of its FR is merged or closed

Spec: review/fix-rounds, added

A person may settle on GitHub what egon asks about an FR: by merging the FR's pull request or
by closing it. While egon waits for the answer to a question about an FR whose pull request is
open, the core's own question or a session's, it looks at that pull request each time the
channels gave no answer. Where the pull request is no longer open, the wait ends without an
answer, and the deadline no longer counts. Every channel is told that the question is closed,
in the way it is told of an answer another channel took, with GitHub named as the place and, in
egon's own words, whether the pull request was merged or closed. The run state keeps the
question with when and why it ended, and `egon status` no longer shows it as open. Nothing is
granted, nothing is blocked and no session is resumed by it.

The run then goes on as at every look: after a merge with what follows a merge, the check after
the merge and the finish; after a close with the notice that names the person's two ways,
`egon resume <id> --rebuild` and `egon resume <id> --block`. A look GitHub does not answer
changes nothing: the wait goes on, and egon looks again after the next poll of the channels. A
run that starts while such a question is open looks at the pull request before it waits, as
every run does, and ends the question the same way. A question about an FR without a pull
request waits as before, and so does a question whose pull request stays open: an answer or
the deadline ends it.

#### R1.1: Merged while egon waits

- **WHEN** the core's question about red CI is open, no channel has an answer, and a person
  merges the pull request, with the base green after it
- **THEN** the same run goes on with the check after the merge and the finish: the FR is
  complete, the notice says merged, no fix round was granted and nothing is blocked
- **AND** the channel was told once that the question is closed, with GitHub named and that the
  pull request was merged

#### R1.2: Closed while egon waits

- **WHEN** the core's question about red CI is open, no channel has an answer, and a person
  closes the pull request without a merge
- **THEN** the run ends at the FR with "PR #1 was closed without a merge", the notice names
  `egon resume 0001 --rebuild` and `egon resume 0001 --block`, and nothing is blocked
- **AND** `egon status` shows no open question for the FR

#### R1.3: A session's question

- **WHEN** the build session of a fix round for red CI asked a question, no channel has an
  answer, and a person merges the pull request, with the base green after it
- **THEN** the session is not resumed, and the run goes on with the check after the merge and
  the finish: the FR is complete

#### R1.4: Merged between two runs

- **WHEN** the run that asked about red CI has ended, a person merges the pull request, and
  `egon run` starts again
- **THEN** it waits for no answer and finishes the FR, and the run state's question is ended

#### R1.5: A look that fails

- **WHEN** GitHub does not answer one look at the pull request, and the person's answer comes
  at the next poll
- **THEN** the run does not end: it takes the answer and does what it says

### R2: An FR a person merged by hand is let go

Spec: review/fix-rounds, changed

Where an FR with run state lies in `done/` on the base and no pull request of the FR was
merged, because a person brought its work to the base another way, the run lets it go at its
next look: it closes the FR's open pull requests with a word why, removes its working copies
and the branches of a blocking pull request, keeps the FR's commits on a local branch
`fr/<id>-blocked-<n>` and the run state beside it, says so in one line, and goes on with the
queue. An FR whose pull request was merged is finished as always, whoever merged it, egon or a
person: the check after the merge, then the finish.

#### R2.1: Done by hand

- **WHEN** a person merged an FR's work by hand, so that it lies in `done/` on the base, and
  closed its pull request
- **THEN** the run says that it releases the FR and where the run state is kept, and takes the
  next FR

#### R2.2: The pull request merged by a person

- **WHEN** a person merged the FR's open pull request on GitHub, and the run looks again
- **THEN** the run goes on with the check after the merge and the finish: the FR is complete,
  and the run says that it is merged, not that it is released

### R3: The documents

Spec: none

ADR-008 §2.1 says, in the flow of a question and where the core asks about red CI, that a
question about an FR whose pull request is open ends when a person merges or closes that pull
request, what the channels are told, and what follows. ADR-005 §2.2 says, where an FR done by
hand is let go, that an FR whose pull request a person merged is finished instead, and, where
it describes a pull request closed without a merge, that egon sees both while it waits for an
answer too. What's next says the same where it describes the question about red CI and an FR a
person merged by hand. The review decides this by reading them against R1 and R2.

## Stop conditions

- The channels cannot be told that a question is closed without changing an adapter
  (`core/telegram.ts`, `core/local-channel.ts`) or the `Channel` interface: stop and name why.
- An answer to the question about red CI, or stop condition 11 for a question that is open at
  its deadline, would have to behave differently: stop and name it.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 32
fix_rounds: 1
tokens: 7994080
cost_usd: 8.65
session_seconds: 1340
stopped: 0
```

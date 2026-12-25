---
id: "0046"
title: Findings of the review after the last fix round are a question to a person
origin: owner
depends_on: ["0038", "0049"]
touches:
  - core/run.ts
  - core/state.ts
  - core/i18n.ts
  - core/review-result.ts
  - core/steps/publish.ts
  - test/run-findings.test.ts
  - test/run.test.ts
  - test/run-remote.test.ts
  - test/merge-unprotected.test.ts
  - test/github.test.ts
  - test/i18n.test.ts
  - docs/architecture/ADR-004-autonomous-testing-and-review.md
  - docs/architecture/ADR-005-stop-conditions.md
  - docs/architecture/ADR-008-questions-and-channels.md
  - README.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: high }
ready_by: bmoers
---

## Goal

An FR whose review still has findings when its fix rounds are used up is no longer blocked at
once: egon opens the pull request with the review as a comment and asks a person whether to
grant one more fix round or to block, as it does for red CI it can neither explain nor fix. A
person who accepts the findings merges the pull request themselves; egon never merges one whose
review has open findings.

## Context

- **What happened.** In a client project that runs autonomously, on v0.49.0, on 2026-12-22,
  with `limits.fix_rounds: 2`: the review after round 2 left one finding of the level `fix`;
  every requirement had its evidence and every scenario its test. Stop condition 7 followed at
  once, in the night. The person had two ways: the blocked FR built anew from the base, about
  an hour of sessions, or `granted` raised in the run state by hand. They took the second.
- **Where it is decided today.** `core/run.ts`, step 8 (lines 1171 to 1186): a review that is
  not clean goes to `fixRound` (line 1185), and `fixRound` (lines 1624 to 1641) blocks with
  stop condition 7 when `state.fixRound >= roundsAllowed(frc, state)`, the evidence "After <n>
  fix round(s):" with the findings. The spec `review/fix-rounds` says so in "The fix rounds of
  an FR are limited", scenario "Findings after the last round".
- **The same place for red CI is a question** (FR 0023; ADR-004 §2.7; ADR-005 §2.1 no. 7, 11
  and 12, §2.3; ADR-008 §2.1; spec `review/fix-rounds`, "Red CI egon can neither explain nor fix
  is a question to a person"), and FR 0038 makes a red `uat` on the test system one. A finding
  of the review is the third case of the same kind. It serves the mission
  (`docs/mission-vision.md`, "Our mission"): built and reviewed work is not thrown away where
  one decision of a person lets it go on.
- **What those questions built and this one uses as it is:**
  - A question of the core is a `QuestionRecord` with the session `CORE_QUESTION` and a record
    of what the core needs to act on the answer (`ci?: CiQuestion`, `core/state.ts`, lines 104
    to 156; FR 0038 adds one for a red `uat`). Step 2 of `advance` (`core/run.ts`, lines 1052 to
    1078) waits with `awaitAnswer`, blocks with stop condition 11 when no answer comes within
    `limits.answer_hours`, and hands a core's question to the core instead of resuming a
    session.
  - `answerCi` (`core/run.ts`, lines 1599 to 1621) maps the answer to an action by the place of
    its option, takes any other text as a hint for one more round, and raises `FrState.granted`
    when the rounds are used up. `roundsAllowed` (lines 1529 to 1533) adds `granted` to
    `limits.fix_rounds` and is infinite for an FR built in conversation (ADR-012 §2.6), so such
    an FR is never asked and never reaches stop condition 7.
  - The channels take a question as text, context and options and know nothing of its kind
    (`core/channels.ts`; `core/telegram.ts`, lines 384 to 405; `core/local-channel.ts`).
  - The texts are in both catalogs of `core/i18n.ts` (`ci.question`, `ci.context`,
    `ci.options`, lines 153 to 157, 689 to 698 and 905 to 914). `egon run` asks the core's
    question with the catalog of the page, the English one (`core/commands/run.ts`, lines 54
    and 77; `core/run.ts`, lines 1554 and 1581). This FR keeps to that.
- **What differs from red CI:**
  - The review runs before the first push (ADR-004 §2.4 no. 5 and 6), so there is no pull
    request when the rounds are used up. `publish` refuses a commit without a clean review
    (`core/steps/publish.ts`, lines 53 to 55; `test/github.test.ts`, line 111).
  - A finding is a session's text about the code. Nothing of it goes over a channel (ADR-008
    §2.2; spec `channels/notices`, "What Telegram sends is egon's own text"). The review's
    comment on the pull request holds every finding (`reviewComment`, `core/review-result.ts`,
    lines 27 to 51), so the pull request is where a person reads them.
  - There is nothing to run again: the answers are one more round, a hint, or block.
- **What a review that is not clean has.** A title, as every review (`core/schemas.ts`, line
  272), and at least one open finding: the core counts the findings of the level `fix` and the
  weakened tests the review does not justify, and a result that is not clean without either is
  not valid (lines 305 to 308).
- **What the driver does with a pushed commit.** Step 9 runs the profile's `pr` command with the
  review's title (lines 1188 to 1207), step 10 publishes (lines 1209 to 1220), step 11 waits for
  the CI's checks and handles a red one (lines 1222 to 1259), step 11b runs the stage `remote`
  (lines 1261 to 1270), step 12 asks the merge gate and merges (lines 1272 to 1315). The branch
  for a review that is not clean returns before all of them (line 1181), and an open question
  is found in step 2, before every later step (line 1053).
- **The gate.** For a code pull request `mergeGate` wants a review result that is clean for
  exactly the head (`core/steps/gate.ts`, lines 142 to 145; ADR-006 §2.1). This FR does not
  change it: a pull request opened for this question is refused by the gate as it is.
- **A block with an open pull request** closes it with the reason as a comment
  (`core/steps/block.ts`, lines 104 to 107; ADR-005 §2.2, second row), so the commits stay
  reachable on GitHub.
- **Accepting the findings is merging by hand, and FR 0049 says what follows.** What a pull
  request merged or closed by a person does to an open question is the requirement "A question
  ends when the pull request of its FR is merged or closed" of FR 0049, worded for every
  question about an FR whose pull request is open. This FR relies on it and adds no requirement
  of its own for it; R3.7 holds the question about findings to it.
- **This FR builds on FR 0038, and through it on FR 0039,** both in `ready/`, and on FR 0049.
  Its `changed` requirements are written from the text FR 0038 and FR 0039 leave, and each
  replaces the whole requirement with all its scenarios (ADR-011 §2.5). Each one is `changed`
  because a sentence of it becomes untrue:
  - R1 replaces "The fix rounds of an FR are limited" as R5 of FR 0038 leaves it: its scenario
    "Findings after the last round" says stop condition 7.
  - R4 replaces "The stage runs after green CI, once per head commit" (`testing/remote-stage`)
    as R1 of FR 0038 leaves it: "after a fix round's or a catch-up's push egon waits for the
    deployment of the new head", and its scenario "A fix round's push", do not hold for a head
    egon pushes with open findings.
  - R5 replaces "The named checks are waited for on the head" (`merge/unprotected-base`):
    "After its push, and again after catching up with the base, egon waits until each of them
    has come" does not hold for that push.
- **Tests to follow:** `test/run-ci.test.ts` (FR 0023) and `test/run-remote.test.ts` (FR 0038),
  with `makeWorld`, the simulated GitHub and the fake channel of
  `test/helpers/run-world.ts`. "fix rounds used up: stop 7" in `test/run.test.ts` (lines 204
  to 216) pins today's behaviour.

## Scope

- In step 8 of `core/run.ts`: a review that is not clean with no fix round left is published
  and put to a person instead of going to `fixRound`.
- `publish` for that one case; the question, its record in the run state, its answers, the
  second comment on the pull request and the evidence of a block, with texts in both catalogs.
- Tests in `test/run-findings.test.ts`, and in the test files that pin what changes.
- ADR-004, ADR-005, ADR-008, the README and What's next.

## Out of scope

- An answer that accepts the findings and lets egon merge: no answer does. Accepting is merging
  by hand.
- The merge gate, `egon merge-gate` and `egon merge`.
- What else needs a round when none is left: a finding of the core's checks of the branch (a
  path outside `touches`, a commit's form, a red `verify`), a red `uat` of the stage `local` or
  a missing image of a screen, a red `pr`, a failed deployment outside Actions, a conflict when
  catching up. Stop condition 7 as before.
- Findings with fix rounds left: a fix round as before, nobody is asked, nothing is pushed.
- An FR built in a person's conversation: never asked (ADR-012 §2.6).
- What a pull request merged or closed does to the open question: FR 0049.
- The channels: `core/channels.ts`, the adapters and the `Channel` interface.
- The language of the core's questions in `egon run`.
- A limit on how many rounds a person may grant.

## Approach

- The question is one of the core, built as the one about red CI: a `QuestionRecord` of the
  session `CORE_QUESTION` with a record of its own kind beside `ci`, awaited in step 2 of
  `advance`. The answer is mapped by the place of its option, any other text is a hint. A
  granted round raises `FrState.granted` and goes through `fixRound`; a block goes through
  `stopFr`. No new status and no new kind of notice.
- Publishing goes through the steps a clean review takes, `pr` and then `publish`
  (`core/steps/publish.ts`), which learn the one further case. There is no second way to push
  or to open a pull request.
- `core/steps/gate.ts`, `egon merge-gate` and `egon merge` are not changed.
- The channels are not changed (`core/channels.ts`, `core/telegram.ts`,
  `core/local-channel.ts`): they take this question as text, context and options, as every
  question. What a pull request merged or closed does to an open question is FR 0049's and is
  not built again here.

## Requirements

### R1: The fix rounds of an FR are limited

Spec: review/fix-rounds, changed

An FR gets at most `limits.fix_rounds` fix rounds (default 2), and those a person granted in
answer to a question about red CI, about a red `uat` on the test system or about findings of
the review. Where another round would be needed after that, egon blocks the FR with stop
condition 7. The evidence says after how many rounds, and names what was left: the findings, the
paths outside `touches`, each red check with its link and the last 20 lines of its log, the
files of a conflict. Three things are not stop 7 with the rounds used up but a question to a
person: findings of the review, red CI, and a red `uat` on the test system. Findings of the
review come first: for a commit of `fr/<id>` whose review has open findings, egon looks neither
at the CI's checks nor at the test system. For findings of the review, stop 7 follows when the
person answers that question with block. An FR that comes back from `blocked/`, or that a
person has built anew, starts with its counter at zero.

#### R1.1: Findings after the last round

- **WHEN** `limits.fix_rounds` is 2 and the review after round 2 still has a `fix` finding
- **THEN** the FR is not blocked: the core asks a person

#### R1.2: A conflict after the last round

- **WHEN** the rounds are used up and merging the base conflicts
- **THEN** the merge is given up, and the FR is blocked with stop condition 7, the evidence
  naming the base commit and the files

#### R1.3: Red CI after the last round

- **WHEN** the rounds are used up and a CI check is red
- **THEN** the FR is not blocked: the core asks a person

#### R1.4: A red uat on the test system after the last round

- **WHEN** the rounds are used up and `uat` on the test system is red
- **THEN** the FR is not blocked with stop condition 7: the core asks a person

### R2: Findings of the review with the fix rounds used up are a question to a person

Spec: review/fix-rounds, added

Where the review of the head commit is not clean and the FR has no fix round left, of
`limits.fix_rounds` and of those a person granted, the core starts no round and does not block
the FR at once: it publishes the commit and asks a person over the channels.

It publishes as it does after a clean review: the profile's `pr` command with the review's
title, the push of `fr/<id>`, the pull request opened or brought up to date with that title and
the description egon writes for every pull request of an FR, and the review's result as a
comment, which holds every finding. A second comment says that egon asks, that the fix rounds
are used up, how many findings are left, that the pull request stays open until a person
answers, and that egon does not merge it while its review has open findings. Only for this
question does egon push a commit whose review is not clean. Where `pr` is red, nothing is
pushed and nobody is asked: the FR is blocked with stop condition 7, and the evidence names the
findings and how `pr` ended.

The question is egon's own text, in both catalogs, `en` and `de`. It says how many findings are
left and after how many fix rounds, and names the commit by its first seven characters. The
findings counted are those of the level `fix` and the weakened tests the review does not
justify; `polish` and `note` findings are not counted. Its context names the pull request as the
place of the findings and says that the pull request stays open until the answer, that egon
does not merge it with open findings, that a person who accepts the findings merges it
themselves, and that a reply in words is a hint for one more fix round. Nothing of a finding
goes over a channel: not its text, not its place, not its source. The question offers two
answers, in this order: one more fix round, block.

With the pull request open for the question, egon does nothing further with that commit: it
waits for none of its checks, reads no log, starts no round and asks nothing for a red check,
runs no `uat` on the test system, asks no merge gate and merges nothing. What GitHub and the
project's CI/CD start for the pushed commit by themselves runs there; egon reads no result of
it. The merge gate is as it was: it refuses a pull request whose review has open findings for
its head, and no answer changes that. An FR built in a person's conversation is never asked:
its findings go back to the person, without a limit.

#### R2.1: The question

- **WHEN** `limits.fix_rounds` is 1 and the review after fix round 1 has one `fix` finding, in
  `src/a.ts` with the text "off by one"
- **THEN** the FR is not blocked, and one question is asked whose text names 1 finding, 1 fix
  round and the first seven characters of the head commit, whose context names the pull
  request's link, and which has two options
- **AND** neither the question's text nor its context nor its options hold "off by one" or
  `src/a.ts`

#### R2.2: The pull request

- **WHEN** the question is asked
- **THEN** `fr/0001` on origin is at the reviewed commit, the pull request is open with the
  review's title, its first comment is the review's result with the finding, and its second
  says that egon asks and that the fix rounds are used up

#### R2.3: What counts as a finding

- **WHEN** the review after the last round has one `fix` finding, one weakened test it does not
  justify and one `polish` finding
- **THEN** the question names 2 findings

#### R2.4: Fix rounds left

- **WHEN** `limits.fix_rounds` is 2 and the review after fix round 1 has a `fix` finding
- **THEN** fix round 2 starts, nobody is asked, and nothing was pushed for that commit

#### R2.5: A red pr

- **WHEN** the fix rounds are used up, the review has a `fix` finding, and the profile's `pr`
  command is red
- **THEN** nothing is pushed, nobody is asked, and the FR is blocked with stop condition 7, the
  evidence naming the finding and how `pr` ended

#### R2.6: A red check meanwhile

- **WHEN** the question is open and a check of the pushed commit is red
- **THEN** egon starts no fix round and asks nothing about red CI: the one open question is the
  one about the findings

#### R2.7: The gate

- **WHEN** the question is open and `egon merge-gate 0001` judges the pull request
- **THEN** it does not pass, and a reason says that there is no review result without open
  findings for the head

### R3: The person's answer about the findings decides how it goes on

Spec: review/fix-rounds, added

The core does what the answer says:

| Answer             | What follows                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| One more fix round | a fix round beyond `limits.fix_rounds`, counted as granted, with the review's findings in its brief |
| A reply in words   | the same round, with the reply as a quoted hint from the person in the brief                        |
| Block              | stop condition 7                                                                                    |

The brief of a granted round lists the findings as every round's brief after a review does, the
`polish` ones too. The round is built, checked and reviewed as every fix round. Where its
review is clean, the FR goes on as after every clean review: the new commit is pushed, the pull
request gets the new review as a comment, and the checks, with `remote` the stage, and the
merge gate follow. Where findings are left again, egon pushes that commit to the pull request
with its review as a comment and asks again; so it does where the round's build session
committed nothing, for the commit as it is and without a new review.

The evidence of a block starts "After <n> fix round(s):" and names each finding of the level
`fix` and each weakened test the review does not justify, with its source and its place;
`polish` findings are not part of it. A question that stays without an answer for
`limits.answer_hours` blocks the FR with stop condition 11; its evidence says how long the
question stayed open and holds the same lines. In both cases the open pull request is closed
with the reason as a comment, and the FR goes to `blocked/` as after every stop. No answer
accepts the findings, and none makes egon merge the pull request. A person who accepts them
merges it themselves; the question then ends as the requirement "A question ends when the pull
request of its FR is merged or closed" has it for every question.

#### R3.1: One more round beyond the limit

- **WHEN** `limits.fix_rounds` is 1, the review after fix round 1 has a `fix` finding and a
  `polish` finding, and the person answers "One more fix round"
- **THEN** fix round 2 starts, it is counted as granted, and its brief names both findings

#### R3.2: A hint

- **WHEN** the person replies with a sentence of their own
- **THEN** a fix round starts, counted as granted, whose brief names the finding and quotes the
  sentence as a hint from the person

#### R3.3: Clean after the granted round

- **WHEN** the review after the granted round is clean and the checks of the new commit are
  green
- **THEN** the pull request has the new commit and a second review comment that says that no
  finding needs a fix, and egon merges it

#### R3.4: Findings again

- **WHEN** the review after the granted round still has a `fix` finding
- **THEN** the new commit is pushed to the same pull request with its review as a comment, and
  a second question is asked that names 2 fix rounds

#### R3.5: Block

- **WHEN** `limits.fix_rounds` is 1 and the person answers with block
- **THEN** the FR is blocked with stop condition 7, the evidence starts "After 1 fix round(s):"
  and names the finding, and the pull request is closed with a comment that holds that reason

#### R3.6: No answer

- **WHEN** nobody answers within `limits.answer_hours`
- **THEN** the FR is blocked with stop condition 11, the evidence names the finding, and the
  pull request is closed

#### R3.7: Accepted by a merge

- **WHEN** the question is open, no channel has an answer, and a person merges the pull
  request, with the base green after it
- **THEN** the run goes on with the check after the merge and the finish: the FR is complete,
  no round was granted and nothing is blocked

### R4: The stage runs after green CI, once per head commit

Spec: testing/remote-stage, changed

After the push of a commit whose review is clean, the CI's checks of the pull request's head
come first, and a red check, a failed deploy job among them, is handled as in every project.
Only once they are green does the stage start. Its result is kept for the head commit: a commit
whose remote `uat` ran, green or red, is not tested again by egon itself, and after the push of
a new head whose review is clean, a fix round's or a catch-up's, egon waits for the deployment
of that head. A red result is forgotten only by a person: when they lift `Failed` of the FR
with `egon resume <id>`, or when they answer egon's question about a red `uat` with running it
again. A green one is never forgotten. A commit egon pushed with open findings of its review, to
ask a person about them (the capability `review/fix-rounds`), gets no stage: egon waits neither
for its checks nor for its deployment and runs no `uat` against it, also where the project's
CI/CD deployed it.

#### R4.1: A fix round's push

- **WHEN** a fix round pushed a new commit whose review is clean, and its checks are green
- **THEN** egon waits for the deployment of the new commit and runs `uat` against its URL

#### R4.2: A run without a resume

- **WHEN** the remote `uat` of the head commit was red, the FR is `Failed`, and `egon run`
  starts again without `egon resume <id>`
- **THEN** `uat` does not run, and the pull request has no new comment

#### R4.3: A commit pushed with open findings

- **WHEN** `test_env` has `remote`, the fix rounds are used up, the review of the head has a
  `fix` finding, and the commit egon pushed for its question has a deployment
- **THEN** `uat` does not run, the pull request has no comment about `uat` on the test system,
  and the question about the findings is open

### R5: The named checks are waited for on the head

Spec: merge/unprotected-base, changed

The checks egon expects on a head are the base's required checks and those of `required_checks`
together. After its push of a commit whose review is clean, and again after catching up with
the base, egon waits until each of them has come and every check of the head has finished, at
most `limits.ci_minutes`. A named check that never comes is a timeout: the FR is `Failed`, the
message names the checks that gave no result, and nothing is merged. The checks of a blocking
pull request are waited for in the same way. A commit egon pushed with open findings of its
review, to ask a person about them (the capability `review/fix-rounds`), is the exception: egon
waits for none of its checks, and a check that never comes there makes nothing `Failed`.

#### R5.1: The named check is green

- **WHEN** the base has no protection, `required_checks` is `[ci]`, and the head has a green
  check `ci`
- **THEN** the wait ends green

#### R5.2: The named check never comes

- **WHEN** the base has no protection, `required_checks` is `[ci]`, and the head only ever has a
  green check `lint`
- **THEN** after `limits.ci_minutes` the FR is `Failed`, the message says that `ci` gave no
  result within `limits.ci_minutes`, and nothing is merged

#### R5.3: No check at all

- **WHEN** `required_checks` is `[ci]` and the head never gets a check
- **THEN** the head does not pass as green: the wait ends as a timeout

#### R5.4: A commit pushed with open findings

- **WHEN** the base has no protection, `required_checks` is `[ci]`, egon pushed the head with
  open findings of its review, and the head never gets a check
- **THEN** the FR is not `Failed` after `limits.ci_minutes` and nothing is merged: the question
  about the findings is open

### R6: The documents

Spec: none

ADR-004 says in §2.4 no. 6 that with the fix rounds used up and findings left the core runs `pr`
and `publish` for the reviewed commit and asks, and that `publish` takes no other commit without
a clean review. It says in §2.6, where the levels are, that the core asks a person before it
determines stop condition 7. It says in §2.7, at the limit of the rounds and beside the question
about red CI: when the core asks about findings, what it publishes first and why (no finding
goes over a channel), what the question and its context say, the two answers and the reply in
words, stop condition 7 for block and 11 without an answer, that it asks again after a granted
round, that nothing else runs on the pull request, that accepting the findings is merging by
hand and why no answer accepts them (the gate, ADR-006 §2.1), and what follows from a pushed
commit with open findings: its CI runs at GitHub, with `remote` the project's CI/CD deploys it,
and egon reads neither.

ADR-005 says in §2.1 no. 7 and in the table of §2.3 that findings of the review with the rounds
used up are a question first, and that stop condition 7 follows the answer block. ADR-008 §2.1
names the question beside the core's question about red CI. The README's line on used-up fix
rounds, and What's next where it describes the fix rounds and the question about red CI and
where it lists what has not run live, say the same. The review decides this by reading them
against R1 to R5.

## Stop conditions

- The question cannot be asked without changing a channel (`core/channels.ts`,
  `core/telegram.ts`, `core/local-channel.ts`): stop and name why.
- The merge gate (`core/steps/gate.ts`), `egon merge-gate` or `egon merge` would have to
  change, or egon could merge a pull request whose review has open findings after this change:
  stop and name it.
- What FR 0038 and FR 0039 built would have to behave differently (their question, its
  answers, `Failed` and `egon resume <id>` after a red `uat`): stop and name it.
- R3.7 cannot hold without changing what FR 0049 built for other questions, or without a file
  outside `touches`: stop and name why.

## Owner checklist

- After the release: in a sandbox with `limits.fix_rounds: 1`, hand over an FR whose review
  still has a `fix` finding after fix round 1, and answer the question once with "One more fix
  round", once with a reply in words and once with block, over the channel the project uses.
  Once, accept the findings by merging the pull request by hand while the question is open, and
  see the run finish the FR.

## Implementation notes

```metrics
duration_minutes: 46
fix_rounds: 1
tokens: 11922187
cost_usd: 10.04
session_seconds: 1726
stopped: 0
```

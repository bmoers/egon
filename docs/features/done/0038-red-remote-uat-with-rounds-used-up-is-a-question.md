---
id: "0038"
title: A red uat on the test system with the fix rounds used up is a question to a person
origin: owner
depends_on: ["0039"]
touches:
  - core/run.ts
  - core/state.ts
  - core/i18n.ts
  - core/steps/remote-uat.ts
  - core/steps/red-ci.ts
  - test/run-remote.test.ts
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

An FR whose `uat` on the test system is red when its fix rounds are used up is no longer
blocked at once: egon asks a person, with the pull request open, whether to run `uat` again on
the same commit, to grant one more fix round, or to block, as it does for red CI it can neither
explain nor fix.

## Context

- Today a red remote `uat` with the rounds used up is stop condition 7 at once. `core/run.ts`,
  step 11b (lines 1261 to 1270), writes the result into `uatRemote` and calls `fixRound`;
  `fixRound` (lines 1624 to 1637) blocks when `state.fixRound >= roundsAllowed(frc, state)`.
  The evidence of that block is only the title of the quoted text, "uat (stage remote): <how it
  ended> against <url>": `fixRound` writes the last lines only of a text that has a link, and
  the remote `uat`'s has none (`core/steps/remote-uat.ts`, the outcome `ran`). So a test system
  that was down or flaky for one run blocks an FR whose code is fine, minutes after the result,
  and `egon resume <id>` refuses a blocked FR.
- Red CI in the same place is a question (FR 0023; ADR-004 §2.7; ADR-005 §2.1 no. 7, 11 and 12,
  §2.3; ADR-008 §2.1; spec `review/fix-rounds`, "Red CI egon can neither explain nor fix is a
  question to a person" and "The person's answer about red CI decides how it goes on").
  `core/run.ts`, line 1251: `if (state.fixRound >= roundsAllowed(frc, state)) return askCi(…)`.
- What that question built and this one can use as it is:
  - A question of the core is a `QuestionRecord` with the session `CORE_QUESTION` and a record
    of what the core needs to act on the answer (`ci?: CiQuestion`, `core/state.ts`, lines 104
    to 147). Step 2 of `advance` (`core/run.ts`, lines 1053 to 1074) waits for the answer with
    `awaitAnswer`, blocks with stop condition 11 when none comes within `limits.answer_hours`,
    and hands a core's question to `answerCi` instead of resuming a session.
  - `answerCi` (`core/run.ts`, lines 1599 to 1621) maps the answer to an action by the index of
    its option, takes any other text as a hint for one more round, raises `FrState.granted`
    when the rounds are used up, and blocks with stop condition 12 through `stopFr`.
    `roundsAllowed` (line 1529) adds `granted` to `limits.fix_rounds`, and is infinite for an FR
    built in conversation, so such an FR is never asked.
  - The channels take a question as text, context and options and know nothing of its kind
    (`core/channels.ts`, `core/telegram.ts` line 383, `core/local-channel.ts`): nothing changes
    there. Telegram sends the text and the context as they are, each cut to 1500 characters.
  - The texts of the question are in both catalogs of `core/i18n.ts` (`ci.question`,
    `ci.context`, `ci.options`, lines 153, 689 and 905).
  - `core/steps/red-ci.ts` has the text of the comment (`ciComment`) and of a block's evidence
    (`ciEvidence`, `quotedEvidence`).
- What differs from red CI: there is no log on GitHub and no job to re-run. The output of `uat`
  is already in the comment "uat on the test system: failed" on the pull request, with every
  value of `uat_secrets` replaced by its name (`core/steps/remote-uat.ts`, step 6; spec
  `testing/remote-stage`, "No secret of uat leaves the command"). Running it again is egon's
  own step, not a person's: `remoteUat` looks at the deployment anew each time it runs.
- No log leaves the machine over a channel (ADR-008 §2.2; spec `channels/notices`, "What
  Telegram sends is egon's own text"): the question about red CI names the checks, the commit
  and the links, and its lines are in the comment. This question keeps to that.
- FR 0039, which this FR builds on, makes the FR `Failed` where the run comes back to step 11b
  with a red result for the unchanged head (a fix round without a commit), and lets
  `egon resume <id>` forget a red result, so the next run goes through the stage again. Running
  `uat` again after an answer needs the same and no more: the red result forgotten.
- A failed deployment outside Actions (`deploy-red`, `core/run.ts`, line 1266) goes through
  `fixRound` too, and with the rounds used up it is stop condition 7. So is a red `uat` of the
  stage `local`.

## Scope

- In step 11b of `core/run.ts`: a red `uat` with no fix round left is put to a person instead
  of going to `fixRound`.
- The question, its record in the run state, its answers, the comment on the pull request and
  the evidence of a block, with texts in both catalogs.
- Tests in `test/run-remote.test.ts`.
- ADR-004 §2.2 and §2.7, ADR-005, ADR-008 §2.1, the README and What's next.

## Out of scope

- A fix round after a red `uat` that ended without a commit: it stays `Failed` with
  `egon resume <id>`, as FR 0039 has it (see the review record).
- A failed deployment with the rounds used up, and a red `uat` of the stage `local`: stop
  condition 7 as before.
- A red `uat` with fix rounds left: a fix round as before, nobody is asked.
- Running `uat` again without a person, and a limit on how often a person may ask for it.
- The channels themselves (`core/channels.ts`, `core/telegram.ts`, `core/local-channel.ts`) and
  the merge gate.

## Requirements

### R1: The stage runs after green CI, once per head commit

Spec: testing/remote-stage, changed

After the push the CI's checks of the pull request's head come first, and a red check, a
failed deploy job among them, is handled as in every project. Only once they are green does
the stage start. Its result is kept for the head commit: a commit whose remote `uat` ran, green
or red, is not tested again by egon itself, and after a fix round's or a catch-up's push egon
waits for the deployment of the new head. A red result is forgotten only by a person: when
they lift `Failed` of the FR with `egon resume <id>`, or when they answer egon's question about
a red `uat` with running it again. A green one is never forgotten.

#### R1.1: A fix round's push

- **WHEN** a fix round pushed a new commit and its checks are green
- **THEN** egon waits for the deployment of the new commit and runs `uat` against its URL

#### R1.2: A run without a resume

- **WHEN** the remote `uat` of the head commit was red, the FR is `Failed`, and `egon run`
  starts again without `egon resume <id>`
- **THEN** `uat` does not run, and the pull request has no new comment

### R2: A red uat is a fix round

Spec: testing/remote-stage, changed

A red `uat` on the test system starts a fix round. The next build session's brief holds, marked
as a quote, how `uat` ended, the URL and the same lines the comment holds. A green one lets the
FR go on to the merge. Where the run comes back to the stage with the head commit unchanged,
because the round's build session committed nothing, the FR is `Failed`, before the merge gate
is asked: the message names the `uat` on the test system, the URL it failed against and the
commit, says that no new commit followed, and names `egon resume <id>` as the way to run `uat`
again on that commit. Where the FR has no fix round left, a red `uat` starts no round and does
not block the FR: egon asks a person.

#### R2.1: Red

- **WHEN** `uat` against the deployment exits with a code other than 0
- **THEN** the comment says failed, and a fix round starts with the end of the output in its
  brief

#### R2.2: A round without a commit

- **WHEN** `uat` against the deployment of the head was red, and the build session of the fix
  round ends with `done` and no new commit
- **THEN** the FR is `Failed`, `uat` ran once, and the message names the URL, the commit and
  `egon resume 0001`, and not the merge gate

#### R2.3: Red with the rounds used up

- **WHEN** `limits.fix_rounds` is 1 and `uat` against the deployment of the head is red after
  fix round 1
- **THEN** no fix round starts, the FR is not blocked, and a question is open

### R3: A red uat with the fix rounds used up is a question to a person

Spec: testing/remote-stage, added

Where `uat` on the test system is red and the FR has no fix round left, of `limits.fix_rounds`
and of those a person granted, the core asks over the channels, and the pull request stays
open. The comment with the result is written as for every red `uat`; a second comment says that
egon asks, why, and that the pull request stays open until a person answers. The question is
egon's own text: it names the URL `uat` failed against, the commit and the number of fix
rounds, and its context names the pull request, where the output's lines are. No line of
`uat`'s output and no value of `uat_secrets` goes over a channel. It offers three answers, in
this order: run `uat` again, one more fix round, block. An FR built in a person's conversation
is never asked.

#### R3.1: The question

- **WHEN** `limits.fix_rounds` is 1 and `uat` against `https://pr-1.test.example.com` is red
  after fix round 1
- **THEN** one question is asked whose text names that URL, the first seven characters of the
  head commit and one fix round, with three options, and the pull request is open

#### R3.2: Nothing of the output over a channel

- **WHEN** the red `uat` printed a line of its own and the value of `TEST_PASSWORD`
- **THEN** the question's text, context and options hold neither that line nor the value

#### R3.3: The comment

- **WHEN** the question is asked
- **THEN** the pull request has, after the comment that says failed, a comment that says that
  egon asks and that the fix rounds are used up

### R4: The person's answer about a red uat decides how it goes on

Spec: testing/remote-stage, added

The core does what the answer says:

| Answer             | What follows                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------- |
| Run `uat` again    | the red result is forgotten, and the stage runs anew for the same commit                                        |
| One more fix round | a fix round with how `uat` ended, the URL and the output's lines in its brief: the person granted it            |
| A reply in words   | one more fix round with the reply as a quoted hint in the brief                                                 |
| Block              | stop condition 12                                                                                               |

Run anew, the stage takes the newest deployment of the commit, checks its URL against
`deploy_url`, waits until the test system answers, runs `uat`, checks for a deployment that
came between, and writes a new comment; the earlier comment stays. The new result replaces the
earlier one: green lets the FR go on to the merge, red is judged anew, and with no round left
egon asks again. Where the stage ends without a result, the FR is `Failed` as the stage has it.
A granted round counts as those granted about red CI do. The evidence of a block says after how
many fix rounds, and names the commit, the URL, the deployment, how `uat` ended and the pull
request whose comment holds the output; it holds no line of the output. A question that stays
without an answer for `limits.answer_hours` blocks the FR with stop condition 11 and the same
evidence.

#### R4.1: Run again, green

- **WHEN** the person answers with running `uat` again, and `uat` passes now
- **THEN** `uat` ran twice against the URL of the head's deployment, the pull request has a
  second result comment that says passed, the FR is merged, and no round was granted

#### R4.2: Run again, red

- **WHEN** the person answers with running `uat` again, and `uat` is still red
- **THEN** the pull request has a second result comment that says failed, and a second question
  is asked

#### R4.3: The newest deployment

- **WHEN** the head commit got a newer deployment at another URL inside `deploy_url` before the
  person answered with running `uat` again
- **THEN** `uat` runs against the newer deployment's URL

#### R4.4: One more round beyond the limit

- **WHEN** `limits.fix_rounds` is 1, and the person answers "One more fix round"
- **THEN** fix round 2 starts, it is counted as granted, and its brief holds the end of `uat`'s
  output as a quote

#### R4.5: A hint

- **WHEN** the person replies with a sentence of their own
- **THEN** a fix round starts whose brief quotes the sentence as a hint from the person

#### R4.6: Block

- **WHEN** the person answers with block
- **THEN** the FR is blocked with stop condition 12, and the evidence names the URL and the
  commit and holds no line of `uat`'s output

#### R4.7: No answer

- **WHEN** nobody answers within `limits.answer_hours`
- **THEN** the FR is blocked with stop condition 11

### R5: The fix rounds of an FR are limited

Spec: review/fix-rounds, changed

An FR gets at most `limits.fix_rounds` fix rounds (default 2), and those a person granted in
answer to a question about red CI or about a red `uat` on the test system. Where another round
would be needed after that, egon blocks the FR with stop condition 7. The evidence says after
how many rounds, and names what was left: the findings, the paths outside `touches`, each red
check with its link and the last 20 lines of its log, the files of a conflict. Red CI with the
rounds used up is not stop 7 but a question to a person, and so is a red `uat` on the test
system. An FR that comes back from `blocked/`, or that a person has built anew, starts with its
counter at zero.

#### R5.1: Findings after the last round

- **WHEN** `limits.fix_rounds` is 2 and the review after round 2 still has a `fix` finding
- **THEN** the FR is blocked with stop condition 7, and the evidence starts "After 2 fix
  round(s):" and names the finding

#### R5.2: A conflict after the last round

- **WHEN** the rounds are used up and merging the base conflicts
- **THEN** the merge is given up, and the FR is blocked with stop condition 7, the evidence
  naming the base commit and the files

#### R5.3: Red CI after the last round

- **WHEN** the rounds are used up and a CI check is red
- **THEN** the FR is not blocked: the core asks a person

#### R5.4: A red uat on the test system after the last round

- **WHEN** the rounds are used up and `uat` on the test system is red
- **THEN** the FR is not blocked with stop condition 7: the core asks a person

### R6: The documents

Spec: none

ADR-004 says in §2.2, where a red remote `uat` is a fix round, and in §2.7, beside the question
about red CI, that a red `uat` on the test system with the rounds used up is a question with
its three answers. ADR-005 says so in §2.1 no. 7 and no. 12 and in the table of §2.3, and
ADR-008 §2.1 names it beside the core's question about red CI. The README's line on used-up fix
rounds and its paragraph on `remote`, and What's next where it describes the question about
red CI, say the same. The review decides this by reading them against R1 to R5.

## Stop conditions

- The question cannot be asked without changing a channel (`core/channels.ts`,
  `core/telegram.ts`, `core/local-channel.ts`): stop and name why.
- FR 0039's behaviour (a round without a commit is `Failed`; `egon resume <id>` forgets a red
  result) would have to change: stop and name it.

## Owner checklist

- After the release: in a sandbox with `test_env: [remote]` and `limits.fix_rounds: 0`, make
  `uat` fail for a reason outside the code, and answer the question once with each option, over
  the channel the project uses.

## Implementation notes

```metrics
duration_minutes: 38
fix_rounds: 1
tokens: 11311718
cost_usd: 10.38
session_seconds: 1647
stopped: 0
```

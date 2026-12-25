# Fix rounds

## Purpose

An FR that does not pass goes back to its build session with what was found, instead of
stopping at once: a finding of the review, a red check, a conflict with the base. A fix round is
one such way back. This is for the people who hand FRs over: what egon can put right itself, it
does, within a limit; where it cannot say why a check is red, a person decides with the pull
request open.

Fix rounds are counted per FR in the run state. A round's build session continues the session
that built the FR, the review after it stays a session of its own, and the core decides how
much of the review runs again. What a session cost is counted once, however often it is resumed
or continued.

## Requirements

### Requirement: Findings send an FR back to the build

`egon run` starts a fix round for an FR when one of these is found on its branch:

| Found                                                                              | By                   |
| ---------------------------------------------------------------------------------- | -------------------- |
| a finding of the level `fix`, or a weakened test the review does not justify       | the review session   |
| a path outside `touches`, or another finding of the core's checks of the branch    | the core             |
| a red `verify`, `pr` or `uat` command, or an image of a screen that `uat` left out | the core             |
| a red CI check on the pushed commit whose log could be read                        | GitHub               |
| a red deployment or a red `uat` on the test system                                 | the stage `remote`   |
| a conflict when the base is merged into `fr/<id>`                                  | the core's catch-up  |

A fix round raises the FR's counter by one, writes the event `fix-round` and a brief for the
build session that lists what sent the FR back: the review's findings with their level, the
paths outside `touches`, and the red checks as quotes. What is a stop condition is never a fix
round: a session that sees one reports it, and the core carries it out.

#### Scenario: A finding of the review

- **WHEN** a review ends with a finding of the level `fix`
- **THEN** the FR's fix round is 1, and the brief of the next build session names the finding

#### Scenario: A path outside touches

- **WHEN** the branch changes a file the FR's `touches` do not cover
- **THEN** a fix round starts, and its brief names the path

#### Scenario: A red check with a log

- **WHEN** a CI check is red on the pushed commit and its log can be read
- **THEN** a fix round starts with the log's lines in the brief, and nobody is asked

### Requirement: A finding of form never starts a round by itself

A review ends clean when no finding has the level `fix` and every weakened test is justified;
the review session says so in its result, and a clean review sends nothing back, whatever
`polish` and `note` findings it has. egon checks that statement against the findings and the
weakened tests of the same result: a result that calls itself clean with a `fix` finding or an
unjustified weakened test, or not clean without either, is not valid, and the review session is
`Failed`. When a fix round comes, its brief carries the `polish` findings too, and the build
session fixes them along. They are not part of the evidence when the rounds are used up.

#### Scenario: Only polish

- **WHEN** a review has one finding, of the level `polish`
- **THEN** no fix round starts, and the finding goes to the pull request

#### Scenario: Not clean with only polish

- **WHEN** a review's result says it is not clean, and its only finding has the level `polish`
- **THEN** the result is not valid, the review session is `Failed`, and no fix round starts

#### Scenario: Polish beside a fix

- **WHEN** a review has a `fix` finding and a `polish` finding
- **THEN** the round's brief names both

### Requirement: The fix rounds of an FR are limited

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

#### Scenario: Findings after the last round

- **WHEN** `limits.fix_rounds` is 2 and the review after round 2 still has a `fix` finding
- **THEN** the FR is not blocked: the core asks a person

#### Scenario: A conflict after the last round

- **WHEN** the rounds are used up and merging the base conflicts
- **THEN** the merge is given up, and the FR is blocked with stop condition 7, the evidence
  naming the base commit and the files

#### Scenario: Red CI after the last round

- **WHEN** the rounds are used up and a CI check is red
- **THEN** the FR is not blocked: the core asks a person

#### Scenario: A red uat on the test system after the last round

- **WHEN** the rounds are used up and `uat` on the test system is red
- **THEN** the FR is not blocked with stop condition 7: the core asks a person

### Requirement: A fix round continues the build session

The build session of a fix round continues the FR's last build session that ended with `done`:
it starts with everything that session knew, under a session ID of its own, with a record, a log
and a cost of its own that name the session it continues. It gets the same fixed command, the
same model, effort, permission mode, settings, plugin and isolation, and the same environment as
a new build session, so what is denied to a build session is denied to it. The first build of an
FR is a new session. A round's session that asks a question is resumed with the answer under its
own ID. The build skill tells a continued session three things: what it remembers of the code
holds only as far as the commits say, the brief of this round replaces every earlier one, and a
finding is judged against the FR, not against what it meant when it built.

#### Scenario: Round 1

- **WHEN** the review sends an FR back and round 1 starts
- **THEN** the build session continues round 0's build session under a new ID, and its record
  names round 0's session as the one it continues

#### Scenario: Round 2

- **WHEN** round 2 starts after round 1 was built by a continued session
- **THEN** it continues round 1's session, not round 0's

#### Scenario: A question in a continued round

- **WHEN** a continued session asks a question and the answer comes
- **THEN** that session is resumed by its own ID, and still names the session it continues

### Requirement: A new session builds a round where none can be continued

A fix round is built by a new session where no build session of the FR ended with `done`, and
where the continued session of this round ended without a status. That failure is the round's
first failed session: the event `build-continue-failed` says that the round falls back, the next
attempt is a new session, and a second failed session of the round makes the FR `Failed`.

#### Scenario: The continued session fails

- **WHEN** the continued session of round 1 ends without a status
- **THEN** the event `build-continue-failed` is written, and the next attempt of round 1 is a
  new session that continues nothing

#### Scenario: Nothing to continue

- **WHEN** round 1 starts and no build session of the FR ended with `done`
- **THEN** a new session builds it

### Requirement: After a fix round the review is a follow-up or a full review

The review after a fix round is a new session that sees nothing of the builder's conversation.
The core decides how it runs. It is a follow-up when a fix round came since the last review, the
commit of the last review is an ancestor of the new head, no merge commit lies between them, and
every file the fix changed outside the features folder was in the change the last review saw. In
every other case it is a full review, and the brief says why: no earlier review, no fix round
since the last one, the base merged in, or a file the last review did not see. Files decide, not
lines.

A follow-up gets the last review's result, what the round was for, and the range of the fix. It
checks that each finding is resolved, reads every file the fix changed in full, judges the fix
for bugs and security problems, and runs neither `/code-review` nor `/security-review`. A full
review runs as the first one did; the level of its `/code-review` is never lower than in an
earlier review of the same FR, also when the fix made the change smaller.

#### Scenario: A fix in files the review saw

- **WHEN** a fix round changed only files that were in the change the last review saw
- **THEN** the review's brief asks for a follow-up, with the range from the last reviewed commit
  to the head

#### Scenario: A fix in a new file

- **WHEN** a fix round changed one line in a file the last review did not see
- **THEN** the review is full, and the brief names the file as the reason

#### Scenario: After a conflict round

- **WHEN** the base was merged into the branch since the last review
- **THEN** the review is full

#### Scenario: The level does not sink

- **WHEN** the first review ran `/code-review` at `medium` and a fix round shrinks the change
  below the limit for `low`
- **THEN** the next full review runs at `medium`

### Requirement: The log of a red CI check reaches the build session

For a red check that is a job of GitHub Actions, the round's brief has the check's name and
result, its link, and at most 200 lines of the job's log, marked as a quote: the places that
look like a failure first (`##[error]`, `not ok`, `FAIL`, `Unhandled`, a line with `Error:` or
`Exception:`, `panic:`, `Traceback`), each with a few lines around it, then the end of the log.
Parts left out are named with their number of lines, and a line longer than 500 characters is
cut. Escape sequences, control characters and the time before each line are removed. Where
egon's own `verify` was green on the same commit, the brief says so. For a red check that is no
job of GitHub Actions the core reads no log, and the brief says so and gives the link. A log
that could not be read is never shown as an empty one: it is named unreadable with GitHub's or
`gh`'s reason, and the event `ci-log-unreadable` is written.

#### Scenario: Colour codes

- **WHEN** a job's log has colour codes
- **THEN** the brief quotes it without them

#### Scenario: An error in the middle

- **WHEN** an unhandled error stands in the middle of a long log whose end says "1 error"
- **THEN** both are in the brief's lines

#### Scenario: A log that is kept back

- **WHEN** the job's log cannot be fetched
- **THEN** it counts as unreadable with the reason given, and nothing says "(no output)"

### Requirement: Red CI egon can neither explain nor fix is a question to a person

The core asks over the channels, and the pull request stays open, in three cases:

- the log of a red job of GitHub Actions could not be read;
- the fix rounds are used up and red CI is what is left;
- a fix round for red CI alone ended without a commit, with `done` or with a stop condition.

The question names the checks, the commit and the links of the runs. A comment on the pull
request says why egon asks and holds the log's lines and what the build session said or which
stop it reported; no line of a log goes over a channel. The session's stop is not carried out:
it goes into the question. The build skill tells a session that cannot make the failure happen
and sees nothing to fix in the code to commit nothing and end with `done`, never with a guess
about the CI. Where the checks of that commit are green by the time the round ends, nothing is
asked.

#### Scenario: An unreadable log

- **WHEN** a check is red and its log could not be read, with fix rounds left
- **THEN** no fix round starts, the question goes out, and the pull request is open with egon's
  comment

#### Scenario: A round that changed nothing

- **WHEN** the build session of a round for red CI ends with `done` and no new commit
- **THEN** the core asks, and the comment quotes the session's summary

#### Scenario: A stop in such a round

- **WHEN** that session reports a stop condition and no new commit
- **THEN** the FR is not blocked: the core asks, and the question names the stop's number

### Requirement: The person's answer about red CI decides how it goes on

The question offers up to three answers, and the core does what the answer says:

| Answer             | What follows                                                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Re-run             | a person re-runs the failed jobs on GitHub; egon waits for a new attempt on the same commit, and the old result counts as not yet run  |
| One more fix round | a fix round with the checks and their logs, also beyond `limits.fix_rounds`: the person granted it                                     |
| A reply in words   | one more fix round with the reply as a quoted hint in the brief                                                                        |
| Block              | stop condition 12, the evidence naming each check with its link and last lines, and the session's stop where it reported one           |

Re-run is offered only where every red check is a job of GitHub Actions. egon never re-runs a
job itself. After a new attempt, green goes on and red is judged anew. Where no new attempt
comes within `limits.ci_minutes`, the FR is `Failed`, and the message names the checks and
`egon resume <id>`. A question that stays without an answer for `limits.answer_hours` blocks the
FR with stop condition 11 and the same evidence.

#### Scenario: Re-run

- **WHEN** the person answers with re-run and starts the job again, and it ends green
- **THEN** the FR goes on to the merge without a fix round

#### Scenario: Re-run without a new attempt

- **WHEN** the person answers with re-run and no new attempt comes within `limits.ci_minutes`
- **THEN** the FR is `Failed`, and the old red result did not count as the new one

#### Scenario: One more round beyond the limit

- **WHEN** the rounds are used up and the person answers "One more fix round"
- **THEN** a further round starts, and it is counted as granted

#### Scenario: A hint

- **WHEN** the person replies with a sentence of their own
- **THEN** a fix round starts whose brief quotes the sentence as a hint from the person

#### Scenario: Block

- **WHEN** the person answers with block
- **THEN** the FR is blocked with stop condition 12, and the evidence has the checks' links

#### Scenario: Another red check than an Actions job

- **WHEN** one of the red checks is no job of GitHub Actions
- **THEN** the question does not offer a re-run

#### Scenario: No answer

- **WHEN** nobody answers within `limits.answer_hours`
- **THEN** the FR is blocked with stop condition 11

### Requirement: A conflict when catching up is a fix round

The core merges the base into `fr/<id>`, never a rebase. Where that merge conflicts in files a
session may change, a fix round starts: the merge waits open for the build session with the base
commit fixed at that moment, and the brief names the files, and the lockfiles among them, which
are never resolved by hand. The session resolves the conflict and commits the merge. The core
then holds the merge commit to rules: it has exactly the FR's head and that base commit as
parents, it differs from what git merges by itself only in the files that had conflicts, and no
merge is open, no path unmerged and no conflict marker left. Otherwise the round is lost: its
commits are dropped, a notice says why, and the next merge of the base starts a round again,
whose brief names why the last one was lost. Commits after the merge commit are an ordinary fix.
The review after it is full and gets the base's commits that changed the conflicting files.

A conflict in the features folder makes the FR `Failed`: those files are not a session's. A
conflict only in the specs the core writes for the FR needs no session and no round: the base's
version holds, and the core writes the FR's requirements into it again.

#### Scenario: Resolved

- **WHEN** the base changed a line the FR changed too, and the session keeps both and commits the
  merge
- **THEN** the round holds, the review sees the base's commits for that file, and the FR goes on

#### Scenario: The merge left open

- **WHEN** the session ends without a merge commit
- **THEN** the round is lost, and the next round's brief says so

#### Scenario: A merge commit that changes more

- **WHEN** the merge commit changes a file that had no conflict
- **THEN** the round is lost

#### Scenario: A conflict in an FR file

- **WHEN** merging the base conflicts in a file below the features folder
- **THEN** the FR is `Failed`, and the message asks a person to resolve it

### Requirement: An FR a person merged by hand is let go

Where an FR with run state lies in `done/` on the base and no pull request of the FR was
merged, because a person brought its work to the base another way, the run lets it go at its
next look: it closes the FR's open pull requests with a word why, removes its working copies
and the branches of a blocking pull request, keeps the FR's commits on a local branch
`fr/<id>-blocked-<n>` and the run state beside it, says so in one line, and goes on with the
queue. An FR whose pull request was merged is finished as always, whoever merged it, egon or a
person: the check after the merge, then the finish.

#### Scenario: Done by hand

- **WHEN** a person merged an FR's work by hand, so that it lies in `done/` on the base, and
  closed its pull request
- **THEN** the run says that it releases the FR and where the run state is kept, and takes the
  next FR

#### Scenario: The pull request merged by a person

- **WHEN** a person merged the FR's open pull request on GitHub, and the run looks again
- **THEN** the run goes on with the check after the merge and the finish: the FR is complete,
  and the run says that it is merged, not that it is released

### Requirement: An FR whose pull request a person closed waits for their decision

Where the pull request of an FR was closed without a merge and the FR still lies in `ready/`,
the run ends at that FR and takes no other. Its notice names the person's two ways:
`egon resume <id> --rebuild` and `egon resume <id> --block` (in autonomous operation as
`egon host do resume`). `--rebuild` lets the FR go as above, and the next run builds it anew
from the base, with its counters at zero. `--block` opens a blocking pull request with stop
condition 12; after a closed blocking pull request, a new one with the stop the FR had. Both are
refused for an FR without run state, for one whose pull request is open or merged, and for one
that lies elsewhere than in `ready/` alone.

#### Scenario: Closed, still in ready/

- **WHEN** a person closed the FR's pull request without a merge
- **THEN** the run ends with "PR #<n> was closed without a merge", and the notice names
  `--rebuild` and `--block`

#### Scenario: Rebuild

- **WHEN** the person runs `egon resume <id> --rebuild`
- **THEN** the FR is released, and the next run starts it again from the base

#### Scenario: Block

- **WHEN** the person runs `egon resume <id> --block`
- **THEN** a blocking pull request is opened with stop condition 12

#### Scenario: An open pull request

- **WHEN** the FR's pull request is open, or the FR lies in `done/`
- **THEN** both decisions are refused, and nothing changes

### Requirement: A session's cost is counted once

A session's record holds the tokens, the tokens by kind and the cost of that session's own runs.
Claude Code reports totals over a session's whole history, its earlier runs and, for a session
that continues another, that one's history too. So a record counts the difference to the last
total known: its own from the run before, or what the continued session had come to when the
round started. A session resumed after a question or an interruption does not count its earlier
runs again, and the records of an FR's rounds add up to what was reported in all. A difference
is never negative. A record written by an earlier release keeps its figures. The time of a
session is per run and is added up.

#### Scenario: Resumed after a question

- **WHEN** a session's first run reports a total cost of 0.10 and its resumed run 0.14
- **THEN** the record says 0.14, not 0.24, and the tokens likewise

#### Scenario: A continued round

- **WHEN** round 0's session ended at a total of 0.30 and round 1's continued session reports
  0.42
- **THEN** round 1's record says 0.12, round 0's still 0.30, and the FR's sum is 0.42

#### Scenario: A total below the one known

- **WHEN** a run reports less than the total its record knows
- **THEN** the record's figures do not go down

### Requirement: A question ends when the pull request of its FR is merged or closed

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

#### Scenario: Merged while egon waits

- **WHEN** the core's question about red CI is open, no channel has an answer, and a person
  merges the pull request, with the base green after it
- **THEN** the same run goes on with the check after the merge and the finish: the FR is
  complete, the notice says merged, no fix round was granted and nothing is blocked
- **AND** the channel was told once that the question is closed, with GitHub named and that the
  pull request was merged

#### Scenario: Closed while egon waits

- **WHEN** the core's question about red CI is open, no channel has an answer, and a person
  closes the pull request without a merge
- **THEN** the run ends at the FR with "PR #1 was closed without a merge", the notice names
  `egon resume 0001 --rebuild` and `egon resume 0001 --block`, and nothing is blocked
- **AND** `egon status` shows no open question for the FR

#### Scenario: A session's question

- **WHEN** the build session of a fix round for red CI asked a question, no channel has an
  answer, and a person merges the pull request, with the base green after it
- **THEN** the session is not resumed, and the run goes on with the check after the merge and
  the finish: the FR is complete

#### Scenario: Merged between two runs

- **WHEN** the run that asked about red CI has ended, a person merges the pull request, and
  `egon run` starts again
- **THEN** it waits for no answer and finishes the FR, and the run state's question is ended

#### Scenario: A look that fails

- **WHEN** GitHub does not answer one look at the pull request, and the person's answer comes
  at the next poll
- **THEN** the run does not end: it takes the answer and does what it says

### Requirement: Findings of the review with the fix rounds used up are a question to a person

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

#### Scenario: The question

- **WHEN** `limits.fix_rounds` is 1 and the review after fix round 1 has one `fix` finding, in
  `src/a.ts` with the text "off by one"
- **THEN** the FR is not blocked, and one question is asked whose text names 1 finding, 1 fix
  round and the first seven characters of the head commit, whose context names the pull
  request's link, and which has two options
- **AND** neither the question's text nor its context nor its options hold "off by one" or
  `src/a.ts`

#### Scenario: The pull request

- **WHEN** the question is asked
- **THEN** `fr/0001` on origin is at the reviewed commit, the pull request is open with the
  review's title, its first comment is the review's result with the finding, and its second
  says that egon asks and that the fix rounds are used up

#### Scenario: What counts as a finding

- **WHEN** the review after the last round has one `fix` finding, one weakened test it does not
  justify and one `polish` finding
- **THEN** the question names 2 findings

#### Scenario: Fix rounds left

- **WHEN** `limits.fix_rounds` is 2 and the review after fix round 1 has a `fix` finding
- **THEN** fix round 2 starts, nobody is asked, and nothing was pushed for that commit

#### Scenario: A red pr

- **WHEN** the fix rounds are used up, the review has a `fix` finding, and the profile's `pr`
  command is red
- **THEN** nothing is pushed, nobody is asked, and the FR is blocked with stop condition 7, the
  evidence naming the finding and how `pr` ended

#### Scenario: A red check meanwhile

- **WHEN** the question is open and a check of the pushed commit is red
- **THEN** egon starts no fix round and asks nothing about red CI: the one open question is the
  one about the findings

#### Scenario: The gate

- **WHEN** the question is open and `egon merge-gate 0001` judges the pull request
- **THEN** it does not pass, and a reason says that there is no review result without open
  findings for the head

### Requirement: The person's answer about the findings decides how it goes on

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

#### Scenario: One more round beyond the limit

- **WHEN** `limits.fix_rounds` is 1, the review after fix round 1 has a `fix` finding and a
  `polish` finding, and the person answers "One more fix round"
- **THEN** fix round 2 starts, it is counted as granted, and its brief names both findings

#### Scenario: A hint

- **WHEN** the person replies with a sentence of their own
- **THEN** a fix round starts, counted as granted, whose brief names the finding and quotes the
  sentence as a hint from the person

#### Scenario: Clean after the granted round

- **WHEN** the review after the granted round is clean and the checks of the new commit are
  green
- **THEN** the pull request has the new commit and a second review comment that says that no
  finding needs a fix, and egon merges it

#### Scenario: Findings again

- **WHEN** the review after the granted round still has a `fix` finding
- **THEN** the new commit is pushed to the same pull request with its review as a comment, and
  a second question is asked that names 2 fix rounds

#### Scenario: Block

- **WHEN** `limits.fix_rounds` is 1 and the person answers with block
- **THEN** the FR is blocked with stop condition 7, the evidence starts "After 1 fix round(s):"
  and names the finding, and the pull request is closed with a comment that holds that reason

#### Scenario: No answer

- **WHEN** nobody answers within `limits.answer_hours`
- **THEN** the FR is blocked with stop condition 11, the evidence names the finding, and the
  pull request is closed

#### Scenario: Accepted by a merge

- **WHEN** the question is open, no channel has an answer, and a person merges the pull
  request, with the base green after it
- **THEN** the run goes on with the check after the merge and the finish: the FR is complete,
  no round was granted and nothing is blocked

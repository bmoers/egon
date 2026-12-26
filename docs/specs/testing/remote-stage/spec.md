# The test stage remote

## Purpose

A project with `remote` in `test_env` gets every FR tested on the test system its CI/CD
deployed the pull request to, after the push. egon finds the test system's URL in GitHub's
deployment of the pull request's head commit, checks it against the profile, waits until it
answers, runs the acceptance tests `uat` against it with accounts only egon reads, and writes
the result into the pull request. egon's own merge waits for a green result.

egon never deploys and never writes a workflow: the project's CI/CD does, and a person sets it
up from a skeleton egon brings. The test system holds test data only, and the accounts `uat`
logs in with are accounts of that system, never of production. The stage `local`, which tests
against an instance of the working copy before the push, is a capability of its own.

## Requirements

### Requirement: The profile names the stage, the environment and where a test system may be

`test_env` takes `[remote]` and `[local, remote]`. With `remote`, the profile needs
`commands.uat` and `deploy_url`. `deploy_environment` is the name of a GitHub environment
(letters, digits, `.`, `_` and `-`), default `test`. `limits.deploy_minutes` is a positive
number of minutes, default 30. `uat_secrets` is a list of names of environment variables
(capital letters, digits and `_`), each once; a name the core sets itself, or one that would
bring back a credential the environment of a command is built to keep out, is refused, and no
other setting allows it. Without `remote`, `deploy_url` and `uat_secrets` are refused.

#### Scenario: remote alone

- **WHEN** the profile has `test_env: [remote]`, `commands.uat` and
  `deploy_url: ["https://test.example.com"]`
- **THEN** reading it reports no problem, and `deploy_environment` is `test`

#### Scenario: deploy_url is missing

- **WHEN** the profile has `test_env: [remote]` and no `deploy_url`
- **THEN** reading it reports a problem that names `deploy_url`

#### Scenario: A name the core keeps

- **WHEN** `uat_secrets` names `GH_TOKEN` or `PATH`
- **THEN** reading it reports a problem that names it

#### Scenario: Secrets without the stage

- **WHEN** the profile has `test_env: [local]` and `uat_secrets: [TEST_PASSWORD]`
- **THEN** reading it reports a problem saying that only the remote `uat` gets them

### Requirement: deploy_url is a list of origins with a narrow wildcard

An entry of `deploy_url` is an origin: `https` only, a host in lower case, no path, no query,
no user, and not the default port `:443`. `*` stands for letters, digits and `-` within one
label, never for a dot, and only one label may have it. A label of `*` alone, or of `*` and `-`
only, needs three fixed labels after it; a label with a letter or digit of its own beside the
`*` needs two. A URL is allowed when it is an `https` URL without a user and its origin matches
one entry as a whole.

#### Scenario: Origins that are fine

- **WHEN** `deploy_url` has `https://*.test.example.com` and `https://pr-*.example.com`
- **THEN** reading it reports no problem
- **AND** `https://pr-7.example.com` is allowed, while `https://www.example.com` and
  `https://a.b.test.example.com` are not

#### Scenario: An origin that is none

- **WHEN** `deploy_url` has `http://test.example.com`, `https://test.example.com/app`,
  `https://*.example.com`, `https://**.example.com`, `https://pr-*.com` or
  `https://test.example.com:443`
- **THEN** reading it reports a problem for each

#### Scenario: A path on the deployment's URL

- **WHEN** `deploy_url` is `["https://pr-*.test.example.com"]` and a deployment names
  `https://pr-7.test.example.com/app`
- **THEN** the URL is allowed

### Requirement: The secrets of uat are stored by a person and read by the core alone

`egon secret uat <NAME>` asks for a value, hidden, and stores it in the person's Keychain for
this repository; in a repository that runs autonomously it refuses and names `egon host secret
uat <NAME>`, which stores the value as a file of the core user with mode 0600 in a folder
`secrets/uat/` with mode 0700. `<NAME>` is a name as `uat_secrets` lists it. A value has at
least eight characters, no line break and no blank at either end; anything else is refused and
nothing is stored. Only the core reads the values, and it puts them into the environment of
the remote `uat` and of nothing else: not of the local `uat`, of `up`, `down`, `verify` or any
other profile command, and not of a session.

#### Scenario: Only the remote uat sees them

- **WHEN** `uat_secrets` is `[TEST_PASSWORD]`, the value is stored, and an FR runs through
- **THEN** the remote `uat` sees `TEST_PASSWORD`, and no session and no other command has it in
  its environment

#### Scenario: A short value

- **WHEN** `egon secret uat TEST_PASSWORD` gets a value of five characters
- **THEN** it is refused, and nothing is stored

#### Scenario: A name that is no name

- **WHEN** `egon host secret uat ../claude-token` runs
- **THEN** it is refused, and no file is written

#### Scenario: A locked Keychain

- **WHEN** `egon secret uat TEST_PASSWORD` runs while the Keychain is locked
- **THEN** it is refused with the command that unlocks the Keychain

### Requirement: The stage runs after green CI, once per head commit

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

#### Scenario: A fix round's push

- **WHEN** a fix round pushed a new commit whose review is clean, and its checks are green
- **THEN** egon waits for the deployment of the new commit and runs `uat` against its URL

#### Scenario: A run without a resume

- **WHEN** the remote `uat` of the head commit was red, the FR is `Failed`, and `egon run`
  starts again without `egon resume <id>`
- **THEN** `uat` does not run, and the pull request has no new comment

#### Scenario: A commit pushed with open findings

- **WHEN** `test_env` has `remote`, the fix rounds are used up, the review of the head has a
  `fix` finding, and the commit egon pushed for its question has a deployment
- **THEN** `uat` does not run, the pull request has no comment about `uat` on the test system,
  and the question about the findings is open

### Requirement: The core waits for the deployment of the head commit

egon looks in the environment `deploy_environment` for the newest deployment of the pull
request's head commit and reads its newest status. A status `success` with an
`environment_url` goes on. A status `inactive` does not wait: it counts like a deployment that
came between. Any other state but `failure`, `error` and `inactive`, a `success` without a
URL, a deployment without a status and no deployment at all mean waiting: egon looks again
until `limits.deploy_minutes` are over. Then the FR is `Failed`, and the message names the
commit, the environment, the limit and what was last seen, and says that this is a matter for
the CI/CD, not for the FR. Only the newest deployment of the commit counts: while a newer one
is on its way, an older one that is `inactive` changes nothing. egon never triggers or re-runs
a deployment.

#### Scenario: The deployment comes

- **WHEN** the newest deployment of the head is `in_progress` first and `success` with
  `environment_url: https://pr-7.test.example.com` later, within the limit
- **THEN** egon goes on with that URL

#### Scenario: No deployment in time

- **WHEN** no deployment of the commit reaches `success` with a URL within
  `limits.deploy_minutes`
- **THEN** the FR is `Failed`, `uat` did not run, and the message names the environment, the
  commit and the limit

#### Scenario: Two deployments of the commit

- **WHEN** the commit has two deployments, because its deploy job ran again
- **THEN** egon takes the newer one

#### Scenario: The commit is being deployed again

- **WHEN** the head has an earlier deployment whose newest status is `inactive` and a newer one
  that is `in_progress`
- **THEN** egon waits for the newer one as for any deployment on its way, and the FR is not
  `Failed` for the `inactive` one: at the limit the message is that of no deployment in time
  and names `in_progress`

#### Scenario: The commit was deployed again

- **WHEN** the head has an earlier deployment whose newest status is `inactive` and a newer one
  with `success` and `environment_url: https://pr-7.test.example.com`
- **THEN** `uat` runs with `EGON_ENV_URL=https://pr-7.test.example.com`

### Requirement: A failed deployment is a fix round

Where the newest status of the head's newest deployment is `failure` or `error`, a fix round
starts. Its brief holds, marked as a quote, the deployment with its commit, environment and
state, the status's description, and the status's log URL as a link where it has one.

#### Scenario: The deploy failed

- **WHEN** the newest status of the head's deployment is `failure` with a description and a log
  URL
- **THEN** `uat` does not run, and the next build session's brief holds the description as a
  quote and the log URL

### Requirement: uat never runs against a URL outside deploy_url

Before anything goes to the deployment's URL, egon checks it against `deploy_url`. A URL no
entry allows makes the FR `Failed`: `uat` does not run, no request goes to the URL, no fix
round starts, and the message names the deployment, the URL and the entries of `deploy_url`.

#### Scenario: A URL outside deploy_url

- **WHEN** the deployment's `environment_url` is `https://www.example.com`, and `deploy_url` is
  `["https://pr-*.test.example.com"]`
- **THEN** `uat` does not run, the FR is `Failed`, and the message names the URL and
  `deploy_url`

### Requirement: The core waits until the test system answers

egon asks the URL until it answers with a status below 500, within `limits.command_minutes`.
A test system that does not answer in time, or only with 5xx, makes the FR `Failed` and is no
fix round: the message names the URL, the limit and the last status, and says that the FR
cannot fix that.

#### Scenario: The test system does not answer

- **WHEN** the deployment is `success` and its URL answers nothing or 503 until the limit
- **THEN** `uat` does not run, the FR is `Failed`, no fix round starts, and the message names
  the URL

### Requirement: uat runs against the deployment's URL with the secrets

egon runs the profile's `uat` in the FR's working copy with `EGON_ENV_URL` set to the
deployment's URL and with every value of `uat_secrets` under its name, under
`limits.command_minutes`. It is the same command as in the stage `local`. A secret that is not
stored, or a Keychain that cannot be read, makes the FR `Failed` with `uat` not run; the
message names the secret and the command that stores it.

#### Scenario: uat against the deployment's URL

- **WHEN** the deployment of the head has a status `success` with
  `environment_url: https://pr-7.test.example.com`, and `deploy_url` is
  `["https://pr-*.test.example.com"]`
- **THEN** `uat` runs with `EGON_ENV_URL=https://pr-7.test.example.com`

#### Scenario: A locked Keychain

- **WHEN** the Keychain is locked when the stage comes to `uat`
- **THEN** the FR is `Failed`, and the message says that `uat` did not run

### Requirement: A deployment that came between voids the result

After `uat` egon reads the environment's deployments again. Where a newer deployment of
another commit succeeded with the same URL, another pull request took the instance while `uat`
ran: the result does not count, whether green or red. The same holds where egon's own
deployment is `inactive` by then and no newer deployment of the same commit succeeded at the
same URL. The FR is `Failed`, no comment is written, and the message names the deployment that
took the URL and the way on: deploy the commit again, with `gh run rerun <run> --failed` for
the run of the deployment's log URL where it has one, then `egon resume <id>`. After the
resume egon takes the newest deployment of the commit. A newer deployment with another URL is
another instance and changes nothing, and neither does a new deployment of the same commit at
the same URL.

Before `uat` the same holds without a result: where the newest status of the head's newest
deployment is `inactive`, at the first look or at a later one, the instance is not the FR's
any more. The FR is `Failed` at once, without waiting for `limits.deploy_minutes`: `uat` does
not run, no request goes to a URL, no fix round starts and no comment is written. The message
names the deployment, the commit and the environment, says that the deployment is `inactive`
and that `uat` did not run, and names the same way on. The run for `gh run rerun` is that of
the newest status of the deployment that has a log URL, since the `inactive` status may have
none; where no status has one, the message names the way on without that command.

#### Scenario: Another pull request took the instance

- **WHEN** after `uat` a newer deployment of another commit has the same `environment_url`
- **THEN** the FR is `Failed`, and the message names that deployment and its commit,
  `gh run rerun` and `egon resume <id>`

#### Scenario: Another pull request, another instance

- **WHEN** after a green `uat` against `https://pr-7.test.example.com` a newer deployment of
  another commit has `environment_url: https://pr-8.test.example.com`
- **THEN** the result counts, and the FR goes on to the merge

#### Scenario: The same commit deployed again

- **WHEN** during `uat` the head's deploy job ran again, at the same URL, and set the earlier
  deployment `inactive`
- **THEN** the result counts

#### Scenario: After the deploy job ran again

- **WHEN** the FR was `Failed` because its instance was taken, the commit got a newer
  deployment, and a person ran `egon resume <id>`
- **THEN** the next run runs `uat` against the newer deployment's URL

#### Scenario: Inactive before uat

- **WHEN** the head's only deployment has the statuses `success` with a log URL
  `…/actions/runs/77/job/88` and then `inactive` with the same log URL, and the stage starts
- **THEN** the FR is `Failed` at the first look, without a pause for `limits.deploy_minutes`;
  `uat` did not run, no request went to the URL, the pull request has no comment of the stage,
  and the message names the deployment, `inactive`, `gh run rerun 77 --failed -R <owner>/<repo>`
  and `egon resume <id>`

#### Scenario: The inactive status has no log URL

- **WHEN** the head's only deployment has the statuses `success` with a log URL
  `…/actions/runs/77/job/88` and then `inactive` without a log URL
- **THEN** the FR is `Failed` at once, and the message names
  `gh run rerun 77 --failed -R <owner>/<repo>` and `egon resume <id>`

#### Scenario: No status has a log URL

- **WHEN** the head's only deployment has the statuses `success` and then `inactive`, neither
  with a log URL
- **THEN** the FR is `Failed` at once, and the message names `egon resume <id>` and no
  `gh run rerun`

#### Scenario: Inactive before uat, then deployed again

- **WHEN** the FR was `Failed` because its deployment was `inactive` before `uat`, the commit
  got a newer deployment with `success` and a URL, and a person ran `egon resume <id>`
- **THEN** the next run runs `uat` against the newer deployment's URL

### Requirement: The result is a comment on the pull request

When `uat` ran and its result counts, egon writes a comment on the pull request under the
heading "uat on the test system: passed" or "… failed": the URL, the commit, the deployment
and its environment, how `uat` ended, and at most the last 200 lines of its output as a quote,
cut to its last 50,000 characters where they are longer; the whole output is in the log. The
result is a comment only: egon writes no commit status for it.

#### Scenario: The comment

- **WHEN** `uat` against the deployment ends green
- **THEN** the pull request has a comment that says passed and names the URL, the commit and
  the deployment

#### Scenario: A long output

- **WHEN** the last 200 lines of `uat`'s output are longer than GitHub takes in a comment
- **THEN** the comment is written, with the end of the output, and says that the output goes on
  in the log

### Requirement: A red uat is a fix round

A red `uat` on the test system starts a fix round. The next build session's brief holds, marked
as a quote, how `uat` ended, the URL and the same lines the comment holds. A green one lets the
FR go on to the merge. Where the run comes back to the stage with the head commit unchanged,
because the round's build session committed nothing, the FR is `Failed`, before the merge gate
is asked: the message names the `uat` on the test system, the URL it failed against and the
commit, says that no new commit followed, and names `egon resume <id>` as the way to run `uat`
again on that commit. Where the FR has no fix round left, a red `uat` starts no round and does
not block the FR: egon asks a person.

#### Scenario: Red

- **WHEN** `uat` against the deployment exits with a code other than 0
- **THEN** the comment says failed, and a fix round starts with the end of the output in its
  brief

#### Scenario: A round without a commit

- **WHEN** `uat` against the deployment of the head was red, and the build session of the fix
  round ends with `done` and no new commit
- **THEN** the FR is `Failed`, `uat` ran once, and the message names the URL, the commit and
  `egon resume 0001`, and not the merge gate

#### Scenario: Red with the rounds used up

- **WHEN** `limits.fix_rounds` is 1 and `uat` against the deployment of the head is red after
  fix round 1
- **THEN** no fix round starts, the FR is not blocked, and a question is open

### Requirement: No secret of uat leaves the command

In everything egon keeps of the remote `uat`'s output (the log, the comment, a brief, a
notice) every value of `uat_secrets` is replaced by `[<NAME>]`, before anything is written.
Replaced are the value as it is and its forms: URL-encoded (upper and lower case codes, also
with `+` for a blank), escaped as in a JSON string and as in HTML, as base64 and URL-safe
base64, and, for base64 inside a longer text such as a Basic auth header, the stretch of the
code that the value alone decides, for each of the three offsets it can start at. A form of
fewer than eight characters is not replaced, the value itself always. No model summarizes or
anonymizes the output.

#### Scenario: A plain value

- **WHEN** `uat` prints the value of `TEST_PASSWORD`
- **THEN** the comment and the log hold `[TEST_PASSWORD]` in its place, and the line stays
  readable around it

#### Scenario: An encoded value

- **WHEN** `uat` prints the value URL-encoded or as base64
- **THEN** the comment holds `[TEST_PASSWORD]` in its place

#### Scenario: A Basic auth header

- **WHEN** `uat` prints `Authorization: Basic <base64 of "tester:" and the value>`
- **THEN** what is kept holds no stretch of that code from which the value can be read back

#### Scenario: Nothing to replace

- **WHEN** `uat` prints none of the values
- **THEN** its output is kept unchanged

### Requirement: egon's merge waits for a green remote uat

With `remote` in `test_env`, the merge gate of an FR's pull request passes only when the remote
`uat` ran green for exactly the head commit; else it refuses and names the missing or failed
`uat` on the test system. A blocking pull request does not wait for it. The rule holds egon's
merge only: a person can always merge by hand, and the next run then goes on with what follows
a merge.

#### Scenario: The gate waits

- **WHEN** the CI's checks are green and the remote `uat` of the head commit has not run
- **THEN** `egon merge-gate` does not pass, and its reason names the `uat` on the test system

#### Scenario: A red result for the head

- **WHEN** the remote `uat` of the head commit was red
- **THEN** `egon merge-gate` does not pass, and its reason names the URL it failed against

#### Scenario: A blocking pull request does not wait

- **WHEN** a blocking pull request's checks are green in a project with `remote`
- **THEN** the gate passes without a deployment

#### Scenario: Merged by hand

- **WHEN** a person merged the pull request while the remote `uat` was red or had not run
- **THEN** the next run goes on with the check after the merge and the finish

### Requirement: doctor shows the stage and checks what it needs

With `remote`, `egon doctor` shows the environment, `limits.deploy_minutes`, the entries of
`deploy_url` and the names of `uat_secrets`. It reports every secret of `uat` that is not
stored as an error with the command that stores it, and never shows a value. Autonomous, it
checks that the agent cannot read the files of the secrets. Where egon acts as a GitHub App,
an installation whose token lacks the permission to read deployments is an error with both
steps, adding it on the app's page and accepting it on the installation, but only in a project
with `remote`; without the stage it is no error.

#### Scenario: A missing secret

- **WHEN** `uat_secrets` names a secret that is not stored
- **THEN** `egon doctor` reports an error that names it and the command that stores it

#### Scenario: A missing permission

- **WHEN** the installation token has no permission for deployments and `test_env` has `remote`
- **THEN** `egon doctor` reports an error that names the permission and both steps

#### Scenario: Without remote it is no error

- **WHEN** the installation token has no permission for deployments and `test_env` is `none`
- **THEN** `egon doctor` reports no error for the app

### Requirement: egon brings the skeleton of a deploy job

egon brings a workflow file as a skeleton, and `/egon:setup` shows it when a person chooses
`remote`; a person puts it into the project and fills in the deploy. It has one job on
`pull_request` that references the environment `test` with its URL taken from the deploy step,
a concurrency group per pull request, and `contents: read` as its only permission. Its
comments say: the token of that environment reaches the test system only, never production; a
build job without the environment and a deploy job with it is the stricter form; an
environment with a rule for branches must allow `refs/pull/*/merge`; no `deployment: false`
and no filter by paths, since every pull request of an FR must deploy; and the seed with the
accounts of `uat_secrets` is the project's. The setup says that those accounts are stored
twice, in GitHub's secrets for the deploy and with `egon secret uat` for egon.

#### Scenario: The skeleton

- **WHEN** the skeleton is read as YAML
- **THEN** it is valid, and its job has an environment with a name and a URL and a concurrency
  group, and does not turn the deployment off

### Requirement: egon resume runs a red uat again

`egon resume <id>` on an FR that is `Failed` forgets a red result of the remote `uat`, and its
output says that `uat` runs again on the test system. The next run then goes through the stage
anew for the head commit: it takes the newest deployment of the commit, checks its URL against
`deploy_url`, waits until the test system answers, runs `uat`, checks for a deployment that
came between, and writes a new comment; the earlier comment stays. The new result replaces the
earlier one: green lets the FR go on to the merge, red is a fix round as any red `uat`, counted
as one. A green result is kept by `egon resume <id>`, and the stage does not run again for it.

#### Scenario: Green the second time

- **WHEN** the FR is `Failed` after a red `uat` without a new commit, `uat` would pass now, and
  a person runs `egon resume 0001` and then `egon run`
- **THEN** `uat` runs against the URL of the head's deployment, the pull request has a second
  comment that says passed, and the FR is merged

#### Scenario: Red the second time

- **WHEN** the same, and `uat` is still red, with a fix round left
- **THEN** the pull request has a second comment that says failed, and a further fix round
  starts

#### Scenario: The newest deployment

- **WHEN** the head commit got a newer deployment at another URL inside `deploy_url` before the
  person ran `egon resume 0001`
- **THEN** the next run runs `uat` against the newer deployment's URL

#### Scenario: A URL outside deploy_url

- **WHEN** the newest deployment of the head names a URL outside `deploy_url` by the time of
  the run after `egon resume 0001`
- **THEN** `uat` does not run, and the FR is `Failed` with the message that names the URL and
  `deploy_url`

#### Scenario: What resume says

- **WHEN** `egon resume 0001` lifts `Failed` of an FR whose remote `uat` was red
- **THEN** its output says that `uat` runs again on the test system, and the run state has no
  result of the remote `uat`

#### Scenario: A green result stays

- **WHEN** an FR is `Failed` for another reason, its run state has a green result of the remote
  `uat` for the head commit, and a person runs `egon resume 0001` and then `egon run`
- **THEN** the result is still in the run state, and `uat` does not run again

### Requirement: A red uat with the fix rounds used up is a question to a person

Where `uat` on the test system is red and the FR has no fix round left, of `limits.fix_rounds`
and of those a person granted, the core asks over the channels, and the pull request stays
open. The comment with the result is written as for every red `uat`; a second comment says that
egon asks, why, and that the pull request stays open until a person answers. The question is
egon's own text: it names the URL `uat` failed against, the commit and the number of fix
rounds, and its context names the pull request, where the output's lines are. No line of
`uat`'s output and no value of `uat_secrets` goes over a channel. It offers three answers, in
this order: run `uat` again, one more fix round, block. An FR built in a person's conversation
is never asked.

#### Scenario: The question

- **WHEN** `limits.fix_rounds` is 1 and `uat` against `https://pr-1.test.example.com` is red
  after fix round 1
- **THEN** one question is asked whose text names that URL, the first seven characters of the
  head commit and one fix round, with three options, and the pull request is open

#### Scenario: Nothing of the output over a channel

- **WHEN** the red `uat` printed a line of its own and the value of `TEST_PASSWORD`
- **THEN** the question's text, context and options hold neither that line nor the value

#### Scenario: The comment

- **WHEN** the question is asked
- **THEN** the pull request has, after the comment that says failed, a comment that says that
  egon asks and that the fix rounds are used up

### Requirement: The person's answer about a red uat decides how it goes on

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

#### Scenario: Run again, green

- **WHEN** the person answers with running `uat` again, and `uat` passes now
- **THEN** `uat` ran twice against the URL of the head's deployment, the pull request has a
  second result comment that says passed, the FR is merged, and no round was granted

#### Scenario: Run again, red

- **WHEN** the person answers with running `uat` again, and `uat` is still red
- **THEN** the pull request has a second result comment that says failed, and a second question
  is asked

#### Scenario: The newest deployment

- **WHEN** the head commit got a newer deployment at another URL inside `deploy_url` before the
  person answered with running `uat` again
- **THEN** `uat` runs against the newer deployment's URL

#### Scenario: One more round beyond the limit

- **WHEN** `limits.fix_rounds` is 1, and the person answers "One more fix round"
- **THEN** fix round 2 starts, it is counted as granted, and its brief holds the end of `uat`'s
  output as a quote

#### Scenario: A hint

- **WHEN** the person replies with a sentence of their own
- **THEN** a fix round starts whose brief quotes the sentence as a hint from the person

#### Scenario: Block

- **WHEN** the person answers with block
- **THEN** the FR is blocked with stop condition 12, and the evidence names the URL and the
  commit and holds no line of `uat`'s output

#### Scenario: No answer

- **WHEN** nobody answers within `limits.answer_hours`
- **THEN** the FR is blocked with stop condition 11

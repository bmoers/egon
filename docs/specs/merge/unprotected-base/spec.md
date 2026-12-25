# Merging on a base without protection

## Purpose

Some projects cannot protect their base branch: a private repository on a GitHub plan without
branch protection. With `merge: auto-unprotected` or `merge: auto-unprotected-codeowners` in the
profile, a person lets egon merge there all the same. egon's own gate then holds what the rules
of the base would: the checks the profile names are green, and changes to the agent
configuration, to the CI and, with `auto-unprotected`, to paths with a code owner are left to a
person. Everyone can see that egon merged by its own gate alone.

Nothing at GitHub stops a push to such a base. So this capability also guards the CI: `egon
doctor` names each workflow that would hand a branch's code a token that may write the
repository, and egon does not take an FR that may change the CI. On a base that is protected
with at least one required check, both values behave as `merge: auto`, which is not described
here.

## Requirements

### Requirement: The profile names the value and the checks

`merge` takes `auto`, `manual`, `auto-unprotected` and `auto-unprotected-codeowners`; the default
is `auto`. `required_checks` is a list of check names, by default empty: no empty name, no name
twice. A check's name is the name of its check run, the CI job's, as a ruleset names it. With
`auto-unprotected` or `auto-unprotected-codeowners` the list must name at least one check; with
`auto` or `manual` it must be empty. Either violation is an error of the profile that names
`required_checks` and what to do.

#### Scenario: An unprotected value with a check

- **WHEN** the profile has `merge: auto-unprotected` and `required_checks: [ci]`
- **THEN** the profile is valid

#### Scenario: An unprotected value without a check

- **WHEN** the profile has `merge: auto-unprotected-codeowners` and no `required_checks`
- **THEN** the profile is refused with an error that names `required_checks` and says to list at
  least one check by name

#### Scenario: Checks with auto

- **WHEN** the profile has `merge: auto` and `required_checks: [ci]`
- **THEN** the profile is refused with an error that names `required_checks` and `merge: auto`,
  and says to remove the list or to set `merge: auto-unprotected`

#### Scenario: A value that is none

- **WHEN** the profile has `merge: unprotected`
- **THEN** the profile is refused, and the error lists the four values

#### Scenario: A name twice

- **WHEN** `required_checks` is `[ci, ci]`, or names a check with an empty name
- **THEN** the profile is refused with an error that names `required_checks`

### Requirement: A base counts as protected only with a required check

egon asks GitHub for the base branch and for the rules that apply to it. The base is protected
for a merge when it has rules or branch protection and at least one required check among them.
Everything else is a base without protection: no rules at all, or rules without a required
check, which every message calls "no protection with a required check". Where GitHub refuses the
question for the rules (HTTP 403) and says of the branch that it is not protected, egon takes it
as no rules: GitHub enforces nothing there. The wording of GitHub's refusal decides nothing. On a
branch GitHub calls protected, the same refusal is an error with GitHub's message.

#### Scenario: No rules

- **WHEN** GitHub answers the rules of the base with an empty list and says the branch is not
  protected
- **THEN** the base is without protection

#### Scenario: Rules without a required check

- **WHEN** the base has a rule for pull requests and no required check
- **THEN** the base is without protection, and the messages say "no protection with a required
  check"

#### Scenario: A private repository whose rules query is refused

- **WHEN** GitHub answers the rules of the base with 403 and says the branch is not protected
- **THEN** the base is without protection, and `egon doctor`, the wait for the CI and the merge
  go on as with an empty list of rules

#### Scenario: Refused on a protected branch

- **WHEN** GitHub answers the rules of the base with 403 and says the branch is protected
- **THEN** egon fails with the status and GitHub's message, and says that the rules of a
  protected base must be readable

### Requirement: The named checks are waited for on the head

The checks egon expects on a head are the base's required checks and those of `required_checks`
together. After its push of a commit whose review is clean, and again after catching up with
the base, egon waits until each of them has come and every check of the head has finished, at
most `limits.ci_minutes`. A named check that never comes is a timeout: the FR is `Failed`, the
message names the checks that gave no result, and nothing is merged. The checks of a blocking
pull request are waited for in the same way. A commit egon pushed with open findings of its
review, to ask a person about them (the capability `review/fix-rounds`), is the exception: egon
waits for none of its checks, and a check that never comes there makes nothing `Failed`.

#### Scenario: The named check is green

- **WHEN** the base has no protection, `required_checks` is `[ci]`, and the head has a green
  check `ci`
- **THEN** the wait ends green

#### Scenario: The named check never comes

- **WHEN** the base has no protection, `required_checks` is `[ci]`, and the head only ever has a
  green check `lint`
- **THEN** after `limits.ci_minutes` the FR is `Failed`, the message says that `ci` gave no
  result within `limits.ci_minutes`, and nothing is merged

#### Scenario: No check at all

- **WHEN** `required_checks` is `[ci]` and the head never gets a check
- **THEN** the head does not pass as green: the wait ends as a timeout

#### Scenario: A commit pushed with open findings

- **WHEN** the base has no protection, `required_checks` is `[ci]`, egon pushed the head with
  open findings of its review, and the head never gets a check
- **THEN** the FR is not `Failed` after `limits.ci_minutes` and nothing is merged: the question
  about the findings is open

### Requirement: The gate wants each named check green on the head

Besides what the merge gate wants of every pull request (among it: every check run and status of
the head finished and green, and the head contains the base), it wants each named check to be
among the head's checks. While one is missing, the gate does not pass; where nothing else is
still running, it names the missing checks. `egon merge-gate` judges the same.

#### Scenario: All green, the named check among them

- **WHEN** every check of the head is green and `ci` is one of them, with `required_checks: [ci]`
- **THEN** the gate passes for the checks

#### Scenario: All green, the named check not among them

- **WHEN** every check of the head is green and finished, and `ci` is not among them
- **THEN** the gate does not pass, with "required check(s) not on the head: ci"
- **AND** nothing is merged

#### Scenario: A red check that is not named

- **WHEN** `ci` is green and another check of the head is red
- **THEN** the gate does not pass and names the red check

### Requirement: Without protection egon merges by its own gate

With `auto-unprotected` or `auto-unprotected-codeowners` on a base without protection, egon
merges a pull request itself once its gate passes, as a squash bound to the checked head, unless
one of the reasons below leaves it to a person. With `merge: auto` on such a base egon does not
merge: the pull request waits for a person, with the reason that the base is not protected with
at least one required check. What makes every pull request wait holds here too: `merge: manual`,
and an FR with an owner checklist.

#### Scenario: Code only

- **WHEN** the base has no protection, the profile says `merge: auto-unprotected` and
  `required_checks: [ci]`, the pull request changes `src/a.ts` and its FR file, no CODEOWNERS
  names them, and the gate passes
- **THEN** egon merges the pull request, bound to the head it checked

#### Scenario: auto on a base without protection

- **WHEN** the base has no protection and the profile says `merge: auto`
- **THEN** the pull request waits for a person (Waiting for Approval), and the reason says that
  the base is not protected with at least one required check

#### Scenario: An owner checklist

- **WHEN** the FR has an owner checklist and the profile says `merge: auto-unprotected`
- **THEN** the pull request waits for a person, as with every other value

#### Scenario: A blocking pull request

- **WHEN** egon blocks an FR on a base without protection with `merge: auto-unprotected`, and
  the named checks are green on the blocking pull request
- **THEN** egon merges the blocking pull request itself

### Requirement: A change of the agent configuration or the CI waits for a person

On a base without protection, with both values, a pull request waits for a person (Waiting for
Approval) when one of the paths it changes is agent configuration or CI. Agent configuration is
a path with a folder `.claude`, or a file named `CLAUDE.md`, `AGENTS.md` or `.mcp.json`, in any
folder, whatever the case of the letters. CI is a path below `.github/workflows/` or
`.github/actions/` at the root of the repository. The list is fixed: no setting of the profile
changes it, and CODEOWNERS plays no part. The paths are those the head changes against the base;
a renamed file counts by its old and its new path, a deleted one by its path. The reason names
the first such path and says that a person merges.

#### Scenario: Which paths count

- **WHEN** the paths `.claude/settings.json`, `pkg/.claude/x.md`, `CLAUDE.md`, `docs/AGENTS.md`,
  `.mcp.json`, `.github/workflows/ci.yml`, `.github/actions/test/action.yml`,
  `.github/CODEOWNERS`, `src/claude.ts` and `my.claude/x` are judged
- **THEN** the first seven wait for a person, and the last three do not

#### Scenario: With auto-unprotected-codeowners and no CODEOWNERS

- **WHEN** the base has no protection and no CODEOWNERS, the profile says
  `merge: auto-unprotected-codeowners`, and the pull request changes `.claude/settings.json`
- **THEN** the pull request waits, and the reason says that `.claude/settings.json` is agent
  configuration, that the base has no protection, and that a person merges

#### Scenario: A rename out of it

- **WHEN** the pull request renames `CLAUDE.md` to `docs/notes.md`
- **THEN** the pull request waits for a person

#### Scenario: A workflow in a folder below

- **WHEN** the pull request changes `pkg/.github/workflows/ci.yml` and nothing else that counts
- **THEN** it does not wait for this reason: GitHub runs workflows from the root alone

### Requirement: With auto-unprotected a path with a code owner waits for a person

On a base without protection, with `merge: auto-unprotected`, a pull request waits for a person
when one of its paths has an owner in CODEOWNERS. The reason names the first such path and the
CODEOWNERS file. With `auto-unprotected-codeowners` egon merges such a pull request. egon counts
no approvals there: the pull request waits for a person's merge, not for a code owner's review.

#### Scenario: A path of CODEOWNERS with auto-unprotected

- **WHEN** the base has no protection, the profile says `merge: auto-unprotected`,
  `.github/CODEOWNERS` on the base has `/contracts/ @owner`, and the pull request changes
  `contracts/api.ts`
- **THEN** the pull request waits (Waiting for Approval), and the reason says that
  `contracts/api.ts` has a code owner in `.github/CODEOWNERS` and that with
  `merge: auto-unprotected` a person merges

#### Scenario: The same with auto-unprotected-codeowners

- **WHEN** the same with `merge: auto-unprotected-codeowners`
- **THEN** egon merges the pull request

#### Scenario: After the person's merge

- **WHEN** a person merged the waiting pull request and the run looks again
- **THEN** the run goes on with what follows a merge, and finishes the FR

### Requirement: CODEOWNERS is read from the base as GitHub reads it

egon reads CODEOWNERS as it is on the base on origin, never from the pull request's branch:
`.github/CODEOWNERS`, else `CODEOWNERS` at the root, else `docs/CODEOWNERS`; the first found
counts, and without a file no path has an owner. Each line is a pattern and its owners. Empty
lines and comments (`#` at the start of a line or after whitespace) are skipped, and so are the
lines GitHub skips: a pattern with `!` or `[`, and a line that starts with `\#`. A space escaped
with `\` belongs to the pattern. Matching is case sensitive, and the last matching line decides;
a line without owners leaves its paths without an owner.

| The pattern                                         | It matches                                             |
| --------------------------------------------------- | ------------------------------------------------------ |
| starts with `/`, or has a `/` inside                | from the root of the repository only                   |
| has no `/` but at its end                           | at any depth                                           |
| ends with `/`                                       | a folder of that name and everything below it          |
| `*`, `?`                                            | within one path segment; they do not cross `/`         |
| `**`                                                | across folders, none included                          |
| its last part has no wildcard (`/apps/github`)      | that file, or that folder and everything below it      |
| its last part has a wildcard (`docs/*`)             | only what it names, nothing in folders below           |

#### Scenario: GitHub's examples

- **WHEN** CODEOWNERS is the example file of GitHub's page "About code owners"
- **THEN** `docs/getting-started.md` matches `docs/*` and `docs/build-app/troubleshooting.md`
  does not, `apps/` matches an `apps` folder at any depth, `/docs/` only the one at the root,
  `**/logs` a `logs` folder at any depth with what lies below it, and `/apps/github` the folder
  and what lies below it

#### Scenario: The last line wins

- **WHEN** CODEOWNERS has `* @a` and then `/docs/` without owners
- **THEN** `src/x` has an owner and `docs/x` has none

#### Scenario: The order of the places

- **WHEN** the base has `.github/CODEOWNERS` with `/a/ @x` and `CODEOWNERS` with `/b/ @y`
- **THEN** `a/f` has an owner and `b/f` has none

#### Scenario: From the base, not the head

- **WHEN** the FR's branch adds `* @x` to CODEOWNERS and the base has no CODEOWNERS
- **THEN** no path has an owner

#### Scenario: A folder with a line break in its name

- **WHEN** CODEOWNERS has `**/logs @x` and a path's folder name holds a line terminator
- **THEN** a `logs` folder below it still has the owner

### Requirement: A path with a control character is refused by the gate

The gate refuses every pull request, whatever the value of `merge` and the protection of the
base, that changes a path with a control character or a line separator (U+0000 to U+001F,
U+007F, U+0085, U+2028, U+2029): such a path can hide a file from a pattern, and a person does
not see it as it is. The reason shows the path with each such character written out as
`\uXXXX`, and says that a person needs to look at it.

#### Scenario: A line separator in a folder's name

- **WHEN** a pull request adds a file below a folder whose name holds U+2028
- **THEN** the gate refuses, and the reason shows the path with `\u2028`

### Requirement: The values never weaken rules that are there

On a base that is protected with at least one required check, both values decide as
`merge: auto` does: GitHub's rules and its code owner review apply, CODEOWNERS and the list of
the agent configuration are not egon's to judge there, and the checks of `required_checks` are
wanted in addition to the base's. On a base with rules but no required check, a rule that asks
for a code owner's review and keeps approvals after a push makes the pull request wait for a
person with both values, as it does with `auto`.

#### Scenario: A protected base

- **WHEN** the base is protected with the required check `ci` and a code owner review that
  dismisses approvals on a push, and the profile says `merge: auto-unprotected`
- **THEN** the decision is the same as with `merge: auto` for the same base and pull request

#### Scenario: Rules that keep approvals, no required check

- **WHEN** the base has a rule that requires a code owner's review and keeps approvals after a
  push, no required check, and the profile says `merge: auto-unprotected-codeowners`
- **THEN** the pull request waits for a person, and the reason says that egon's own pushes would
  slip changes past an approval

### Requirement: It is visible that egon merges by its own gate alone

With an unprotected value on a base without protection:

- `egon doctor` has a warning, never an error, in the area `base protection`: "<base> has no
  protection; egon merges by its own gate alone, with the checks <list> (merge: <value>)", with
  the advice to protect the base if the plan allows it. It comes with every run of doctor.
- The description of an FR's pull request has a section "Merge" that says that the base has no
  protection, that egon's own gate alone decides the merge, and with which checks.
- The notice of a merge egon made says that the FR is merged by egon's own gate alone, since the
  base has no protection. It exists in English and in German.

Where the base has rules but no required check, all three say "no protection with a required
check". With `merge: auto` on such a base, doctor's warning says instead that the base is not
protected with a required check and that a person merges; with `merge: manual` doctor does not
look at the protection.

#### Scenario: doctor

- **WHEN** `egon doctor` runs with `merge: auto-unprotected` and `required_checks: [ci]` on a
  base without protection
- **THEN** `base protection` is a warning that names `ci` and the value, and doctor has no error
  for it

#### Scenario: The pull request

- **WHEN** egon opens an FR's pull request with `merge: auto-unprotected` on a base without
  protection
- **THEN** its description has the section "Merge" with the base and the checks

#### Scenario: The notice

- **WHEN** egon merges that pull request
- **THEN** the notice of the merge says "by egon's own gate alone" and that the base has no
  protection

#### Scenario: A protected base

- **WHEN** the same profile meets a base protected with a required check
- **THEN** doctor says that the base is protected and names the required checks, the pull
  request has no section "Merge", and the notice is the ordinary one

### Requirement: After the merge the named checks are waited for on the merge commit

After a merge, by egon or by a person, egon waits for the checks of the merge commit on the base
before it runs `post_merge`: the base's required checks and those of `required_checks`, at most
`limits.post_merge_minutes`. So on a base without protection, where a push between gate and
merge is not held off, a red base is found afterwards. A red check halts the queue (stop
condition 9) with the check named. A named check that does not come in time, or a check without
a result, makes the FR `Failed` with the message that the checks of the merge commit ended
without a result and a person needs to restart them.

#### Scenario: Green on the base

- **WHEN** egon merged with `required_checks: [ci]` and `ci` turns green on the merge commit
- **THEN** `post_merge` runs after it, and the FR is finished

#### Scenario: The check has not started yet

- **WHEN** the merge commit has no check yet a moment after the merge
- **THEN** egon waits for `ci` and does not take the commit as checked

#### Scenario: Red on the base

- **WHEN** `ci` is red on the merge commit
- **THEN** the queue halts with stop condition 9, and the message names `ci`

#### Scenario: The named check never runs on the base

- **WHEN** `ci` does not come on the merge commit within `limits.post_merge_minutes`
- **THEN** the FR is `Failed`, and the message says that the checks of the merge commit ended
  without a result

### Requirement: doctor finds the workflows that run a branch's code

With an unprotected value on a base without protection, `egon doctor` reads the workflows as they
are on the base on origin: the `.yml` and `.yaml` files directly in `.github/workflows/`. A
workflow runs a branch's code when its `on` names `pull_request`, `pull_request_review`,
`pull_request_review_comment` or `create`, or names `push`, unless that push is limited to the
base (`branches` names the base and nothing else) or to tags (`tags` or `tags-ignore` without
`branches` or `branches-ignore`). `on` may be a string, a list or a map, and a filter a string
or a list. `pull_request_target` and `workflow_run` do not count: they run the base's workflow.

#### Scenario: A pull request

- **WHEN** a workflow has `on: pull_request`
- **THEN** it runs a branch's code

#### Scenario: Any push

- **WHEN** a workflow has `on: [push]`
- **THEN** it runs a branch's code

#### Scenario: A push to the base

- **WHEN** a workflow has `on: { push: { branches: [main] } }` and the base is `main`
- **THEN** it does not run a branch's code

#### Scenario: Tags only

- **WHEN** a workflow has `on: { push: { tags: ['v*'] } }`
- **THEN** it does not run a branch's code

### Requirement: doctor judges each job's token

For a workflow that runs a branch's code, each job's permission for the repository's contents
comes from the job's own `permissions` when it has the key, else from the workflow's, else from
the repository's default. `write-all`, or a map with `contents: write`, may write; `read-all`,
an empty map, or a map without `contents: write` may not. A condition on a job changes nothing.
egon asks GitHub for the repository's default only when a job relies on it.

#### Scenario: Read at the top

- **WHEN** a workflow has `permissions: { contents: read }` and its job has none
- **THEN** the job may not write

#### Scenario: Write in the job

- **WHEN** a job has `permissions: write-all` and the workflow `permissions: { contents: read }`
- **THEN** the job may write

#### Scenario: Nowhere

- **WHEN** neither the workflow nor the job has `permissions`
- **THEN** the job runs with the repository's default, and egon asks GitHub for it

#### Scenario: No job relies on the default

- **WHEN** every workflow that runs a branch's code declares `permissions`
- **THEN** GitHub is not asked for the repository's default

### Requirement: doctor's check ci token names each workflow at risk

In the area `ci token`, `egon doctor` has one warning for each workflow that runs a branch's
code and has a job that may write the contents, or a job that takes the repository's default
while that default is `write` or cannot be read. The warning names the file and the jobs, says
that with no protection on the base such code could push to it past egon's gate, and gives the
fix: `permissions: contents: read` at the top of the file, and a job that must write in a
workflow of its own that runs only on a push to the base. A default egon's identity may not read
(HTTP 403) is named as that; another failure is named with its status. A workflow that cannot be
read as YAML, a YAML anchor included, is a warning that names it; so is a base that is not in
the checkout. Without any of these there is one `ok`. The check is never an error, also where it
could not run. It does not exist with `merge: auto` or `manual`, or on a base protected with a
required check.

#### Scenario: Every job reads

- **WHEN** the only workflow has `on: pull_request` and `permissions: { contents: read }`
- **THEN** `ci token` is one `ok` that names the workflow

#### Scenario: No workflow runs a branch's code

- **WHEN** the base has no workflow, or only ones that run on a push to the base
- **THEN** `ci token` is one `ok` that says so

#### Scenario: A job that writes

- **WHEN** `ci.yml` has `on: pull_request` and its job `test` has
  `permissions: { contents: write }`
- **THEN** `ci token` is a warning that names `.github/workflows/ci.yml` and `test`

#### Scenario: The default, unreadable

- **WHEN** `ci.yml` has `on: pull_request` without `permissions`, and GitHub answers the
  question for the default with 403
- **THEN** `ci token` is a warning that says the job takes the repository's default, which
  egon's identity cannot read

#### Scenario: The default, read

- **WHEN** the same, and the default is `read`
- **THEN** `ci token` is one `ok`

#### Scenario: The default, write

- **WHEN** the same, and the default is `write`
- **THEN** `ci token` is a warning that says the default is write

#### Scenario: Not valid YAML

- **WHEN** a workflow on the base cannot be read as YAML
- **THEN** `ci token` has a warning that names the file and says that egon cannot tell what its
  jobs may write

#### Scenario: Protected, or auto

- **WHEN** the base is protected with a required check, or the profile says `merge: auto`
- **THEN** doctor has no check `ci token`

### Requirement: An FR that may change the CI is not taken

GitHub runs a branch's own workflow files, so the workflows on the base do not bound an FR that
may change them. With `merge: auto-unprotected` or `auto-unprotected-codeowners`, an FR in
`draft/` or `ready/` whose `touches` has an entry in `.github/workflows/` or `.github/actions/`,
or a folder above one of them, has a problem: `egon run` does not take it and names it with the
reason, and `egon validate` and `egon next` name it. The reason names the entries and the value
of `merge`, and says that a person builds this FR. The profile decides, not the protection of
the base at that moment. With `auto` and `manual` such an FR is taken as any other.

#### Scenario: CI in touches

- **WHEN** the profile says `merge: auto-unprotected` and an FR in `ready/` has
  `touches: [src/, .github/workflows/ci.yml]`
- **THEN** the run does not take it, and the reason names `.github/workflows/ci.yml` and the CI

#### Scenario: A folder above the CI

- **WHEN** the profile says `merge: auto-unprotected-codeowners` and an FR has
  `touches: [.github/]`
- **THEN** it is not taken, and the reason names `.github/`

#### Scenario: While the FR is written

- **WHEN** a draft with `touches: [.github/actions/test/]` is checked with `egon validate`
- **THEN** `egon validate` names the problem

#### Scenario: auto

- **WHEN** the profile says `merge: auto` and an FR has `touches: [.github/]`
- **THEN** it is taken as before

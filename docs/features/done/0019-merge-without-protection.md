---
id: "0019"
title: egon merges on a base without protection when the profile says auto-unprotected
origin: owner
depends_on: []
touches:
  - core/
  - templates/egon.md
  - skills/setup/SKILL.md
  - test/
  - README.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A project whose base cannot be protected (a private repository on GitHub Free) can let egon
merge by itself, with `merge: auto-unprotected` or `merge: auto-unprotected-codeowners`. The
core then enforces itself what the rules of the base would: the named checks green, the agent
configuration and, with `auto-unprotected`, the paths of CODEOWNERS left to a person. Everyone
can see that egon merged by its own gate alone.

## Context

ADR-006 §2.1 (changed 2026-12-11) is the measure: the two values, `required_checks`, strict
through the gate, CODEOWNERS read by the core, the agent configuration always waiting, a
protected base behaving like `auto`, the warning of `doctor`. ADR-005 §2.3 has the status,
ADR-003 the profile.

Today `core/profile.ts` takes `merge: auto | manual` and refuses unknown keys.
`selfMergeRefusal` in `core/steps/merge.ts` refuses the core's own merge when
`baseProtection` (`core/github/ci.ts`) finds the base unprotected or without a required check.
`run` waits for the head's checks with `waitForChecks` and the required checks of the
protection as `expected` (`core/run.ts`, the CI step and catching up); without protection that
list is empty and `expectChecks` false, so a head without any check passes as green. The gate
(`core/steps/gate.ts`) wants every check run and status of the head completed and green, and
the head to contain `origin/<base>`. `doctor` reports `base protection` in `core/doctor.ts`.

GitHub's CODEOWNERS (docs.github.com, "About code owners", read 2026-12-11): the file is
`CODEOWNERS` in `.github/`, the root or `docs/`, searched in that order, the first found counts;
it must be on the base branch. Patterns follow most gitignore rules, but `!`, `[ ]` and an
escaped `\#` do not work; a line with invalid syntax is skipped. Paths are case sensitive. The
last matching pattern takes precedence, and a pattern without owners leaves its paths without
an owner. Examples there: `docs/*` matches `docs/getting-started.md`, not
`docs/build-app/troubleshooting.md`; `apps/` matches an `apps` folder anywhere; `/docs/` only
at the root; `**/logs` a `logs` folder anywhere.

egon keeps no specs of itself (no `docs/specs`): the requirements carry no `Spec:` line
(ADR-011 §2.2).

## Scope

- The profile: the values `auto-unprotected` and `auto-unprotected-codeowners` for `merge`, the
  key `required_checks`.
- The core's merge decision for both values, protected base or not.
- The named checks in the CI wait of `run` and in the gate.
- A reader of CODEOWNERS with GitHub's places and pattern rules.
- The fixed list of the agent configuration.
- `doctor`, the PR description, the merge notice (`en` and `de`), `/egon:setup`, the template
  of the profile, the README and What's next.

## Out of scope

- Any change to `merge: auto` and `merge: manual`.
- Code owners' approvals: without protection the core does not count them; a matching PR waits
  for a person's merge, not for an approval.
- Closing the window between gate and merge for pushes to the base: ADR-006 §2.1 accepts it.
- Setting up protection or a paid plan for a project.

## Requirements

### R1: The profile takes both values and required_checks

`merge` takes `auto`, `manual`, `auto-unprotected` and `auto-unprotected-codeowners`.
`required_checks` is a list of check names (strings, not empty, no duplicates), default `[]`.
With `auto-unprotected` or `auto-unprotected-codeowners`, `required_checks` must name at least
one check; with `auto` or `manual` it must be empty. Either violation is an error of the
profile that names the key and what to do, so `doctor` reports it and `run` refuses.

#### R1.1: auto-unprotected with a check

- **WHEN** the profile has `merge: auto-unprotected` and `required_checks: [ci]`
- **THEN** the profile parses, `merge` is `auto-unprotected` and `requiredChecks` is `['ci']`

#### R1.2: auto-unprotected without a check

- **WHEN** the profile has `merge: auto-unprotected-codeowners` and no `required_checks`
- **THEN** parsing fails with an error that names `required_checks` and says to list at least
  one check

#### R1.3: required_checks with auto

- **WHEN** the profile has `merge: auto` and `required_checks: [ci]`
- **THEN** parsing fails with an error that names `required_checks` and `merge`

#### R1.4: A wrong value

- **WHEN** the profile has `merge: unprotected`
- **THEN** parsing fails and the error lists the four values

### R2: The named checks are waited for and wanted green

With either value, `run` waits for the head's checks with the union of the protection's required
checks and `required_checks` as the expected checks, in the CI step and after catching up. A
named check that does not appear on the head within `limits.ci_minutes` is a timeout as
today (Failed, no merge). The gate wants each named check on the head, completed and green,
besides every check green.

#### R2.1: The named check is green

- **WHEN** the base has no protection, `required_checks: [ci]`, and the head has a green check
  `ci`
- **THEN** the CI step is green and the gate passes for the checks

#### R2.2: The named check never comes

- **WHEN** the base has no protection, `required_checks: [ci]`, and the head has only a green
  check `lint`
- **THEN** the CI wait ends with a timeout after `limits.ci_minutes`, the FR is Failed with the
  notice that `ci` gave no result, and nothing is merged

#### R2.3: The gate without the named check

- **WHEN** the gate runs on a head whose checks are all green but `ci` is not among them, with
  `required_checks: [ci]`
- **THEN** the gate refuses and names `ci`

### R3: The merge decision without protection

`selfMergeRefusal` decides, after `manual` and the owner checklist as today:

- `auto`: unchanged.
- Either value on a base protected with at least one required check: as `auto`, the refusal for
  a code owner review that keeps approvals included.
- Either value on a base without protection (or without a required check): no refusal, unless
  a path of the PR's diff is agent configuration (R4), or, with `auto-unprotected`, has an owner
  in CODEOWNERS (R5). Then the PR waits (Waiting for Approval) with a reason that names the
  first such path and says a person merges.

#### R3.1: Unprotected, nothing special

- **WHEN** the base has no protection, `merge: auto-unprotected`, and the PR changes `src/a.ts`
  and the FR file, and CODEOWNERS has no owner for them
- **THEN** there is no refusal and the core merges with `--match-head-commit`

#### R3.2: A path of CODEOWNERS with auto-unprotected

- **WHEN** the base has no protection, `merge: auto-unprotected`, CODEOWNERS has
  `/contracts/ @owner`, and the PR changes `contracts/api.ts`
- **THEN** the PR waits (Waiting for Approval) and the reason names `contracts/api.ts`

#### R3.3: The same with auto-unprotected-codeowners

- **WHEN** the same with `merge: auto-unprotected-codeowners`
- **THEN** there is no refusal and the core merges

#### R3.4: Agent configuration with auto-unprotected-codeowners

- **WHEN** the base has no protection, `merge: auto-unprotected-codeowners`, no CODEOWNERS
  file, and the PR changes `.claude/settings.json`
- **THEN** the PR waits and the reason names `.claude/settings.json`

#### R3.5: A protected base

- **WHEN** the base is protected with the required check `ci`, a code owner review and
  `dismiss_stale_reviews_on_push: true`, and `merge: auto-unprotected`
- **THEN** the decision is the same as with `merge: auto` for the same base and PR

#### R3.6: auto stays

- **WHEN** the base has no protection and `merge: auto`
- **THEN** the refusal is today's, word for word

### R4: The agent configuration

A path is agent configuration when one of its folders is `.claude`, its file name is
`CLAUDE.md`, `AGENTS.md` or `.mcp.json`, in any folder, or it starts with `.github/workflows/`
or `.github/actions/` (added on 2026-12-12, Boris).
The list is in the code, not in the profile. A renamed or deleted file counts by its old and its
new path.

#### R4.1: The paths

- **WHEN** the paths `.claude/settings.json`, `pkg/.claude/x.md`, `CLAUDE.md`, `docs/AGENTS.md`,
  `.mcp.json`, `.github/workflows/ci.yml`, `.github/actions/test/action.yml`,
  `.github/CODEOWNERS`, `src/claude.ts` and `my.claude/x` are checked
- **THEN** the first seven are agent configuration and the last three are not

#### R4.2: A rename out of it

- **WHEN** the PR renames `CLAUDE.md` to `docs/notes.md`
- **THEN** the PR has agent configuration

### R5: CODEOWNERS

The core reads CODEOWNERS from `origin/<base>`: `.github/CODEOWNERS`, else `CODEOWNERS`, else
`docs/CODEOWNERS`. No file means no path has an owner. Each line is a pattern and owners;
comments (`#` at the start or after whitespace) and empty lines are skipped, and so are lines
GitHub skips (a pattern with `!` or `[`, or starting with `\#`). Patterns match as GitHub
documents: a leading `/` anchors at the root; a pattern without a slash other than at its end
matches at any depth; a trailing `/` matches a folder and everything below it; `*` does not
cross `/`, `**` does; matching is case sensitive. The last matching line decides; a line without
owners leaves the path without an owner.

#### R5.1: GitHub's examples

- **WHEN** CODEOWNERS is GitHub's example file of "About code owners" and the paths `a.js`,
  `x/y.js`, `build/logs/z`, `docs/getting-started.md`, `docs/build-app/troubleshooting.md`,
  `p/apps/q`, `deeply/nested/logs/f`, `apps/github/f` and `apps/other/f` are checked
- **THEN** the owners match what that page says for each

#### R5.2: The last line wins

- **WHEN** CODEOWNERS has `* @a` and then `/docs/` without owners
- **THEN** `src/x` has an owner and `docs/x` has none

#### R5.3: The order of the places

- **WHEN** `origin/<base>` has `.github/CODEOWNERS` with `/a/ @x` and `CODEOWNERS` with
  `/b/ @y`
- **THEN** `a/f` has an owner and `b/f` has none

#### R5.4: From the base, not the head

- **WHEN** the FR's branch adds `* @x` to CODEOWNERS and the base has no CODEOWNERS
- **THEN** no path has an owner: the head's CODEOWNERS counts for nothing

### R6: It is visible

With either value on a base without protection: `doctor` warns under `base protection`
("<base> has no protection; egon merges by its own gate alone, with the checks <list>"), not an
error. The PR description has a line that the base has no protection and the gate alone
decides. The notice of a merge says egon merged without protection. Both in `en` and `de`.

#### R6.1: doctor

- **WHEN** `doctor` runs with `merge: auto-unprotected`, `required_checks: [ci]`, on a base
  without protection
- **THEN** `base protection` is a warning that names `ci`, and `doctor` reports no error for it

#### R6.2: The notice

- **WHEN** the core merges a PR with `merge: auto-unprotected` on a base without protection
- **THEN** the PR description and the notice of the merge say that it merged without
  protection on the base

### R7: setup, template and documentation

`templates/egon.md` lists the four values and `required_checks: []` with a comment, and still
parses. `/egon:setup` offers `auto-unprotected` or `auto-unprotected-codeowners` only when
`doctor` reports the base unprotected, says what they cost (the gate alone), asks the person,
and asks for the checks' names; it never picks one itself. The README and What's next describe
the values; the line "decided, not built" goes.

#### R7.1: The template

- **WHEN** `templates/egon.md` is parsed
- **THEN** it parses, `merge` is `auto` and `requiredChecks` is empty

### R8: Checks

`npm test`, the type check in `dev/` and `claude plugin validate .` are green, and the PR
description maps every requirement to its evidence.

## Stop conditions

- A requirement here contradicts ADR-006 §2.1: stop and name it; the ADR is changed first.
- GitHub's CODEOWNERS behaves other than R5 says in a case the build meets: stop and name it.

## Owner checklist

- Before the merge: in a private test repository without a ruleset or branch protection, with
  the app installed, `merge: auto-unprotected` and `required_checks` naming its CI job: one FR
  that changes only code is merged by the app, and one that changes a path under CODEOWNERS
  waits for a person.

## Review record

- Decided with Boris on 2026-12-11: the names `auto-unprotected` and
  `auto-unprotected-codeowners`, the key `required_checks`, the agent configuration and
  `.github/workflows/` waiting with both values.
- Chosen in writing, for Boris to confirm: `required_checks` with `auto` or `manual` is an error
  (a list that does nothing would read as a gate); the agent configuration counts in any folder
  (Claude Code reads nested `CLAUDE.md` and `.claude/`), `.github/workflows/` only at the root.
- Confirmed by Boris on 2026-12-12, with the existing `isAgentConfig` (any folder, case
  insensitive) and `.github/workflows/` added for the merge only; the test repository is public
  (no ruleset either way, so no difference for the mechanism).
- Added by Boris on 2026-12-12, after the code review: `.github/actions/` waits as
  `.github/workflows/` does (ADR-006 §2.1 changed first).

## Implementation notes

- **The profile** (R1, `core/profile.ts`): `MERGE_MODES` with the four values,
  `required_checks` as a list of names without empty or repeated ones; at least one with the
  unprotected values, none with `auto` and `manual`, each as an error that names the key.
- **The checks** (R2): `requiredChecksOf` (`core/github/ci.ts`) joins the protection's required
  checks and the profile's; the CI step, catching up, the gate, `egon merge-gate` and, after the
  code review, `post_merge` wait for them. The gate names a required check the head lacks; a CI
  wait that ends with a timeout names the checks that never came.
- **The merge decision** (R3, `core/steps/merge.ts`): `selfMergeRefusal` runs after the gate,
  which makes sure the head is there. Without protection with a required check, and with an
  unprotected value: the refusal of ADR-006 §2.2 still holds when rules keep approvals after a
  push; then the PR's paths (`git diff --name-only --no-renames origin/<base>...<head>`, so a
  rename counts by both paths) wait when one is agent configuration or CI, and with
  `auto-unprotected` when one has an owner in CODEOWNERS on the base. A base with rules but no
  required check is "no protection with a required check" in every message.
- **The agent configuration** (R4, `core/codeowners.ts`): `waitsForPerson` is `isAgentConfig`
  (what stops a session) and `.github/workflows/` and `.github/actions/` at the root, not part of
  `isAgentConfig`: an FR may change the CI, a person merges it.
- **CODEOWNERS** (R5, `core/codeowners.ts`): GitHub's places and order, the lines GitHub skips,
  comments, case sensitive, the last matching line, a line without owners. Beyond R5's text, as
  GitHub's examples show: a pattern whose last part has no wildcard also matches everything below
  the folder it names (`/apps/github`, `logs` after `**`), one that ends in a wildcard only what
  it names (`docs/*` not `docs/build-app/troubleshooting.md`); a space escaped as in gitignore
  belongs to the pattern. In GitHub's example file, `build/logs/z` belongs to `@octocat` (the
  later `**/logs`), `docs/getting-started.md` to `@doctocat` (the later `/docs/`): the comments
  there describe each line alone.
- **Visible** (R6): doctor's warning, the PR description's section "Merge", the notice
  `mergedUnprotected` in `en` and `de`.
- **setup, template, documentation** (R7): `templates/egon.md`, `/egon:setup` (offers the values
  only when the base cannot be protected, asks, and asks for the job names), the README, What's
  next.
- **`/code-review` (high)** found seven points; taken: `post_merge` waited for no check on an
  unprotected base (a red `main` went unseen); the refusal ran before the gate, so a head that
  is not there gave a raw git error; escaped spaces in CODEOWNERS; "no protection" was wrong for
  rules without a required check; "as it shows on the PR" was not the check's name; a duplicate
  doc comment. Decided by Boris: `.github/actions/`.
- **`/security-review`** reported nothing at confidence 8 or above. Fixed all the same: a pattern
  compiled without the dotAll flag stopped at a folder whose name has a line terminator, so a
  file below it lost its owner (GitHub's matching does not); since then `s`, and the gate refuses
  a path with a control character or a line separator for every PR. And the refusal of §2.2
  (rules that keep approvals after a push) ran only on a protected base; the unprotected values
  skipped it, against "never weaken a protection that is there"; now both hold it, and doctor
  says so. Outside this FR: a CI token with write access lets test code push to `main` on an
  unprotected base, with `merge: manual` too.
- **The owner checklist** (2026-12-12, `bmoers/egon-sandbox-open`, public; CLAUDE.md): FR 0001
  merged by the app (#1), FR 0002 waited for a person (#2, `contracts/api.md`), doctor warned.
  After the reviews, a second run finished FR 0002 once the owner had merged it and merged FR
  0003 by the app (#3); `post_merge` waited for `ci` on `main`.

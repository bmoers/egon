---
id: "0010"
title: The setup asks for the project's profile, setting by setting
origin: owner
depends_on: []
touches:
  - skills/setup/SKILL.md
  - core/profile.ts
  - templates/egon.md
  - test/templates.test.ts
new_dependencies: []
---

## Goal

A person who runs `/egon:setup` decides every setting of `.claude/egon.md` for their project,
with a short explanation and a proposal for each, instead of getting the template's defaults
without being asked. A project that has a profile already sees its values and the settings it
does not set yet, and can change them in the same way.

## Context

Today the step **Profile** in `skills/setup/SKILL.md` creates `.claude/egon.md` from
`templates/egon.md` only when it is missing, and asks for four values: base branch,
`paths.features`, `verify` and language (plus `areas` in a monorepo). Everything else stays on the
template's default without the person seeing it: `merge`, `identity`, `commands.setup`, `pr`,
`post_merge`, `report`, `lockfiles`, `weakening_patterns`, `env_pass`, `permission_mode`,
`sessions`, `review`, `limits`, `test_env`, `paths.builds`, `paths.reviews`. When the profile
exists, setup does not look at it at all, so settings that a newer egon version added are never
offered. `templates/egon.md` names every key with a one-line comment and its default; the parser
in `core/profile.ts` refuses unknown keys. Boris asked for this on 2026-12-03.

## Scope

- `skills/setup/SKILL.md`, step **Profile**, in two cases:
  - **No profile:** go through the settings of `templates/egon.md` in groups (the base and
    paths; the commands; merge and identity; the sessions and the review; the limits). For each
    setting say in one sentence what it does, name its default and a proposal, and ask. A
    proposal comes from the repository where it can: the default branch for `base`, the
    project's scripts (for example `package.json`, a `Makefile`) for `verify` and `setup`, the
    lockfiles that exist for `lockfiles`, the result of `egon doctor` for `merge` (`auto` only
    when doctor reports no problem with `base protection`, else `manual`). The person may accept
    a whole group's defaults at once. Write the profile from the template with the chosen
    values, its comments kept.
  - **A profile exists:** show its values group by group, and name every setting of the
    template the profile does not set (the default applies), apart from the rest. Ask what the
    person wants to change; change only those lines, keep everything else as it is.
  - In both cases: check with `egon validate .claude/egon.md`, leave the file in the working
    tree and tell the person to commit it through a pull request, as today.
- `core/profile.ts` exports the list of every key the parser accepts, as dotted paths
  (`commands.verify`, `sessions.build.model`, …), from the same source the parser checks
  against.
- `templates/egon.md` names every key of that list.
- A test in `test/templates.test.ts` that fails when the parser accepts a key the template
  does not name.

## Out of scope

- The local settings `.claude/egon.local.md`; setup asks for them as today.
- A command `egon setup` in the core: asking a person is the skill's work.
- Changing a default value.

## Acceptance requirements

1. Without a profile, `skills/setup/SKILL.md` has the session ask for every setting of
   `templates/egon.md`, grouped, each with a one-sentence explanation, its default and a
   proposal, and allows accepting a group's defaults at once.
2. The skill names where each proposal comes from: the default branch, the project's scripts,
   the lockfiles present, `egon doctor` for `merge`.
3. With a profile, the skill has the session show its values and, apart from them, every
   setting the profile does not set, and change only the lines the person names.
4. In both cases the skill has the session validate the file with `egon validate` and never
   commit or push it.
5. `core/profile.ts` exports the list of accepted keys, and the parser checks unknown keys
   against that same list.
6. Every key of that list appears in `templates/egon.md`; a test proves it and fails for a key
   that is missing.
7. `npm test`, `npm run typecheck` and `claude plugin validate .` are green.
8. The PR description maps every requirement to its evidence.

## Test requirements

- T1: The exported key list contains at least `base`, `paths.features`, `commands.verify`,
  `merge`, `review.code_review`, `limits.fix_rounds` and `sessions.build.model`.
- T2: Every key of the list appears in `templates/egon.md` (as `key:` at its place in the YAML
  tree, not merely as a word in a comment).
- T3: A profile with a key outside the list is refused by `parseProfile` with "is not a known
  key", as today.

## Stop conditions

- Ask before changing how `parseProfile` reports problems or which keys it accepts: this FR
  only exposes the list.

## Owner checklist

None.

## Review record

- Asked for by Boris on 2026-12-03, from the first real project: setup left most settings on
  defaults nobody had seen.
- The key list in the core instead of a list in the skill: a list in the prompt would drift
  from the parser; the test keeps the template, which the skill walks through, complete.
- The skill writes the whole template with the chosen values, comments included, so the file
  explains itself later.

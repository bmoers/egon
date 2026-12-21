---
base: main
paths:
  features: docs/features
  specs: docs/specs
  design: off
  builds: off
  reviews: off
test_env: none
commands:
  setup: npm ci --prefix dev
  verify: node --test 'test/*.test.ts' && dev/node_modules/.bin/tsc -p . --noEmit && claude plugin validate .
lockfiles: [dev/package-lock.json]
weakening_patterns: ["@ts-expect-error", "@ts-ignore", "test.skip", "test.only", "{ skip:", "{ only:", "{ todo:"]
merge: auto-unprotected
required_checks: ["check (node 22.18.0)", "check (node 24)", "commit headers"]
identity: user
language: en
permission_mode: auto
sessions:
  pick: { model: sonnet, effort: medium }
  build: { model: opus, effort: high }
  review: { model: opus, effort: high }
limits:
  fix_rounds: 2
  session_minutes: 120
  command_minutes: 30
---

egon builds egon: a released egon, pinned in `.claude/settings.json`, builds the next one in
this repository. The code it runs is the pinned release's; the code it changes is this
checkout's.

- `docs/architecture/` holds the ADRs, which are the spec. Keep to them; a change to a decision
  is an FR that names the ADR in `touches`, never a change in the code alone.
- `CLAUDE.md` is a person's: facts checked live that belong there go into the summary of the
  session's status, which the pull request's description carries, and a person moves them.
- Every bug fixed in the core gets a test. `node --test` stubs `git`'s remote, `gh` and
  `claude`; no test reaches GitHub, a model or sudo.
- Nothing project-specific and no names of other projects or people: the repository is public.

---
# The profile of egon for this repository (ADR-003). The core reads it from
# origin/<base>, never from a branch; change it through a pull request, like CLAUDE.md.
# Every key is optional; the values below are the defaults unless the comment says otherwise.
base: main
paths:
  features: docs/features      # FRs in <features>/<status>/NNNN-title.md
  specs: docs/specs            # what the system does today, <specs>/<capability>/spec.md; or off
  design: docs/design          # the design system and an FR's screens (ADR-007); or off
  builds: off
  reviews: off
areas: []                      # monorepo: e.g. [web, api, shared]; FRs in <features>/<status>/<area>/
test_env: none                 # none, or a list of local and remote, in this order (ADR-004)
deploy_environment: test       # remote: the GitHub environment the CI/CD deploys to
deploy_url: []                 # remote, required: origins of a test system, https://pr-*.x.com
uat_secrets: []                # remote: names of secrets only the remote uat gets
instance:                      # local, up in Docker: what one instance needs; none: no Docker
  cpus:                        # e.g. 1 (the default once one value is set)
  memory:                      # e.g. 1GiB, at least 256MiB
  disk:                        # e.g. 10GiB, at least 1GiB
design:                        # paths.design on: how egon render renders the screens (ADR-007)
  viewports: ["1280x800", "390x844"]
  themes: [light]              # light, dark: the prefers-color-scheme of a rendering
commands:                      # run through `egon exec`, never from an FR (ADR-004)
  setup: ""                    # tools and dependencies in the worktree
  verify: ""                   # all deterministic gates; required before the first FR
  pr: ""                       # checks with PR data (EGON_PR_TITLE, ...)
  up: ""                       # local, required: the instance on $EGON_PORT, named $EGON_INSTANCE
  down: ""                     # local: clean up after it, idempotent; runs after every cycle
  uat: ""                      # local, required: acceptance tests against $EGON_ENV_URL
  post_merge: ""               # check on the base after the merge (ADR-006)
  report: ""                   # after every merged FR of the owner
lockfiles: []                  # allowed besides touches when new_dependencies names something
weakening_patterns: []         # patterns that switch a gate off (biome-ignore, @ts-expect-error, ...)
env_pass: []                   # variables profile commands and sessions get from the machine
env_allow: []                  # cloud or registry names allowed by name (doctor warns for each)
local_env: []                  # files the local setup reads (.env), copied into every clone
merge: auto                    # auto | manual | auto-unprotected | auto-unprotected-codeowners;
                               # auto needs a protected base with a required check (ADR-006)
required_checks: []            # auto-unprotected*: the CI jobs egon's gate wants green, by job name
identity: user                 # user | app (app: Phase 1 step 10)
implement: on                  # on | off: /egon:implement, an FR built in a person's conversation (ADR-012)
language: en                   # language of everything written into the repository and GitHub
permission_mode: auto          # auto | acceptEdits | dontAsk; bypassPermissions only autonomous
sessions:                      # model and effort per role; egon doctor shows what runs where
  pick: { model: sonnet, effort: medium }
  build: { model: opus, effort: high }   # for an FR without build: in its frontmatter
  review: { model: opus, effort: high }  # never from an FR
  build_allowed:               # limits what an FR may choose with build:; empty: no limit
    model:                     # e.g. [sonnet, opus]
    effort:                    # e.g. [medium, high]
  build_allowed_by_agent:      # the same for FRs egon writes; empty: build_allowed's
    model:                     # e.g. [sonnet]
    effort:                    # e.g. [medium]
  compact_window: 1M           # context of a session before it is compacted: 1M, 400k, auto
review:                        # level of /code-review (ADR-004 2.6)
  code_review: auto            # auto | low | medium | high
  low_max: 50                  # auto: up to this many changed lines low
  medium_max: 400              # auto: up to this many medium, above high
limits:
  fix_rounds: 2
  session_minutes: 120
  command_minutes: 30
  ci_minutes: 60
  deploy_minutes: 30           # remote: from the CI's checks to a successful deployment
  post_merge_minutes: 30
  answer_hours: 24
---

Instructions for the sessions that hold only for this project. They add to egon's
rules and to CLAUDE.md; they never relax them.

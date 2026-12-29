# ADR-003: Feature request as a file, storage and profile

**Status:** Accepted\
**Date:** 2026-11-30\
**Updated:** 2026-12-01, after the concept review;
2026-12-01, decisions for the start of phase 1 (`docs/whats-next.md`);
2026-12-09, `sessions.compact_window` (Boris);
2026-12-11, `test_env` as a list of stages, `deploy_environment`, `uat_secrets`,
`limits.deploy_minutes`, without `env_url` (ADR-004 §2.2); `paths.design` and `design`
(ADR-007) in the profile (Boris);
2026-12-11, after the review of that draft: `deploy_url`, `uat_secrets` for `remote` only;
2026-12-18, `instance` in the local settings (2.2; ADR-013, FR 0024); `take` there and
`ready_by` in an FR (2.2, 2.3; ADR-013, FR 0026);
2026-12-24, `egon ready` puts a draft aside until the merge (2.3, FR 0056, Boris)\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon, every project\
**Origin:** folder structure adapted from an earlier project (2026-11-30); FR format from the
first client project

## 1. Context

- An earlier project orders its documentation by purpose: `docs/architecture`, `docs/design`,
  `docs/features`, `docs/builds`, `docs/reviews`.
- Boris: `docs/features` is the default, configurable per project.
- The client project has a worked-out FR format with four drafts, in English, with front matter
  and numbered requirements, and reads the files in CI with `yaml@2.9.1`.

## 2. Decision

### 2.1 Storage (default)

| Path                      | Content                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `docs/architecture/`      | ADRs: status, context, decision, consequences                                                              |
| `docs/design/`            | `system/`: the design system; `screens/<id>/`: the screens of an FR (ADR-007); or `off`                    |
| `docs/features/<status>/` | FRs, status per ADR-001: `draft`, `ready`, `done`, `blocked`; in a monorepo one level per area below (2.3) |
| `docs/specs/`             | `<capability>/spec.md`: what the system does today (ADR-011); `README.md`: their index; or `off`           |
| `docs/builds/`            | evidence from the build, `<id>.md` per FR; **default `off`**                                               |
| `docs/reviews/`           | findings from review and UAT, `<id>.md` per FR; **default `off`**                                          |

`builds/` and `reviews/` lie outside every `touches` and are therefore off until a project
wants them. Without them, evidence goes in the PR description, in the review comment on the PR
and in the FR's notes.

The folders people put FRs into, `draft/` and `ready/` and with `areas` their area folders, keep
an empty `.gitkeep` (Boris, 2026-12-02): git keeps no empty folder, so once egon moved the last
FR out of `ready/`, the folder would vanish from every checkout and nobody could put an FR into
it. Only `.md` files are FRs; the core never moves or removes a `.gitkeep`. `/egon:setup`
creates them, and `egon doctor` warns when one is missing on the base.

### 2.2 Profile

`.claude/egon.md` in the repo: YAML front matter for the values, text for project-specific
instructions to the sessions. **The core reads the profile as of `origin/<base>`, never from
the FR branch.** Next to it, `.claude/egon.local.md` (ignored through `info/exclude`) for
values per machine: the operation mode (`operation: attended | autonomous`), the name of this
instance among those on the repository (`instance`, by default the person's GitHub login, or
`autonomous`; ADR-013 §2.1), which FRs its run takes by itself (`take: mine | all`, by default
`mine` attended and `all` autonomous; ADR-013 §2.3), the language in
which the core talks to the human (`language`, otherwise the profile's), channels and
`notify_repeat` (ADR-008), the GitHub App (`app_id`, `app_key: keychain`)
(ADR-006), the token for the sessions (required: `claude_token: keychain` with
`claude_token_created`, ADR-002 2.5) and, only to make it stricter, the permission mode. The
core reads it once at the start of `run` (ADR-004 2.3).

```yaml
base: main
paths:
  features: docs/features      # e.g. fr
  specs: docs/specs            # what the system does today (ADR-011), or off
  builds: off                  # or a path
  reviews: off                 # or a path
  design: docs/design          # the design system and the screens (ADR-007), or off
areas: []                      # monorepo: the areas of the FRs, e.g. [web, api, shared] (2.3)
test_env: none                 # none, or a list of local and remote, in this order (ADR-004 2.2)
deploy_environment: test       # with remote: the GitHub environment the CI/CD deploys to
deploy_url: []                 # with remote, required: where a test system may be (ADR-004 2.2)
uat_secrets: []                # with remote: names of secrets for uat only (ADR-004 2.2)
instance:                      # local in Docker, autonomous: what an instance needs (ADR-010 2.12)
  cpus: 1                      # leave instance out when up needs no Docker
  memory: 1GiB
  disk: 10GiB
design:                        # with paths.design: how the screens are rendered (ADR-007)
  viewports: ["1280x800", "390x844"]
  themes: [light]              # light, dark: the prefers-color-scheme of a rendering
commands:                      # ADR-004; a command may be named before an FR builds it
  setup: ""                    # e.g. pnpm tools:install && pnpm install --frozen-lockfile
  verify: ""                   # e.g. pnpm check && pnpm selftest:gates
  pr: ""                       # checks with PR data (title, base, author)
  up: ""                       # with local: the instance on $EGON_PORT; the core keeps it running
  down: ""                     # with local: clean up after the instance, always
  uat: ""                      # with local or remote: acceptance tests against $EGON_ENV_URL
  post_merge: ""               # ADR-006
  report: ""                   # after every merged FR of the owner (e.g. pnpm report:requests)
lockfiles: []                  # also allowed when new_dependencies names something (e.g. [pnpm-lock.yaml])
weakening_patterns: []         # patterns that switch off a gate (biome-ignore, @ts-expect-error, …), ADR-004
env_pass: []                   # machine variables for profile commands and sessions (NODE_OPTIONS, …), ADR-002 2.5
merge: auto                    # auto | manual | auto-unprotected | auto-unprotected-codeowners (ADR-006)
required_checks: []            # with auto-unprotected*: the checks the gate wants green, at least one (ADR-006)
identity: user                 # user | app (ADR-006)
implement: on                  # on | off: an FR built in a person's conversation (ADR-012)
language: en                   # language of everything egon writes to the repo and on GitHub
permission_mode: auto          # auto | acceptEdits | dontAsk | bypassPermissions
sessions:                      # model and effort per role; the core passes both at the start
  pick:   { model: sonnet, effort: medium }
  build:  { model: opus, effort: high }
  review: { model: opus, effort: high }
  build_allowed:               # limits what an FR may choose with `build`; empty: no limit
    model:                     # e.g. [sonnet, opus]
    effort:                    # e.g. [medium, high]
  build_allowed_by_agent:      # the same for FRs egon writes; empty: build_allowed's
    model:                     # e.g. [sonnet]
    effort:                    # e.g. [medium]
  compact_window: 1M           # context of a session before Claude Code compacts it: 1M, 400k, auto
review:                        # level of /code-review (ADR-004 2.6)
  code_review: auto            # auto | low | medium | high
  low_max: 50                  # with auto: low up to here
  medium_max: 400              # with auto: medium up to here, high above
limits:
  fix_rounds: 2
  session_minutes: 120
  command_minutes: 30
  ci_minutes: 60
  deploy_minutes: 30           # with remote: from the CI's checks to a successful deployment
  post_merge_minutes: 30
  answer_hours: 24             # ADR-008
```

- `identity: user` means no preset: attended uses the user's login, autonomous uses the app.
  `identity: app` means the app, attended too.
- `merge: auto` is the default; for a project's first FRs, one sets `manual` by hand. Without
  a protected `main`, the core does not merge by itself anyway, unless the profile says
  `auto-unprotected` or `auto-unprotected-codeowners` and names `required_checks` (ADR-006).
- `permission_mode` applies to all sessions. From loose to strict: `bypassPermissions`,
  `auto`, `acceptEdits`, `dontAsk`. `egon.local.md` may only set a stricter value. The core
  refuses `bypassPermissions` in attended operation, from either file. Deny rules apply in
  every mode (ADR-002).
- `sessions`: model and effort per role are in the profile, not per machine (Boris,
  2026-12-01). With the front matter field `build`, an FR chooses the model and effort of its
  build session, and it is built with exactly these or not at all, never quietly with others.
  `build_allowed` is a limit a project may set, typically a team, whose code owners guard the
  profile while anyone with write access can bring an FR to `ready/`: a list with values
  limits the choice; absent, empty or `[]`, an FR chooses freely (Boris, 2026-12-05: a limit
  nobody set kept FRs from running, and the person who writes the FRs had to change the
  profile first; to fix the choice, a team lists exactly the default). FRs egon writes
  (`origin: agent`, ADR-009) choose too, within `build_allowed_by_agent`, whose lists are by
  default those of `build_allowed`: a team can keep egon narrower than people. An FR without
  `build` is built with `sessions.build`. `/egon:new` asks for model and effort, separately,
  proposing what fits the FR, and writes `build`. `pick` and `review` never come from the FR.
  `egon doctor` shows which role and which FR in `ready/` runs with what, and why.
- `sessions.compact_window` (Boris, 2026-12-09): how full a session's context gets before
  Claude Code compacts it, for every session, as `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, which wins
  over every other way to set it. A number of tokens of at least 100k (`400k`, `1M`,
  `250000`), or `auto` for Claude Code's own default, which the core then does not set. The
  default is `1M`: Claude Code 2.1.334 lowered its own from about 1M to about 400k for Sonnet
  and Opus without notice, for `claude -p` too, and a summary loses what failed and what the
  review has seen. A session that grows that large is a problem of its own; it ends at
  `limits.session_minutes`, not in a loop after a summary. Claude Code caps the value at the
  model's window.
- `env_pass` names variables that profile commands and sessions get from the machine's env in
  addition to the base variables (ADR-002 2.5). `validate` refuses names that bring back a
  credential or override a value of the core (tokens, `SSH_AUTH_SOCK`, `GIT_CONFIG_*`,
  `KUBECONFIG`, `AWS_*`, `CLAUDE_*` …).
- `uat_secrets` names the secrets the core puts into the env of the remote `uat` and of nothing
  else (ADR-004 §2.2). `validate` refuses the same names as for `env_pass`, and the names of the
  core's own variables (`PATH`, `HOME`, `EGON_*`, `DOCKER_HOST` …): a profile must not hand
  `uat`, which is code of the FR, a login the env was built to keep out.
- `deploy_url` is a list of origins a test system may have: `https` only, no path. `*` stands for
  characters within one label, never a dot; a label of `*` alone needs three fixed labels after
  it (`https://*.test.example.com`), one with a fixed part two (`https://pr-*.example.com`).
  Never `https://*.example.com`, which matches `https://www.example.com`. The core runs the
  remote `uat` only against a deployment whose URL matches one (ADR-004 §2.2). Required with
  `remote`, refused without it.
- `instance` says that the project's `up` runs in Docker and what one instance needs there:
  `cpus` a whole number, `memory` and `disk` in `MiB` or `GiB`. Attended it changes nothing;
  autonomous, `egon host install` gives the project a Docker daemon in the Mac's one VM for egon
  only when the profile has it, and sizes the VM from the instances of all its projects
  (ADR-010 §2.12). A project whose `up` is a plain process leaves it out and costs the VM
  nothing. Each key may be left out and takes its default once one is set; an `instance`
  without any value, as the template names it, is none;
  `validate` refuses `instance` without `local`, other keys, and values below 1 CPU, 256 MiB
  and 1 GiB.
- The output of `report` goes to the human over the channels, after every merged FR with
  `origin: owner` and when a limit stops one of egon's own FRs (ADR-009).
- Project-specific instructions (so that every repo can add its own rules) are in the
  profile's text and in `CLAUDE.md`. They add to egon's rules; they never relax them.
- The profile is a guardrail under CODEOWNERS (ADR-006). It grows with the FRs: a command that
  only an FR builds is entered by the owner before that FR starts.

### 2.3 Format of an FR

One file `NNNN-title-in-kebab-case.md`, a four-digit number, unique across all status folders
and areas.

**Areas in a monorepo** (Boris, 2026-12-02): with `areas` in the profile, an FR lies one level
deeper, `<features>/<status>/<area>/NNNN-title.md`; the folder is still the status (ADR-001),
the area only groups. An area is written like the title in the file name (kebab-case).
`finalize` and the blocking PR keep the area: `ready/web/0042-x.md` goes to `done/web/` and
`blocked/web/`. The ID stays unique across the repository, so `fr/<id>`, the run state,
`depends_on` and the commands keep it as it is. Rules:

- With `areas`, every FR in `draft/` and `ready/` lies in one of them; an FR across modules goes
  to an area of its own (e.g. `shared`). Without `areas`, the status folders have no
  subfolders, as before.
- `done/` and `blocked/` keep the area an FR had, even when it is no longer in the list: modules
  change, and the history stays valid. Adding a module is a line in `areas`; renaming one moves
  its folders in `draft/` and `ready/` with the same pull request.
- `/egon:setup` asks whether the repository is a monorepo, proposes the areas from its
  structure and, after a yes, moves FRs in `draft/` and `ready/` into them; run again, it
  compares `areas` with the areas in use.

**From an idea to `ready/`** (Boris, 2026-12-02). `/egon:new` writes an FR with the person. It
questions the idea in rounds, asking only what earlier answers make answerable, one question at
a time with a recommendation, and looks facts up in the repository instead of asking. It is done
when every requirement is decidable by someone who was not in the conversation. It takes the ID
from `egon id` (one above every ID on the base, in the checkout, drafts put aside included, and on
the branches of origin) and writes the FR to `draft/`. `egon ready <id>`, or `/egon:ready`,
opens the pull request `docs(fr): <id> to ready` that moves the FR to `ready/`, checked as it
will lie there and without its review record. It takes a blocked FR a person edited the same way,
from `draft/` or from where it lies in `blocked/`, and without its `## Blocked`. A person merges
it, never egon: which FR egon builds next is the owner's call. It takes no run lock, so FRs can be
added while a run watches.

**A proposed draft leaves the checkout at once** (Boris, 2026-12-24, FR 0056; until then it stayed
in `draft/` until the merge). When `egon ready` has opened the pull request, it takes each draft
the checkout's commit does not have out of `draft/` and keeps it whole, byte for byte, in egon's
state directory (`drafts-aside/`), since the pull request does not carry all of it: the review
record stays behind. It is put aside, never deleted: the copy is written and read back before the
file goes. A draft that changed meanwhile, or that cannot be kept, stays in `draft/`, and egon
says so; one being built in conversation (ADR-012) stays as well, since the hand-over reads it
there. `egon sync`, `egon ready` and `egon doctor --fix` then settle it:

- The base has had exactly the text its pull request carried: egon forgets the copy, without a
  word; `egon run` does this too.
- The pull request was closed without a merge: the draft is back in `draft/`, never over a file
  that lies there or beside another draft with its ID.
- It was merged with another text, it was closed and the base got the FR another way since, or
  GitHub cannot be asked: the copy stays, and egon says where.

GitHub is asked only where a draft is aside and the base does not have its text.
`egon ready --back <id>` puts the draft back at any time, also with GitHub out of reach, and
changes nothing there; from then on it is an ordinary file, which egon removes, while it is
unchanged, once its pull request was merged with the text egon proposed, also where the FR changed
on the base after that merge. Where the base's commits leave open which of the two a later text
is, git fetches the pull request's last commit (`refs/pull/<n>/head`, which GitHub keeps when the
branch is deleted); GitHub's API is not asked. `egon ready` for an open pull request names every
file in `draft/` that is not what the pull request carries.

`egon implement start` refuses an FR whose draft is aside while the base does not have it in
`ready/`: the base's text in `blocked/` or `draft/` is the one the draft corrects. Once the base
got the FR by a merge after the draft was proposed, its text is the newer one and counts.
`egon ready` refuses such an FR the same way where GitHub does not say what became of the pull
request, and never proposes the older text in the draft's place.

The edit of a file the checkout's commit has (a blocked FR edited where it lies) stays in the
checkout until the merge, as before; then, while it is unchanged, egon puts back the committed
version, so that `git pull` brings the base (Boris, 2026-12-14).

`egon ready <id> <id> …` moves several FRs in one pull request, `docs(fr): <id>, <id> to ready`
from `docs/frs-<first>-<last>-ready`, checked together as they will lie, so a draft that depends on
another of them passes. They pass together or none is proposed, and an FR already in another open
ready pull request is refused. `/egon:ready` without an ID offers every draft that passes; blocked
FRs only by their ID, since a person confirms each one's edit (Boris, 2026-12-17).

The text is in the language set by `language`; **headings and keys stay English**, whatever
the language, because the core reads them. egon also writes notes, blocking reasons, PR titles
and descriptions in `language`. The PR description gives the reason for choosing the FR and
maps every requirement to its evidence; that is egon's rule, no requirement of the FR
(ADR-011 §2.2).

Front matter (read with `yaml`, IDs as strings):

| Field              | Required     | Content                                                                        |
| ------------------ | ------------ | ------------------------------------------------------------------------------ |
| `id`               | yes          | equal to the number in the file name                                           |
| `title`            | yes          | title                                                                          |
| `origin`           | yes          | `owner` or `agent`                                                             |
| `caused_by`        | with `agent` | the FR this one came from (ADR-009)                                            |
| `depends_on`       | yes          | list of FR IDs, empty allowed                                                  |
| `touches`          | yes          | paths in the syntax below                                                      |
| `new_dependencies` | yes          | what is added (packages, binaries, Actions, secrets); empty = nothing          |
| `design`           | with UI      | `true`: the FR has screens in `<paths.design>/screens/<id>/` (ADR-007)         |
| `contracts`        | no           | affected contracts or references                                               |
| `build`            | no           | `model`, `effort` of the build session, within the limit of the FR's origin    |
| `ready_by`         | no           | GitHub login of who moved the FR to `ready/`; `egon ready` writes it (ADR-013) |

**IDs are quoted:** `id: "0001"`, `depends_on: ["0001", "0002"]`, `caused_by: "0003"`. Without
quotes, YAML with the default schema reads an ID as a number (`0003` as 3, `0010` as 8 under
YAML 1.1), and every reader except the core then compares numbers. `egon validate` refuses an
unquoted ID with this hint and never converts silently (Boris, 2026-12-01).

**Syntax of `touches`**: paths relative to the root. An entry ending in `/` covers the
directory and its contents; any other entry covers exactly that file. Case matters. Invalid:
empty, a leading `/`, `..`, a backslash, `*`, `?`, `[`. `egon validate` rejects invalid
entries. For FRs in `draft/` and `ready/` it also rejects what cannot match anything on
`origin/<base>`: an entry without `/` that is a directory there, and one with `/` that is a
file there (Boris, 2026-12-01).

**Only a human changes the agent configuration.** An FR whose `touches` hits `.claude/`,
`CLAUDE.md`, `AGENTS.md` or `.mcp.json` is not taken, and it is reported. This holds at any
depth (Claude Code also loads `CLAUDE.md` from subfolders) and regardless of case (the macOS
file system does not distinguish it): every path segment `.claude`, every file name
`CLAUDE.md`, `AGENTS.md`, `.mcp.json`.

Sections, in this order, headings verbatim:

1. `## Goal`
2. `## Context`
3. `## Scope`
4. `## Out of scope`
5. `## Approach` (optional): the approach the FR was written for and what it rules out, with
   why. It binds the build session, and the review checks the diff against it (ADR-011 §2.3).
6. `## Requirements`: `### R1: <name>` .. `### Rn: <name>`, each a statement decidable from
   the result alone, with its scenarios `#### R1.1: <name>` .., each with a WHEN and a THEN
   line. Every scenario is a test the build session writes first; a requirement no command can
   test has no scenarios and says how the review decides it; the FR has at least one scenario
   (ADR-011 §2.2). An FR of the earlier form has instead `## Acceptance requirements`, numbered
   1..N, and `## Test requirements`, `T1`..`Tn` with input and expected result; it stays valid
   (ADR-011 §2.7), never both forms in one FR. With `paths.specs` on, each requirement's first
   line is `Spec: <capability>, <new|added|changed|removed>` or `Spec: none`: what it does to
   the specs, which the core writes from it in `finalize` (ADR-011 §2.5).
7. `## Affected contracts` (optional)
8. `## Stop conditions`: in addition to the general ones (ADR-005).
9. `## Owner checklist`: what a human must do by hand before or after the merge. The PR
   description carries it, and while the PR waits for a person (an approval, `merge: manual`)
   the notice carries it too, so what comes before the merge reaches them before it (Boris,
   2026-12-02: a deploy went red on a missing secret the checklist named for before the merge,
   reported only after it). With a checklist, a person merges, with `merge: auto` too
   (ADR-006). After the merge, egon reports what it names for after the merge, all items but
   those that begin with "Before the merge:" (Boris, 2026-12-06: they are done by then, and
   repeating them was noise); it does not wait for it. Whoever wants to enforce an order moves
   the next FR to `ready/` only afterwards.
10. `## Review record`: the review in conversation; removed before `ready/` (`egon ready` does it).
11. `## Implementation notes`: only by the core, appended in the `finalize` commit (ADR-004).
    Starts with a `metrics` block: `duration_minutes` (since the start, without the pauses:
    `Failed`, waiting for an answer, for an approval or a merge, blocked; Boris, 2026-12-02),
    `fix_rounds`, `tokens` (sum of
    `modelUsage` over all sessions of the FR, `pick` included; `modelUsage` counts the forked
    `/code-review`, `usage` does not), `cost_usd` (list price from the same source, a rough
    guide; Boris, 2026-12-01), `session_seconds` (sum of `duration_ms` of every call: the
    sessions' own time), `answer_wait_minutes` (from sending a question to the answer, a
    metric of its own; Boris, 2026-12-01), `stopped`; all values optional. The breakdown by
    session and kind (input, cache read, cache write, output) is in the run state and as a
    table in the PR description. The values explicitly reach only up to the last `finalize`:
    the review runs afterwards on exactly that commit and is therefore missing from the block,
    for small FRs about half of `cost_usd` (comparison run 2026-12-01; Boris: leave it so,
    option 2). The complete values are in the run state and in the table in the PR. Also the
    questions and answers (ADR-008).
12. `## Blocked`: only by the core, appended when moving to `blocked/` (ADR-005).

Everything before `## Implementation notes` and `## Blocked` stays byte-for-byte unchanged from
`ready/` on.

## 3. Consequences

- The client project: `paths.features: fr`, `identity: app`, `language: en`,
  `lockfiles: [pnpm-lock.yaml]`; the owner enters the commands FR by FR.
- ADR-009 governs FRs from the agent (`origin: agent`), before phase 2.

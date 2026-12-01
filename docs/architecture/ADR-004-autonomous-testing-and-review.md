# ADR-004: Autonomous testing and independent review

**Status:** Accepted\
**Date:** 2026-11-30\
**Updated:** 2026-12-01, after the concept review;
2026-12-01, decisions for the start of phase 1 (`docs/whats-next.md`);
2026-12-02, §2.4 no. 1 aligned with ADR-002 §2.3 no. 8 (a red base is no `Failed` FR)\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon, every project\
**Origin:** adapted from the ADRs of an earlier project; the build process and technical basis
of the first client project

## 1. Context

- Boris: For the client project, it is essential that egon can test on its own.
- The client project: all test and acceptance requirements are in the FR; it is the only
  measure. Tests first, in a commit of their own. No requirement is weakened.
- The client project: code review, security review and UAT run "on PR open through CI/CD", but
  egon runs locally, and the repository has neither workflows nor secrets for them.
- The client project has neither a database nor a UI in its first three steps. The gates come
  FR by FR.
- Boris (2026-11-30): The test infrastructure is local or remote, depending on the project.
  Locally, egon starts it itself; remotely, the CI deploys it. When egon runs in Docker, the CI
  always provides the test environment, never egon.

## 2. Decision

### 2.1 The test contract

egon knows no test frameworks, only commands from the profile (ADR-003) and their exit
codes:

| Command      | Purpose                                                                                                           | Required      |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | ------------- |
| `setup`      | tools and dependencies in the worktree                                                                            | no            |
| `verify`     | all deterministic gates: style, types, tests, coverage, licenses, secrets, SAST                                   | yes           |
| `pr`         | checks with PR data, before the push and before the merge; `EGON_PR_TITLE`, `EGON_BASE_SHA`, `EGON_PR_AUTHOR` set | no            |
| `up`         | `local`: start an instance of the worktree                                                                        | no            |
| `env_url`    | `remote`: wait for the CI's deployment, print the URL                                                             | with `remote` |
| `uat`        | acceptance tests against the instance, headless; URL in `EGON_ENV_URL`                                            | no            |
| `down`       | `local`: tear the instance down, always, also after errors                                                        | no            |
| `post_merge` | check after the merge (ADR-006)                                                                                   | no            |
| `report`     | report after each merged FR from the owner (ADR-003)                                                              | no            |

- Every command runs in the FR's worktree with `EGON_FR` and `EGON_WORKTREE`, under the
  time limit `limits.command_minutes`, in an env built anew without access to GitHub, Git
  hosts and cloud logins (ADR-002 2.5): what `verify` runs is code from the FR.
- **Sessions call the commands through `egon exec <name>`;** only this way are environment
  and time limit right.
- The profile names the commands even when an FR has yet to build them. If `verify` is missing
  after the build, that is a finding. **The core never reads commands from an FR.**

### 2.2 Test environment: `test_env`

| `test_env` | Who provides it                              | When in the flow          | Allowed in        |
| ---------- | -------------------------------------------- | ------------------------- | ----------------- |
| `none`     | nobody; `verify` is enough                   | —                         | any runtime       |
| `local`    | egon with `up`/`down`, e.g. `docker compose` | in build, before the push | native only       |
| `remote`   | the project's CI after the push              | in review, after the push | native and Docker |

- Phase 1 builds only `none`; `local` and `remote` come in phase 4.
- With `remote`, egon never triggers a deployment itself. It pushes, `env_url` waits for the
  CI's result and prints the URL; if none comes, that is `Failed`, not a fix.
- In Docker, the core refuses `test_env: local`. That is a rule of the design, not a
  setting.

### 2.3 Before every start of a session

The core checks in the worktree that the branch has not changed `.claude/`, `CLAUDE.md`,
`AGENTS.md` and `.mcp.json`, untracked and ignored files included, and that
`.claude/settings.local.json` in the main checkout is unchanged since the start of the run. A
deviation is stop condition 6 (ADR-005); no further session starts. As in ADR-003 2.3, any
depth counts and case does not: every path part `.claude`, every file name `CLAUDE.md`,
`AGENTS.md`, `.mcp.json` (Boris, 2026-12-01).

The core reads `.claude/egon.local.md` once at the start of `run`, never again after that.
Before every start of a session, it compares the file's hash with the one from the start of
the run. A change is `Failed` (ADR-005 2.3); no further session starts (Boris, 2026-12-01).

### 2.4 Flow from build to merge

1. `reserve`: branch `fr/<id>` on `origin`, through the API (ADR-002). Before the first build,
   `verify` runs on the base, once per base commit; red is a state of the queue with a
   notice, not a `Failed` FR: no FR starts and no session starts, and a new base commit is
   checked again on its own (Boris, 2026-12-01; ADR-002 §2.3 no. 8). This way a red `main`
   does not reach the FR as a finding.
2. Session `build`: first the tests from `## Test requirements`, committed alone with type
   `test`; then the code. It never pushes.
3. Core: `verify`, `scope`, `weakening`. Whether `verify` is green, the core determines
   itself: command, exit code, commit, clean working tree. `tests_commit` is the branch's
   first commit; the core checks that it carries the type `test`. With `test_env: local`,
   also `up`, `uat`, `down`.
4. Core, `finalize`: FR to `done/`, `## Implementation notes` with `metrics`, one commit.
5. Session `review` on exactly this commit. It returns its result, the mapping of the
   evidence and the PR's title as structured output (`--json-schema`) and changes nothing;
   the core writes the result to a file in the run state. So the session needs no write
   access outside its worktree. The core then checks that HEAD and working tree are
   unchanged. Otherwise that is `Failed`: no automatic restart, the worktree stays.
6. Findings: fix round, continue at 2. None: core, `pr` with the title from the review. Red:
   fix round; the output of `pr` also goes to the next review session, because the title
   comes from it. Green: core, `publish`: push, PR, result as a comment. The core checks the
   title's form and passes it as an argument.
7. CI, with `test_env: remote` also UAT against `env_url`. Red: fix round.
8. Core: `merge-gate`, `merge`, `post_merge`, `finish` (ADR-005, ADR-006).

This resolves the contradiction in the client project: **the review belongs to the PR and its
result is there; it is run locally, before the first push.** The CI in the repository runs only
the deterministic gates, without secrets and without a model.

### 2.5 Against weakening

`egon weakening` knows no test framework. It gives the review session two things: the
diff of all files from `tests_commit` between `tests_commit` and the end of the branch,
as far as lines were removed or changed; and every new line in the whole diff that matches a
pattern from `weakening_patterns` (`biome-ignore`, `v8 ignore`, `@ts-expect-error`,
`nosemgrep`, `gitleaks:allow` …). The review session decides for each hit whether it is
justified or a stop condition (ADR-005).

### 2.6 What the core checks and what the review session judges

| Core, deterministic                                                                                                                                                                            | Review session, judgment                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Scope: changed paths ⊆ `touches` (read from the FR file on the base), plus the move of the FR, `lockfiles` for a named dependency, `<builds>/<id>.md` and `<reviews>/<id>.md` when switched on | Acceptance: every acceptance requirement has green evidence |
| FR file byte for byte equal to the base, except for the appended section                                                                                                                       | Test requirements: every `Tn` exists as a test              |
| Commit messages per Conventional Commits, no CI skip markers (ADR-006)                                                                                                                         | Assessment of the hits from `weakening`                     |
| Raw data on weakening (2.5)                                                                                                                                                                    | Code review with `/code-review`                             |
| `verify`, `pr`, with `local` `uat`                                                                                                                                                             | Security review with `/security-review`                     |
|                                                                                                                                                                                                | Dependencies: nothing new except `new_dependencies`         |
|                                                                                                                                                                                                | Design (ADR-007, from phase 4)                              |

**Triage against the FR.** Before it blocks anything, the review session checks every finding
against the FR. If the FR asks for exactly what is objected to (a fixture, a negative test, a
synthetic key), it is not a finding; the session records the finding, the place in the FR and
the reason in the result. What the FR does not explicitly ask for stays a finding. A real key
always stops.

**Levels** (Boris, 2026-12-01). The review session assigns every finding of the built-ins to
one of two levels of its own: `fix` means fixable within the FR and gives a fix round, `note`
is a hint in the PR. What cannot be fixed within the FR is not a level but a stop with its
number (ADR-005). After `limits.fix_rounds` rounds with `fix` findings, the core determines
stop condition 7. The schema allows no other level; if one comes anyway, the status is
invalid and the run `Failed`.

**`/code-review`** is always called by the review session with an explicit level,
`/code-review <level> <target>`, both from the brief, never with `--fix`, `--comment`,
`--max-findings`, `max` or `ultra`. The core sets the level (Boris, 2026-12-01): fixed
in the profile (`review.code_review`) or by the size of the diff, counted as changed lines
between merge base and head without `paths.features` and without the profile's `lockfiles`; up
to `low_max` (50) `low`, up to `medium_max` (400) `medium`, above that `high`. Within one FR it
never goes down: a fix round that shrinks the diff does not make a finding disappear.
The reason: for small FRs, the level `high` gives more uncertain findings, and so more triage
and fix rounds.
**`/security-review`** always runs, regardless of size.
`## Implementation notes` are the builder's statements, not evidence. If a requirement
concerns the PR itself, the review session's result is the evidence.

The result goes to the PR as a comment and, when switched on, to `<reviews>/<id>.md`.

### 2.7 Fix loop

- Findings from review, `verify`, `pr`, `uat` and red CI go to a new build session.
  Then the whole review runs again.
- At most `limits.fix_rounds` rounds per FR (default 2), counted in the run state. After that,
  the stop condition "fix loop exhausted".
- **Never in the fix loop:** anything that is a general stop condition or one named in the FR.
  Whether a red command is a stop condition is decided by the session that sees it, and it
  reports it with number and evidence. The core never decides it itself.
- **Against prompt injection:**
  - The brief is a file in the run state. As its prompt, the session gets only the fixed
    command with the FR's number.
  - From the CI, the brief holds: the check's name and result, the link, and at most the
    last 200 lines of the failed step, marked as a quote.
  - PR comments reach no brief. The core takes the review result from its own file, not
    from the PR.
  - Answers from channels go into a session only from the registered sender ID
    (ADR-008).
  - Assumption: a session can be talked into things. So nothing more than commits in its
    worktree ever follows from a session; the core checks everything else (ADR-002).

### 2.8 UAT

- Until a project has a running instance, UAT is the execution of the acceptance requirements
  as a black box: CLI calls, files, HTTP. The client project in its first three steps:
  `test_env: none`.
- With a UI: Playwright headless against the instance. Login without a mailbox, no captchas:
  the project has to make that testable, not egon.

## 3. Consequences

- A project is as autonomously testable as its commands are. What `verify` does not check,
  only the review still checks.
- The cost per FR: one build session, one review session, one of each per fix round, plus
  `pick` when there is something to choose. Measured in the `metrics` block (ADR-003).
- Checked in the sandbox run (2026-12-01, Claude Code 2.1.333): `/code-review` and
  `/security-review` run in `claude -p` from the skill `review`, through the `Skill` tool;
  `/code-review` with `high fr/<id>` as a forked run.
- Open: whether the review also needs a second opinion from another model.

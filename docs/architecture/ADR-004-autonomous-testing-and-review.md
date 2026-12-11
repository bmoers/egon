# ADR-004: Autonomous testing and independent review

**Status:** Accepted\
**Date:** 2026-11-30\
**Updated:** 2026-12-01, after the concept review;
2026-12-01, decisions for the start of phase 1 (`docs/whats-next.md`);
2026-12-02, §2.4 no. 1 aligned with ADR-002 §2.3 no. 8 (a red base is no `Failed` FR);
2026-12-03, the cost of the review (§2.6, §2.7): `/code-review` on the exact range, the level
`polish`, `/security-review` only for more than documentation, a follow-up review after a fix
round;
2026-12-11, the test stages `local` and `remote` in one project, the contract of `up` and
`uat`, the URL from GitHub's deployment (§2.1, §2.2, §2.4, §2.8; Boris)\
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
- Boris (2026-12-11), the setup to aim for: egon builds and tests the change locally before it
  pushes; the CI/CD builds the app and deploys it to the test system; egon tests the change
  there, logs in, tests the UI, and writes the result into the pull request; a person or
  `merge: auto` merges. A project may have only the remote stage. Locally, the tests run the way
  the CI builds, with Docker where the project uses it, and without a registry login; the CI/CD
  keeps the test system on the newest images. A test system may run several instances in
  parallel, one per pull request.

## 2. Decision

### 2.1 The test contract

egon knows no test frameworks, only commands from the profile (ADR-003) and their exit
codes:

| Command      | Purpose                                                                                                           | Required                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `setup`      | tools and dependencies in the worktree                                                                            | no                       |
| `verify`     | all deterministic gates: style, types, tests, coverage, licenses, secrets, SAST                                   | yes                      |
| `pr`         | checks with PR data, before the push and before the merge; `EGON_PR_TITLE`, `EGON_BASE_SHA`, `EGON_PR_AUTHOR` set | no                       |
| `up`         | `local`: start an instance of the worktree on `EGON_PORT`; the core keeps it running and ends it (§2.2)           | no                       |
| `uat`        | acceptance tests against the instance, headless; URL in `EGON_ENV_URL`; one command for both stages               | with `local` or `remote` |
| `down`       | `local`: clean up after the instance, always, also after errors                                                   | no                       |
| `post_merge` | check after the merge (ADR-006)                                                                                   | no                       |
| `report`     | report after each merged FR from the owner (ADR-003)                                                              | no                       |

- Every command runs in the FR's worktree with `EGON_FR` and `EGON_WORKTREE`, under the
  time limit `limits.command_minutes`, in an env built anew without access to GitHub, Git
  hosts and cloud logins (ADR-002 2.5): what `verify` runs is code from the FR.
- **Sessions call the commands through `egon exec <name>`;** only this way are environment
  and time limit right.
- The profile names the commands even when an FR has yet to build them. If `verify` is missing
  after the build, that is a finding. **The core never reads commands from an FR.**

### 2.2 Test stages: `test_env`

Changed 2026-12-11 (Boris): a project may have both stages, one after the other; before, it had
one of `local` and `remote`, and the URL came from a command `env_url`, which is gone.

`test_env` is `none`, or a list of the stages a project has, in this order:

| `test_env`        | Before the push               | After the push                                         |
| ----------------- | ----------------------------- | ------------------------------------------------------ |
| `none`            | `verify`                      | the CI's checks                                        |
| `[local]`         | `verify`; `up`, `uat`, `down` | the CI's checks                                        |
| `[remote]`        | `verify`                      | the CI's checks; the deployment; `uat` against its URL |
| `[local, remote]` | `verify`; `up`, `uat`, `down` | the CI's checks; the deployment; `uat` against its URL |

**`local`: an instance of the worktree, before the push.** Attended and autonomous alike.

- The core starts `up` in the FR's worktree as a process group of its own and keeps it running;
  `up` need not detach, so `docker compose up --build` and a dev server work alike. It sets
  `EGON_PORT`, a free port on `127.0.0.1` for the entry point that `uat` opens. Services behind
  it talk inside the instance, in Docker's network, without a port on the host. `EGON_FR` names
  what the instance starts (`docker compose -p egon-$EGON_FR`), so two runs never share it.
- The core waits until `http://127.0.0.1:$EGON_PORT` answers, within `limits.command_minutes`,
  then runs `uat` with `EGON_ENV_URL` set to it. Then it ends the process group and runs `down`,
  always: after a red `uat`, an error, a time limit and a stop too (ADR-005).
- The instance is built from the worktree, without a registry login (Boris, 2026-12-11): base
  images come from public registries. An image only a login reaches is not pulled locally; what
  needs one belongs to the remote stage.
- A session runs the same cycle through `egon exec uat`: `up`, wait, `uat`, `down`, each time
  against its current worktree. A session never starts `up` on its own.
- Docker attended is the person's own: the session runs as them anyway (ADR-002 §2.5, H1).
  Autonomous, the agent needs a Docker of its own that reaches none of the Mac's files
  (ADR-010 §2.12).
- An egon in a container (not built, ADR-002) refuses `local`; that is a rule of the design.

**`remote`: the test system the CI/CD deploys to, after the push.**

- The CI/CD deploys; egon never triggers a deployment. The deploy job references a GitHub
  environment with its URL (`environment: { name, url }`). GitHub Actions then records a
  deployment, and its deployment statuses carry the state and `environment_url` (GitHub Docs,
  "Deploying to a specific environment" and "Environment deployment event", read 2026-12-11).
  A deploy outside Actions records the same through the REST API.
- `templates/deploy-test.yml` is the skeleton of such a job: the environment, its URL from the
  deploy step, `concurrency` per pull request. The deploy itself is the project's: nothing
  project-specific goes into egon. `/egon:setup` shows the skeleton, and a person puts it into
  the workflow; egon never writes `.github/`.
- The profile names the environment, `deploy_environment` (default `test`). After the push the
  core looks there for the deployment of the PR's commit and waits, within
  `limits.deploy_minutes`, until its state is `success`. Then it runs `uat` with `EGON_ENV_URL`
  set to the deployment's `environment_url`. One test system for every pull request or one
  instance per pull request: the URL is in the deployment, and the core needs to know neither.
- Open, checked live before it is built: which commit the deployment of a workflow on
  `pull_request` carries, the PR's head or GitHub's merge commit.
- With one test system, another pull request may deploy before `uat` ends. After `uat` the core
  checks that the environment's latest successful deployment is still its commit; otherwise
  the result does not count, and the FR is `Failed`, naming the deployment that came between.
  Projects whose pull requests deploy at the same time give each its own instance.
- A deployment with the state `failure` or `error` counts like a red check: a fix round with its
  log (§2.7). No deployment of the commit, or none with a URL, within the limit: `Failed`; that
  is the CI's matter, not the FR's.
- The core writes the result as a comment on the PR, as it does the review's: green or red, the
  URL, the commit, the end of the log. Red: a fix round. Green: the merge gate goes on
  (ADR-006).

**Secrets for `uat`** (Boris, 2026-12-11: egon logs in to the test system). The profile names
them, `uat_secrets`; their values are stored with `egon secret`, attended in the Keychain,
autonomous as files (`egon host secret`, ADR-010 §2.3). The core puts them into the env of
`uat`, in both stages, and of no other command. A session that runs `egon exec uat` runs as the
same user and could read them: only accounts of a test system, never of production.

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
2. Session `build`: first the tests of the scenarios of `## Requirements` (ADR-011 §2.2; of
   `## Test requirements` in the earlier form), committed alone with type `test`; then the
   code, keeping to `## Approach` where the FR has one. It never pushes. Its summary says how
   it built the FR, and the core puts it into the PR description (ADR-011 §2.4).
3. Core: `verify`, `scope`, `weakening`. Whether `verify` is green, the core determines
   itself: command, exit code, commit, clean working tree. `tests_commit` is the branch's
   first commit; the core checks that it carries the type `test`. With `local` in
   `test_env`, also the cycle `up`, `uat`, `down` (§2.2).
4. Core, `finalize`: FR to `done/`, `## Implementation notes` with `metrics`, the specs its
   requirements name and their index (ADR-011 §2.5), one commit.
5. Session `review` on exactly this commit. It returns its result, the mapping of the
   evidence and the PR's title as structured output (`--json-schema`) and changes nothing;
   the core writes the result to a file in the run state. So the session needs no write
   access outside its worktree. The core then checks that HEAD and working tree are
   unchanged. Otherwise that is `Failed`: no automatic restart, the worktree stays.
6. Findings: fix round, continue at 2. None: core, `pr` with the title from the review. Red:
   fix round; the output of `pr` also goes to the next review session, because the title
   comes from it. Green: core, `publish`: push, PR, result as a comment. The core checks the
   title's form and passes it as an argument.
7. CI; with `remote` in `test_env` also the deployment and `uat` against its URL, the result
   as a comment on the PR (§2.2). Red: fix round.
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

| Core, deterministic                                                                                                                                                                            | Review session, judgment                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Scope: changed paths ⊆ `touches` (read from the FR file on the base), plus the move of the FR, `lockfiles` for a named dependency, `<builds>/<id>.md` and `<reviews>/<id>.md` when switched on | Requirements: every requirement has green evidence         |
| FR file byte for byte equal to the base, except for the appended section                                                                                                                       | Tests: every scenario (every `Tn`) exists as a test        |
| Commit messages per Conventional Commits, no CI skip markers (ADR-006)                                                                                                                         | Assessment of the hits from `weakening`                    |
| Raw data on weakening (2.5)                                                                                                                                                                    | Code review with `/code-review`                            |
| `verify`, `pr`, with `local` `uat`                                                                                                                                                             | Security review with `/security-review`                    |
| Level of `/code-review`, whether `/security-review` runs, full or follow-up review (2.7)                                                                                                       | Dependencies: nothing new except `new_dependencies`        |
|                                                                                                                                                                                                | Approach: the change keeps to `## Approach` (ADR-011 §2.3) |
|                                                                                                                                                                                                | Design (ADR-007, from phase 4)                             |

**Triage against the FR.** Before it blocks anything, the review session checks every finding
against the FR. If the FR asks for exactly what is objected to (a fixture, a negative test, a
synthetic key), it is not a finding; the session records the finding, the place in the FR and
the reason in the result. What the FR does not explicitly ask for stays a finding. A real key
always stops.

**Levels** (Boris, 2026-12-01; `polish` 2026-12-03). The review session assigns every finding
of the built-ins to one of three levels of its own:

- `fix`: fixable within the FR; it gives a fix round.
- `polish`: form only, such as whitespace, the alignment of a table, a typo, or wording that
  keeps the meaning. It never gives a fix round on its own. When a fix round comes anyway, its
  build session gets the `polish` findings too; otherwise they go to the PR like a note.
- `note`: a hint in the PR.

What cannot be fixed within the FR is not a level but a stop with its number (ADR-005). After
`limits.fix_rounds` rounds with `fix` findings, the core determines stop condition 7. The
schema allows no other level; if one comes anyway, the status is invalid and the run `Failed`.
Why `polish` exists: a review of a client project found a missing space in a table, and that
alone cost a fix round and a whole review (2026-12-02).

**`/code-review`** is always called by the review session with an explicit level and the
exact range, `/code-review <level> <merge base>..<head>`, both from the brief, never with
`--fix`, `--comment`, `--max-findings`, `max` or `ultra`. Until 2026-12-03 the target was the
branch `fr/<id>`, and `/code-review` chose the base itself, mostly the local `main`. In a
client project that `main` was behind `origin` in 3 of 9 reviews of one FR, and the review saw
17 files instead of the FR's 4 (logs of 2026-12-02). With a range as the target, `/code-review`
diffs exactly that range (checked live on 2026-12-03, Claude Code 2.1.335, Haiku, levels `low`
and `high`).

The core sets the level (Boris, 2026-12-01): fixed in the profile (`review.code_review`) or by
the size of the diff, counted as changed lines between merge base and head without
`paths.features` and without the profile's `lockfiles`; up to `low_max` (50) `low`, up to
`medium_max` (400) `medium`, above that `high`. Within one FR it never goes down: a fix round
that shrinks the diff does not make a finding disappear. The reason: for small FRs, the level
`high` gives more uncertain findings, and so more triage and fix rounds.

**`/security-review`** runs, whatever the size, on every change that holds more than
documentation (Boris, 2026-12-03). The core skips it when every path the FR changes outside
`paths.features` ends in `.md`, `.txt`, `.rst` or `.adoc`, and says so with the reason in the
brief. `.mdx` and `.svg` are not documentation: both can carry code. A lockfile is not either.
When it is skipped, the review session looks through the diff itself for secrets (stop 8) and
for active content: raw HTML, scripts, embeds that load something from elsewhere. In a
follow-up review (2.7) it does not run.

`## Implementation notes` are the builder's statements, not evidence. If a requirement
concerns the PR itself, the review session's result is the evidence.

The result goes to the PR as a comment and, when switched on, to `<reviews>/<id>.md`.

### 2.7 Fix loop

- Findings from review, `verify`, `pr`, `uat` and red CI go to a new build session. Then the
  core decides how the review runs again (Boris, 2026-12-03):
  - **Follow-up** when three things hold. The commit of the last review is an ancestor of the
    new head, and no merge commit lies between them. Every file the fix changed outside
    `paths.features` was already in the diff of the last review (merge base to its commit).
    The session gets three things: the last review's result, the findings of the round, and
    the range of the fix (`<last reviewed commit>..<head>`). It checks that each finding is
    resolved, and reads every file the fix changed in full. It judges the fix for bugs and
    security problems. It renews the evidence of requirements and tests that lies in a changed
    file, takes over the rest from the last review, and judges `weakening` again. No
    `/code-review`, no `/security-review`.
  - **Full** in every other case: a fix that changes a file the last review did not see, a
    merge of the base (catch-up or conflict round), a push to the branch by someone else
    (no fix round since the last review), or no earlier review.
  - Files decide, not lines: the question is whether the review has seen that code, not how
    much of it changed. A fix of one line in a new file needs the full review; a larger
    change inside reviewed files gets the follow-up, which still reads those files in full.
  - The reason: in a client project every fix round ran the whole review again, at 3 to 4 USD
    and 6 to 8 minutes, even for a fix of one line (2026-12-02).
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
- `uat` is one command for both stages; only `EGON_ENV_URL` differs (§2.2).
- With a design (ADR-007 §2.4), `uat` also saves a screenshot of every screen the design names
  into `EGON_SHOTS`, a folder the core gives, under the screen's name, per viewport and theme.
  Only the tests know how to reach a screen's state; the review puts these images beside the
  design's.

## 3. Consequences

- A project is as autonomously testable as its commands are. What `verify` does not check,
  only the review still checks.
- The cost per FR: one build session, one review session, and one of each per fix round, plus
  `pick` when there is something to choose. The review of a fix round is a follow-up unless
  2.7 asks for the full one. Measured in the `metrics` block (ADR-003).
- Checked in the sandbox run (2026-12-01, Claude Code 2.1.333): `/code-review` and
  `/security-review` run in `claude -p` from the skill `review`, through the `Skill` tool;
  `/code-review` with `high fr/<id>` as a forked run.
- Open: whether the review also needs a second opinion from another model.
- A project with `remote` needs a deploy job that records a GitHub deployment with its URL
  (`templates/deploy-test.yml`), and egon's GitHub App reads deployments (ADR-006 §2.3).
- Local tests with Docker run autonomously only on the agent's own Docker (ADR-010 §2.12).

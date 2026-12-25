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
`uat`, the URL from GitHub's deployment (§2.1, §2.2, §2.4, §2.8; Boris);
2026-12-11, after an independent review of that draft: the URL checked against the profile, the
secrets of `uat` for `remote` only and replaced in every output, `EGON_INSTANCE`, where `down`
runs, a deployment that came between judged by its URL, the data as the project's (§2.2, §2.7,
§2.8; Boris);
2026-12-11, on a second read: the wildcard of `deploy_url`, base64 inside a longer text, the
grace period of the group and the Bash time limit as numbers (§2.2; Boris);
2026-12-12, for FR 0018: the images of `EGON_SHOTS` under the FR's ID, made and listed as the
agent, and none for `remote` (§2.8; Boris);
2026-12-12, the project's local env files in every clone (§2.2; FR 0021, Boris);
2026-12-14, red CI egon cannot explain or fix is a question to a person, and the CI log in a
brief is read whole and shown by its failures first (§2.7; Boris);
2026-12-16, a red `verify` on the base is tried again on the same commit by itself, three
times at most, and `egon resume --verify-base` starts over (§2.4 no. 1; Boris);
2026-12-18, a fix round continues the build session instead of starting a new one, by a fork,
and a session is counted once (§2.7; Boris; FR 0027);
2026-12-18, the reservation is a commit, and the tests commit is the first after it (§2.4 nos. 1
and 3; ADR-013, FR 0024);
2026-12-19, `EGON_PR_AUTHOR` as the app is its bot's login (§2.1; Boris);
2026-12-22, a red `uat` on the test system holds for its commit until `egon resume <id>`
(§2.2; FR 0039);
2026-12-24, a red `uat` on the test system with the fix rounds used up is a question to a person
(§2.2, §2.7; FR 0038);
2026-12-25, findings of the review with the fix rounds used up are a question to a person, with
the pull request open (§2.2, §2.4 no. 6, §2.6, §2.7; FR 0046)\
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
- Boris (2026-12-11, after the review): a test system holds test data only, nothing that
  matters. Other pull requests may deploy to it too, a person's or Dependabot's. A person can
  always merge by hand. The seed of a test system is the project's matter, for example in a
  bucket of its own, never egon's. Nobody needs to look at the local instance.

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
| `down`       | `local`: clean up after the instance, always, also after errors; idempotent (§2.2)                                | no                       |
| `post_merge` | check after the merge (ADR-006)                                                                                   | no                       |
| `report`     | report after each merged FR from the owner (ADR-003)                                                              | no                       |

- `EGON_PR_AUTHOR` is the login the pull request will carry on GitHub: the person's, or as the
  app `<slug>[bot]`, which the core takes from the app itself (an installation token has no
  user to ask for).
- Every command runs in the FR's worktree with `EGON_FR` and `EGON_WORKTREE`, under the
  time limit `limits.command_minutes`, in an env built anew without access to GitHub, Git
  hosts and cloud logins (ADR-002 2.5): what `verify` runs is code from the FR. `up` is the one
  command without a limit of its own: it lives as long as its cycle (§2.2).
- **Sessions call the commands through `egon exec <name>`;** only this way are environment
  and time limit right.
- The profile names the commands even when an FR has yet to build them. If `verify` is missing
  after the build, that is a finding. **The core never reads commands from an FR.**

### 2.2 Test stages: `test_env`

Changed 2026-12-11 (Boris): a project may have both stages, one after the other; before, it had
one of `local` and `remote`, and the URL came from a command `env_url`, which is gone. Changed
again the same day after an independent review of the draft; what it changed says "review".

`test_env` is `none`, or a list of the stages a project has, in this order:

| `test_env`        | Before the push               | After the push                                         |
| ----------------- | ----------------------------- | ------------------------------------------------------ |
| `none`            | `verify`                      | the CI's checks                                        |
| `[local]`         | `verify`; `up`, `uat`, `down` | the CI's checks                                        |
| `[remote]`        | `verify`                      | the CI's checks; the deployment; `uat` against its URL |
| `[local, remote]` | `verify`; `up`, `uat`, `down` | the CI's checks; the deployment; `uat` against its URL |

**`local`: an instance of the worktree, before the push.** Attended and autonomous alike.

- The core starts `up` in the FR's worktree as a process group of its own and keeps it running;
  `up` need not detach, so `docker compose up --build` and a dev server work alike. An `up` that
  ends with 0 before the instance answers has detached, and the core goes on waiting; one that
  ends with another code is red, with the end of its output.
- It sets `EGON_PORT`, a free port on `127.0.0.1` for the entry point that `uat` opens. Services
  behind it talk inside the instance, in Docker's network, without a port on the host. The
  instance is there for `uat`, not for a person to look at (Boris, 2026-12-11), so loopback is
  enough: `/egon:setup` proposes the mapping `127.0.0.1:${EGON_PORT}:<port>`, because Docker
  publishes a port without a host address on every interface (Docker Docs, "Port publishing and
  mapping", read 2026-12-11). The core does not check where `up` binds.
- It sets `EGON_INSTANCE`, `egon-<project>-<id>`, the name of what the instance starts
  (`docker compose -p "$EGON_INSTANCE"`), so two runs never share it. `<project>` is the name of
  ADR-010 §2.1, attended derived from the repository the same way. The FR's ID alone is not
  enough (review): it is unique in a repository, while one Docker serves every project of a Mac
  (ADR-010 §2.12) or of a person, and two projects' FR 0014 would be one Compose project.
- The core waits until `http://127.0.0.1:$EGON_PORT` answers with a status below 500, within
  `limits.command_minutes`; a 5xx is a proxy whose backend is still starting. Then it runs `uat`
  with `EGON_ENV_URL` set to that URL, under the same limit, counted anew. `up` lives through
  both and has no limit of its own (§2.1).
- Then it ends the process group (TERM, after 10 seconds KILL) and runs `down`, always:
  after a red `uat`, an error, a time limit and a stop too (ADR-005).
- **`down` is idempotent, and the core runs it wherever an instance may be left** (review):
  after every cycle; at the start of a run, for an FR that is open (a crash or a power cut
  leaves `up` and its containers); after every session of a project with `local` (Claude Code
  may have stopped a session's `egon exec uat` halfway); before `finish` and `block` remove the
  worktree (ADR-005). A red `down` is a notice and never a fix round; the result of `uat`
  stands. Open: a worktree that is gone, after a crash in the middle of `finish`, leaves `down`
  nowhere to run, and its instance stays; the nightly prune (ADR-010 §2.12) leaves running
  containers alone, so nothing removes it yet.
- On SIGINT and SIGTERM the core ends the group and runs `down` with a limit of 60 seconds
  before it ends itself. Under launchd the LaunchDaemon has an `ExitTimeOut` above that
  (ADR-010 §2.6); what a KILL leaves, the next start's `down` removes.
- The instance is built from the worktree, without a registry login (Boris, 2026-12-11): base
  images come from public registries. An image only a login reaches is not pulled locally; what
  needs one belongs to the remote stage. The same holds for data (§2.8).
- **The project's local env files** (Boris, 2026-12-12, FR 0021): a clone has no `.env`, which
  git ignores, so a project whose local setup reads one never came up under egon. `local_env`
  in the profile names such files. They hold development values every developer of the project
  has a copy of, and sessions may read them. The core copies them into each clone before a
  session, `setup` and the cycle: attended from the person's checkout, anew each time;
  autonomous from `<root>/env/`, where `egon host env` puts a copy the agent's group reads. A
  file must be ignored by git in the clone, so it never lands in a commit, and every name in it
  passes the check of `env_pass`, with `env_allow` (ADR-002 §2.5); else the run refuses and
  `doctor` names the line. The secrets of a test system stay with `remote` (`uat_secrets`).
- A session runs the same cycle through `egon exec uat`: `up`, wait, `uat`, `down`, each time
  against its current worktree. A session never starts `up` on its own: `egon exec up` and
  `egon exec down` are refused, and so is `egon exec uat` in a project without `local`, which
  has no instance before the push.
- A cycle with an image build takes longer than Claude Code lets a Bash command run: two minutes
  by default, ten at most, and with background tasks off, as the core sets it (ADR-002 §2.5), a
  command that reaches its limit is stopped (Claude Code Docs, "Tools reference", read
  2026-12-11). So with `local` the core gives every session `BASH_MAX_TIMEOUT_MS` for a whole
  cycle: twice `limits.command_minutes` for the wait and `uat`, and five minutes more for the end
  of the group and `down`. The skill `build` passes that as the timeout of `egon exec uat`
  (review; checked live 2026-12-11, CLAUDE.md). That rule lives in a prompt on purpose: it
  protects nothing, and a cycle Claude Code stops all the same is cleaned up by the `down` after
  the session. That `down` is the one that counts: at its limit Claude Code ends the command's
  whole tree about a second after TERM, so `egon exec uat` has no time for a `down` of its own.
  `BASH_DEFAULT_TIMEOUT_MS` stays as it is, or any hanging command could run that long.
- Docker attended is the person's own: the session runs as them anyway (ADR-002 §2.5, H1). But
  profile commands and sessions run with egon's own `DOCKER_CONFIG` (ADR-002 §2.5), where the
  person's Docker context is missing: the Docker CLI takes its socket from the current context
  and otherwise tries `/var/run/docker.sock`, which Docker Desktop makes only as an option, and
  Colima's socket lies in the home (their docs, read 2026-12-11). So the core reads the endpoint
  of the person's current context once, in the person's own environment, and passes it as
  `DOCKER_HOST`; egon's `config.json` names the folders of the CLI plugins, or `docker compose`
  is not found (review; checked live 2026-12-11 with Colima, CLAUDE.md). The core sets
  `DOCKER_HOST` whenever the context has an endpoint: a Mac's default socket may lead to another
  Docker than the person's.
- Autonomous, the agent needs a Docker of its own that reaches none of the Mac's files
  (ADR-010 §2.12), and gets its `DOCKER_HOST` from there.
- An egon in a container (not built, ADR-002) refuses `local`; that is a rule of the design.

**`remote`: the test system the CI/CD deploys to, after the push.**

- The CI/CD deploys; egon never triggers a deployment. The deploy job references a GitHub
  environment with its URL (`environment: { name, url }`). GitHub Actions then records a
  deployment, and its deployment statuses carry the state and `environment_url` (GitHub Docs,
  "Workflow syntax for GitHub Actions", `jobs.<job_id>.environment`, and "Managing environments
  for deployment", read 2026-12-11). A job whose environment says `deployment: false` records
  none. A deploy outside Actions records the same through the REST API.
- `templates/deploy-test.yml` is the skeleton of such a job: the environment, its URL from the
  deploy step, `concurrency` per pull request. The deploy itself is the project's: nothing
  project-specific goes into egon. `/egon:setup` shows the skeleton, and a person puts it into
  the workflow; egon never writes `.github/`. The skeleton says in comments what the docs hold
  for such a job: an environment with a rule for branches must allow `refs/pull/*/merge`, the
  ref of a run on `pull_request` (GitHub Docs, "Deployments and environments"); and every pull
  request of an FR must deploy, so no filter by paths.
- **The deploy job runs code of the FR with the secrets of the test environment** (review;
  accepted by Boris, 2026-12-11). A workflow on `pull_request` runs in the context of the PR's
  merge commit, before a person has seen the branch: its scripts, package hooks and Dockerfiles
  run in the job that holds the deploy token. It is the one place where code a session wrote
  has a cloud login. So the token of the test environment reaches the test system only: never
  production, never one token for both. The skeleton shows the stricter form as an option, a
  build job without the environment and a deploy job with it. The workflows themselves stay
  under CODEOWNERS (ADR-006 §2.2) and outside an FR's `touches` unless it names them.
- The profile names the environment, `deploy_environment` (default `test`). After the push the
  CI's checks come first: a red check is a fix round as always, and a failed deploy job is one.
  Once they are complete, the core looks in the environment for the newest deployment of the
  PR's commit and waits, within `limits.deploy_minutes`, until its latest status is `success`.
- **The URL is checked before anything goes to it** (review). The profile says where a test
  system may be, `deploy_url`, a list of origins: `https` only, no path, as in
  `https://test.example.com` or `https://pr-*.test.example.com`; with `remote` it is required.
  `*` stands for characters within one label, never a dot. A label of `*` alone needs three fixed
  labels after it (`https://*.test.example.com`), one with a fixed part two
  (`https://pr-*.example.com`): `https://*.example.com` would match `https://www.example.com`,
  and `https://*.vercel.app` every host of a shared suffix (Boris, 2026-12-11). A deployment
  whose `environment_url` has another origin is `Failed`, and `uat` does not run. The URL comes
  out of the deploy step, which code of the branch can steer, by intent or by a fallback gone
  wrong; `uat` writes, and it must never run against production or someone else's host
  (ADR-006 §2.7).
- The core then waits until the URL answers with a status below 500, as it does locally. A test
  system that does not answer is `Failed`, not a fix round: the FR cannot fix it.
- Then it runs `uat` with `EGON_ENV_URL` set to the URL. One test system for every pull request
  or one instance per pull request: the URL is in the deployment, and the core needs to know
  neither.
- Checked live in the sandbox on 2026-12-11 (CLAUDE.md): the deployment of a job on
  `pull_request` carries the PR's head commit, not GitHub's merge commit (the docs say only that
  `GITHUB_SHA` is the merge commit), so the core looks for it by the head. A new commit of the
  same pull request sets its earlier deployment `inactive`; another pull request's, with
  another URL, does not.
- **A deployment that came between** (changed after the review). Other pull requests deploy to
  the test system too, a person's or Dependabot's (Boris, 2026-12-11). After `uat` the core
  reads the environment's deployments again. A newer one of another commit with the same
  `environment_url` has taken the instance: the result does not count, and the FR is `Failed`,
  naming that deployment and the way on. A person runs the deploy job again
  (`gh run rerun <run> --failed`; egon never does, ADR-006 §2.7), then `egon resume <id>`, and
  the core takes the newest deployment of the commit. Its own deployment `inactive` before
  `uat` counts the same. A newer deployment with another URL is another instance and changes
  nothing: with one instance per pull request they all share the environment's name, and a
  first draft that compared commits only would have failed every FR beside another open pull
  request.
- A deployment outside Actions with the state `failure` or `error` counts like a red check: a
  fix round (§2.7). No deployment of the commit, or none with a URL, within the limit:
  `Failed`; that is the CI's matter, not the FR's.
- The core writes the result as a comment on the PR, as it does the review's: green or red, the
  URL, the commit, the end of the log. Red: a fix round, and with the fix rounds used up a
  question to a person (§2.7). Green: the merge gate goes on (ADR-006).
- **The result is kept for its commit** (FR 0039). egon never runs `uat` a second time for a
  commit by itself; a new head, from a fix round or a catch-up, has a deployment and a `uat` of
  its own. A fix round that commits nothing (the code is fine, the test system was not) leaves
  the head as it was: the FR is then `Failed`, before the merge gate, naming the URL, the commit
  and `egon resume <id>`. A red result holds until a person has it forgotten, with
  `egon resume <id>` or by answering the core's question with running `uat` again (§2.7): the
  stage then takes the commit's newest deployment, checks it as above, runs `uat` and writes a
  new comment. A green result is never forgotten. With the fix rounds used up, a red `uat` is
  that question, neither stop condition 7 nor `Failed`. A commit pushed with open findings of its
  review, to ask a person about them (§2.7), gets no stage, also where the CI/CD deployed it.
- **Only a code PR waits for it, and only egon's merge** (review; Boris, 2026-12-11). A blocking
  PR and a PR with egon's own FRs have nothing to test. A person can always merge by hand: the
  test system may be down, or `uat` wrong. The core then goes on with `post_merge` and `finish`
  as after any merge by hand (ADR-002 §2.3 no. 7). The result is a comment, not a commit
  status, so the app writes none.

**Secrets for `uat`** (Boris, 2026-12-11: egon logs in to the test system; changed the same day
after the review). The profile names them, `uat_secrets`, names of environment variables;
`validate` refuses a name that overrides a value of the core or brings back a credential, as it
does for `env_pass` (ADR-003). Their values are stored with `egon secret uat <NAME>`, attended
in the Keychain, autonomous as files of the core user like its other secrets
(`egon host secret uat <NAME>`, ADR-010 §2.3). A value has at least eight characters.

- **Only the core reads them, and only for `uat` of the stage `remote`:** it puts them into the
  env of that one command. No session gets them, and no other command. Locally the instance
  comes from the worktree with the accounts its seed makes, which are no secret. Autonomous, the
  command runs through sudo, where nobody but root reads its environment (ADR-010 §2.5). A
  first draft gave them to `uat` in both stages and let the agent read their files.
- `uat` itself is code of the FR with a network: what it gets, a session that wrote it can send
  anywhere. So these are accounts of a test system with test data only, never of production
  (Boris, 2026-12-11).
- **Replaced by their names** (review). In everything the core takes from `uat` (the log, a
  brief, a notice, the comment on the PR) it replaces every value by `[<NAME>]`, in its plain,
  URL-encoded and base64 form, at the one place where it reads the output, as
  `core/wrap/http.ts` does for the Telegram token. Base64 also inside a longer text: a Basic
  auth header holds `base64("user:password")`, and the value's code there depends on its offset,
  so the core replaces the stable middle of its code for each of the three offsets (Boris,
  2026-12-11). The line stays readable:
  `fill('[TEST_PASSWORD]')`. No model summarizes or anonymizes test output (Boris, 2026-12-11):
  it would read text the FR's code wrote, together with the secret, and a rule would live in a
  prompt. What the replacement does not catch, a hash or a screenshot, is why only test
  accounts qualify.
- The accounts must exist in the test system: its seed is the project's (§2.8), and the deploy
  job takes the same values from GitHub's secrets. Two places; `/egon:setup` says so.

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

1. `reserve`: a commit that names the instance, and branch `fr/<id>` at it on `origin`, through
   the API (ADR-002, ADR-013 §2.4). Before the first build,
   `verify` runs on the base; a green result holds for its base commit. Red is a state of
   the queue with a notice, not a `Failed` FR: no FR starts and no session starts, and a new
   base commit is checked again on its own (Boris, 2026-12-01; ADR-002 §2.3 no. 8). This way
   a red `main` does not reach the FR as a finding.

   A red result is tried again on the same commit by itself (Boris, 2026-12-16): three tries
   at most, the second two minutes after the first began, the third 30 minutes after the
   second; a run that starts in between tries when the pause is over. A run that watches
   says once that it tries again by itself, without how the try ended, so that the notice
   stays the same from try to try, and once more when the third try is red; a run that ends
   says that the next run tries again. After the third try the commit stays red until the
   base has a new commit. Every try is in the event log with its number and in the commit's
   log; `egon status` names the try and when the next one is due. `egon resume --verify-base`
   forgets the red result, so that the next run starts over with the first try: a person's
   command, for a cause on the machine that lasted longer than the tries; the core never
   calls it, and a session is refused. Live in a client project on 2026-12-15: after a merge
   by egon, one test timed out on a Mac under load, CI was green for the same commit, and the
   queue stood until a person brought a new commit to the base.
2. Session `build`: first the tests of the scenarios of `## Requirements` (ADR-011 §2.2; of
   `## Test requirements` in the earlier form), committed alone with type `test`; then the
   code, keeping to `## Approach` where the FR has one. It never pushes. Its summary says how
   it built the FR, and the core puts it into the PR description (ADR-011 §2.4).
3. Core: `verify`, `scope`, `weakening`. Whether `verify` is green, the core determines
   itself: command, exit code, commit, clean working tree. `tests_commit` is the branch's
   first commit after the reservation; the core checks that it carries the type `test`. With `local` in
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
   title's form and passes it as an argument; a title that is no Conventional Commit header, or
   holds a CI skip marker, counts as a red `pr`. Findings left with the fix rounds used up: the core
   runs `pr` and `publish` for the reviewed commit in the same way and asks a person (§2.7).
   `publish` takes no other commit without a clean review.
7. CI; with `remote` in `test_env` also the deployment and `uat` against its URL, the result
   as a comment on the PR (§2.2). Red: fix round.
8. Core: `merge-gate`, `merge`, `post_merge`, `finish` (ADR-005, ADR-006).

This resolves the contradiction in the client project: **the review belongs to the PR and its
result is there; it is run locally, before the first push.** A commit whose review is not clean is
pushed only for the question about its findings (§2.7). The CI in the repository runs only
the deterministic gates, without secrets and without a model. With `remote` in `test_env` the
deploy job is the exception: it holds the secrets of the test environment (§2.2).

**The CI does not run beside the review** (Boris, 2026-12-19). Asked for speed: push after the
local checks and open the pull request as a draft, so that the CI runs while the review does. It
is not built. Measured in the event log of a public project of the owner's (eight pushes, 2 to
6 December 2026, Opus): from the push to a green CI 1.1 to 1.7 minutes, of which up to 30
seconds are the core's own interval of asking, beside a last review of 0.7 to 6.5 minutes and a
median of 21 minutes per FR. The gain would be about a minute per FR. Against it: code would be
on GitHub before the review has seen it, a secret the review finds included; the CI would run in
every fix round; with `remote` in `test_env`, code nobody reviewed would be deployed; draft pull
requests exist on GitHub Free only in public repositories (github.com/pricing, read 2026-12-18);
and the core would get a second way through push, gate and merge. Not measured: a project whose
CI takes as long as a review.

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

What cannot be fixed within the FR is not a level but a stop with its number (ADR-005). With
`fix` findings left after `limits.fix_rounds` rounds, the core asks a person before it determines
stop condition 7 (§2.7; FR 0046). The schema allows no other level; if one comes anyway, the
status is invalid and the run `Failed`. The core also checks the review's word `clean` against the
same status: clean with a `fix` finding or an unjustified weakening, or not clean without either,
is an invalid status as well, and no fix round starts from it.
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

- Findings from review, `verify`, `pr`, `uat` and red CI go back to the build session: a fix
  round continues it (Boris, 2026-12-18; built with FR 0027). Until then every fix round started
  a new build session, which read the repository again before it could fix a line.
  - **By a fork.** The core starts the round's session with `--resume <the FR's last build
    session that ended with done>`, `--fork-session` and a new `--session-id`: it knows what
    that session knew and has an ID, a record, a log and a cost of its own, so "is this round
    built" stays a question of the round's own session. The prompt is the fixed command
    `/egon:build <id>`, as for a new session: the skill is read again and reads the round's
    brief. A conflict round is a fix round.
  - Model, effort, permission mode, settings, plugin dir and isolation are passed again, as on
    every resume (ADR-002 §2.5): a fork keeps none of them by itself.
  - A new session, as before, where there is none to continue: no build session of the FR ended
    with `done`, or the continued session of this round ended without a status (the transcript
    is gone, `claude` refuses it). That failure is the round's first (ADR-005 §2.3), the next
    attempt is a new session, and the event `build-continue-failed` says so.
  - The review stays a fresh session and sees nothing of the builder's conversation (ADR-002
    §2.1). The brief binds the builder as before. A builder that remembers why it built
    something may hold on to it against a finding; the build skill says a finding is judged
    against the FR, and the review of the fix checks it.
  - **A session is counted once.** Claude Code's totals of a run (`modelUsage`,
    `total_cost_usd`) run on over the session's whole history, its earlier runs and, for a
    fork, its parent's. A record's tokens and cost are the difference to the last total known:
    its own, or what it inherited when it continued another. Until FR 0027 the core added every
    run's total, so a session resumed after a question counted its first run twice.
  - The reason: in the event log of a project (six FRs, 2026-12-02 to 2026-12-06, Opus at
    `high`), fix rounds took 30 % of the time from the start to `post_merge`, the first build
    22 %, the first review 24 %, the wait for CI and the merge 22 %, the core and its own
    checks 1 %.
  - To measure in the sandbox before and after: the time and cost of a fix round. A long review
    may outlast the prompt cache, and the round then reads its whole history again.
- After a fix round the core decides how the review runs again (Boris, 2026-12-03):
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
- At most `limits.fix_rounds` rounds per FR (default 2), counted in the run state, and those a
  person granted (below). After that, the stop condition "fix loop exhausted", unless findings of
  the review, red CI or a red `uat` on the test system are what is left: those are a question
  first. Findings come first of the three: for a commit whose review has open findings, the core
  looks neither at the CI's checks nor at the test system.
- **Findings of the review with the fix rounds used up are a question** (FR 0046). Until then they
  were stop 7 at once. In a client project the review after round 2 of 2 left one `fix` finding,
  with evidence for every requirement and a test for every scenario, and the person's ways were
  an hour of sessions for the same FR anew, or a change in the run state by hand (2026-12-22).
  - **First the core publishes the reviewed commit**, as after a clean review: `pr`, the push, the
    PR with the review's title and egon's description, the review as a comment. The reason: a
    finding is a session's text about the code, and nothing of it goes over a channel (ADR-008
    §2.2), so the PR is where a person reads it. A second comment says that egon asks and why; one
    GitHub refuses holds the question up as little as for a red `uat`. A red `pr`: nothing is
    pushed, nobody is asked, stop 7 with the findings and how `pr` ended.
  - **The question** names how many findings are left (`fix`, and weakened tests that are not
    justified), after how many fix rounds, and the commit. Its context names the PR as their
    place and says that it stays open until the answer, that egon does not merge it with open
    findings, that a person who accepts them merges it, and that a reply in words is a hint.
  - **One more fix round**, granted and counted as for red CI, with the findings in the brief, the
    `polish` ones too; a reply in words is such a round with the reply as a hint. Clean after it,
    the FR goes on as after every clean review. With findings left again, also where the round
    committed nothing, the core publishes and asks again.
  - **Block**: stop condition 7, the evidence with the number of rounds and each open finding
    with its source and place. No answer within `limits.answer_hours`: stop condition 11, with
    the same lines. An answer holds until it is carried out, as for a red `uat`.
  - **Nothing else runs on that PR** while the question is open: no wait for its checks, no log, no
    round for a red one, no stage `remote`, no merge gate. What the push starts by itself runs
    all the same: the CI at GitHub, and with `remote` the project's CI/CD deploys a commit whose
    review has open findings to the test system. egon reads neither.
  - **No answer accepts the findings.** The merge gate wants a clean review of exactly the head
    (ADR-006 §2.1), and a button in a channel is no way around it. A person who accepts them
    merges the PR by hand; the question then ends, and the run goes on with `post_merge` and
    `finish` (ADR-008 §2.1).

  An FR built in conversation has no limit of rounds and is never asked (ADR-012 §2.6). What else
  needs a round when none is left stays stop 7: a finding of the core's checks, a red `pr`, a
  conflict.
- **Red CI egon cannot explain or fix is a question** (Boris, 2026-12-14). In a client project two
  FRs were blocked by a red check no test failed in (an unhandled error between the tests,
  fixed in the project later): one by stop 7 five minutes after the result, with nothing but the
  check's title as evidence; the other after a fix round whose brief had no log, where the build
  session guessed at GitHub Actions and reported stop 4. The core asks over the channels
  (ADR-008 §2.1), and the PR stays open, when:
  - the log of a red GitHub Actions job could not be read: a round would work blind;
  - the fix rounds are used up and red CI is what is left;
  - a round for red CI alone ended without a commit, with `done` or with a stop: the session
    could not make it fail or saw nothing to fix (the build skill says to end so, never with a
    guess about the CI). Its summary or its stop goes into the question.

  The question names the checks, the commit and the run's link; the log's lines (as in the
  brief), the session's words and why egon asks go into a comment on the PR, since no log
  leaves the machine over a channel (ADR-008 §2.2). Its options:
  - **Re-run**, only for jobs of GitHub Actions: the person re-runs the failed jobs on GitHub, and
    the core waits for the checks of the same commit, the old check runs counting as not run
    until GitHub has a new attempt (a new ID under the same name). Green goes on, red is judged
    anew. No new attempt within `limits.ci_minutes`: `Failed`, and `egon resume` waits again.
    egon never re-runs a job itself (ADR-006 §2.7): its app has `actions: read`, and
    `actions: write` would also let it start any workflow, deploy and release included.
  - **One more fix round**, also beyond `limits.fix_rounds`: the person grants it, counted as
    `granted`. A reply in words instead of a button is such a round with the reply as a quoted
    hint in the brief.
  - **Block**: stop condition 12, with the checks, their links and last lines as evidence, and
    the session's stop when it reported one.
  - No answer within `limits.answer_hours`: stop condition 11, with the same evidence.

  A red check with a log that could be read goes to a fix round as before, also when `verify`
  was green on the same commit; the brief says so. A real CI-only failure (a linter, another
  Node version) is the session's to fix.
- **A red `uat` on the test system with the fix rounds used up is a question too** (FR 0038).
  Until then it was stop 7 at once, with how `uat` ended as all its evidence: a test system that
  was down for one run blocked an FR whose code was fine. The core asks over the channels, and
  the PR stays open. The question names the URL, the commit and the number of fix rounds, its
  context the PR; the output's lines are in the comment with the result (§2.2), a second comment
  says that egon asks and why, and no line of the output goes over a channel (ADR-008 §2.2). A
  comment GitHub refuses holds the question up as little as the answer: egon writes it later. An
  answer holds until it is carried out, by the next run where one broke on the way. Its options:
  - **Run `uat` again:** the red result is forgotten, and the stage runs anew for the same commit
    (§2.2), against its newest deployment. The earlier comment stays. Green goes on to the merge,
    red is judged anew: with no round left, the core asks again. This is egon's own step, unlike
    the re-run of a CI job. egon never takes it without a person.
  - **One more fix round**, granted and counted as for red CI, with how `uat` ended, the URL and
    the output's lines in the brief; a reply in words is such a round with the reply as a hint.
  - **Block**: stop condition 12. The evidence names the fix rounds, the commit, the URL, the
    deployment, how `uat` ended and the PR whose comment holds the output, and no line of it.
  - No answer within `limits.answer_hours`: stop condition 11, with the same evidence.

  An FR built in conversation has no limit of rounds and is never asked (ADR-012 §2.6). A round
  that ends without a commit stays `Failed` (§2.2); a failed deployment and a red `uat` of the
  stage `local` with the rounds used up stay stop 7.
- **Never in the fix loop:** anything that is a general stop condition or one named in the FR.
  Whether a red command is a stop condition is decided by the session that sees it, and it
  reports it with number and evidence. The core never decides it itself.
- **Against prompt injection:**
  - The brief is a file in the run state. As its prompt, the session gets only the fixed
    command with the FR's number.
  - From the CI, the brief holds: the check's name and result, the link, and at most 200 lines
    of the job's log, marked as a quote: the places that look like the failure first, each with
    a few lines around it, then the end, where runners print their summary. The end alone was
    not enough: an unhandled error stood in the middle of a log whose end said only "1 error"
    (2026-12-14). Escape sequences and control characters are removed. A log the core could
    not read is named so, with gh's or GitHub's reason, never as an empty output: since gh
    2.97.0 `gh api` keeps a raw body with escape sequences back unless asked
    (`--allow-escape-sequences`), and "(no output)" made a session take an unread log for
    an empty one.
  - From `uat` and from a deployment, the same: at most the last 200 lines of the output, a
    deployment status's description and log URL, each marked as a quote, with the secrets of
    `uat` replaced by their names (§2.2).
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
- `uat` is one command for both stages; `EGON_ENV_URL` differs, and only the remote one gets the
  secrets of `uat` (§2.2).
- **The data is the project's** (Boris, 2026-12-11). egon brings no seed and knows none.
  Locally, `up` seeds the instance from the worktree, small enough for the scenarios: a profile
  command has no cloud login (ADR-002 §2.5) and reads no private bucket. What needs much data,
  a filled database or a vector index, belongs to the stage `remote`: the project's CI/CD
  brings the seed, for example from a bucket of the project, and keeps a shared test system
  seeded instead of seeding it with every deployment.
- On a shared test system the data stays from one pull request to the next: `uat` expects no
  empty system and makes what it needs under a name with `EGON_FR`.
- With a design (ADR-007 §2.4), `uat` also saves a screenshot of every screen the design names
  into `EGON_SHOTS`, as `<id>/<screen>.<width>x<height>.<theme>.png`: the FR's ID, then the
  name its image has in `screens/<id>/`, per viewport and theme. Only the tests know how to
  reach a screen's state; the review puts these images beside the design's. The ID keeps the
  screens of different FRs apart (Boris, 2026-12-12): `uat` runs the whole suite, so the tests
  of earlier FRs save theirs too, and two FRs may each have a screen `empty`. The folder lies
  where the agent writes, in the git directory of the FR's working copy (ADR-010 §2.4), one per
  fix round, never in the core's run state, and the review session reads the images there. The
  core makes and empties it as the agent and looks at names only, as the agent too: plain
  files, no link followed; it never copies or opens one as itself (review): a link to a secret
  of the core, copied into the run state, would be the agent's to read. A brief names the
  images the design expects, never the names the core found. `uat` of the stage `remote` gets
  no `EGON_SHOTS`, and the tests save nothing without it.

## 3. Consequences

- A project is as autonomously testable as its commands are. What `verify` does not check,
  only the review still checks.
- The cost per FR: one build session, resumed for every fix round, and one review session per
  round, plus `pick` when there is something to choose. The review of a fix round is a
  follow-up unless 2.7 asks for the full one. Measured in the `metrics` block (ADR-003).
- Checked in the sandbox run (2026-12-01, Claude Code 2.1.333): `/code-review` and
  `/security-review` run in `claude -p` from the skill `review`, through the `Skill` tool;
  `/code-review` with `high fr/<id>` as a forked run.
- Open: whether the review also needs a second opinion from another model.
- A project with `remote` needs a deploy job that records a GitHub deployment with its URL
  (`templates/deploy-test.yml`), `deploy_url` in its profile, a deploy token that reaches the
  test system only, a seed of its own with the accounts of `uat_secrets`, and egon's GitHub App
  reads deployments (ADR-006 §2.3).
- Local tests with Docker run autonomously only on the agent's own Docker (ADR-010 §2.12).
- Checked live on 2026-12-11 (§2.2, CLAUDE.md): the commit of a deployment on `pull_request`
  and `inactive` (FR 0015); the Bash time limit of a session and Docker's endpoint and plugins
  under egon's own `DOCKER_CONFIG` (FR 0014).
- Open: an instance whose worktree is gone (§2.2).

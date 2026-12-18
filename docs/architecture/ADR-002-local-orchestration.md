# ADR-002: Orchestration: the core drives, sessions judge

**Status:** Accepted\
**Date:** 2026-11-30\
**Updated:** 2026-12-01, after the concept review;
2026-12-01, decisions for the start of phase 1 (`docs/whats-next.md`);
2026-12-01, isolation of the sessions and an env without GitHub access after the live probes
(`test/live/probes.ts`);
2026-12-01, the name `egon` (2.6);
2026-12-02, `run` watches instead of ending when there is nothing to do (2.3 no. 6);
2026-12-11, Docker for the test stage `local` (2.5, 4; ADR-004 §2.2, ADR-010 §2.12);
2026-12-12, names the profile allows by name (`env_allow`) and the project's local env files
(2.5; ADR-004 §2.2; Boris);
2026-12-13, Bun's registry names and its global configuration (2.5; FR 0022; Boris);
2026-12-18, the reservation is a commit that names its instance, and serial holds per instance
(2.3 nos. 1, 2 and 5; ADR-013, FR 0024; Boris)\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon\
**Origin:** adapted from the ADRs of an earlier project; experience from
`claude-fr-workflow` 0.8

## 1. Context

The ADR of the earlier project leaves two variants open: A, a rule-based TypeScript
controller, and B, an always-available cloud orchestrator agent. Both variants agree that
binding rules are enforced independently of the agent. Eight points are open (platform,
Claude integration, environment, persistence, guardrails, approvals, parallelism,
deployment).

Decided since:

- egon runs locally (Boris).
- Only Claude Code, on the subscription login.
- `claude-fr-workflow` 0.8 has a driver loop that works but depends on issues and the board.
  Worth keeping from it: the driver is not a judge, the merge gate, the bounded fix loop,
  `notify_command`.
- The concept review (2026-12-01) showed: a driver as a Claude session sits at the step with
  the most rights, is the only part without tests, uses up quota while it waits, and needs an
  exception from the auto mode classifier.

## 2. Decision

**The code drives, the model judges.** A hybrid of A and B, local first:

- **Driver: the core**, `egon run`, a loop in TypeScript without a model. It takes the next
  FR, starts sessions with fixed commands, waits for them, runs the core's checks, pushes,
  opens the PR, waits for CI, merges through the merge gate and reports. Anything unexpected
  is `Failed` and is reported. A human or launchd starts it; the skill `/egon:run` only shows
  how.
- **Judgment: three sessions**, each a `claude -p` child process of the core with a fixed
  command: `pick` (which FR, when several are possible, with a reason for the PR description;
  the core accepts the choice only if it is on its list), `build` and `review`. Every session
  ends with a structured status (`--json-schema`): done, question or stop. The core passes
  questions to the human over channels and resumes the session with the answer (ADR-008).
- **Guardrails: in the core.** Start conditions, reservation, allowed transitions, counters,
  scope, merge gate, run state. What the core refuses does not happen.
- **Sessions have no own way to GitHub.** The core starts every session with deny rules for
  `gh`, `git push`, `git tag` and `git remote` (`--settings`, in the documented form
  `Bash(gh *)`); deny rules apply in every mode and win over any allow. Push, PR, comment and
  merge are commands of the core.
- **Enforcement on GitHub:** branch protection or a ruleset on `main`, required checks,
  CODEOWNERS (ADR-006).

### 2.1 Roles

The four roles from the earlier project's ADR:

| Role     | Who                                                     | When                                         |
| -------- | ------------------------------------------------------- | -------------------------------------------- |
| Planner  | the conversation of a human with Claude; in egon `pick` | before `ready/`; `pick` when choosing the FR |
| Designer | `/egon:design`, with a person (ADR-007)                 | Plan, before `ready/`                        |
| Builder  | session `build`: tests first, then code                 | Build, and every fix round                   |
| Reviewer | session `review`: fresh, without the builder's context  | Review, after every build                    |

Independent means: the reviewer sees the FR, the diff and the check results, not the
builder's conversation.

### 2.2 The open points of the earlier project's ADR

| Point              | Answer                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| Platform           | attended: the dev machine; autonomous: a dedicated Mac mini (section 2.5)                           |
| Claude integration | sessions as `claude -p` child processes of the core, `--output-format json`, `--resume` for answers |
| Environment        | one git worktree per FR under `.egon/worktrees/`; test environment under ADR-004                    |
| Persistence        | git (folders, branches, PRs) and the run state under `<git common dir>/egon/` (ADR-001)             |
| Guardrails         | the core, the rules of `main` on GitHub, deny rules for sessions, a dedicated macOS user (2.5)      |
| Approvals          | ADR-006: CODEOWNERS for guardrail paths, otherwise none                                             |
| Parallelism        | section 2.3                                                                                         |
| Deployment         | not egon's matter (ADR-001)                                                                         |

### 2.3 Queue and parallelism

Decided by Boris for the first client project, here in general form:

1. **Serial first.** As long as an FR has a branch `fr/<id>` (Running, Waiting…, Failed),
   egon takes no other. An FR that waits, also for an answer over a channel, holds up the
   queue and is reported. This holds per instance (ADR-013 §2.6): an FR another instance
   reserved is never driven here and does not hold this instance's queue.
2. **Reservation.** The core creates a commit through the API that names its instance
   (`POST /git/commits`: the base commit as its parent, the base's tree), and `fr/<id>` at it
   (`POST /git/refs`; ADR-013 §2.4). Only the response 201 of the ref is a reservation;
   anything else means: already taken. An FR is reserved as long as `fr/<id>` exists on
   `origin`; before every push the core checks that the branch still contains its own
   reservation.
3. **Eligible** FRs are only those in `ready/` whose `depends_on` are all in `done/`.
4. **Catching up** means: merging the base into the branch, never a rebase (ADR-006).
5. **Later, phase 4:** build in parallel, merge serially; a wave contains only FRs whose
   `touches` do not overlap. Several instances of egon on one repository, each serial in
   itself: ADR-013.
6. **End of a run** (Boris, 2026-12-01; watching 2026-12-02): `run` works through FR after FR.
   Where nothing is eligible, an FR waits for an approval or a merge, the base is red or a PR
   was closed, it **watches**: it says so once, looks at GitHub again every two minutes, and goes
   on by itself when something changed (a new FR in `ready/`, a merge, an approval, a new base
   commit). It ends with a notice on a halt, on `Failed` and on a refusal, and with Ctrl-C.
   Watching is the default; `watch: false` in `egon.local.md` or `egon run --once` ends the run
   where it would wait, as before. On a question it does not end but waits for the answer
   (ADR-008). While it watches, the local page says why and when it looks next. `run` holds the lock as long
   as it runs, also during a session, and checks after every session that the lock is still
   its own. A lock whose process is no longer alive is taken over with a notice.
7. **Restart** (Boris, 2026-12-01): `run` always begins with a reconciliation: first `fetch`,
   then the open FR before any new choice. The source of truth is, in this order, GitHub, git,
   run state; the run state only for the four values from ADR-001. Every step first checks
   whether it has already happened (pushed, PR exists, merged). An interrupted build session
   is resumed with a fixed text (`--resume`, its session ID); review and pick start anew.
   Cases: approval given: the gate again, catch up if needed, then merge. Merged by hand:
   `post_merge` and `finish`. Someone else's push to the branch: checks and review anew, the
   fix counter stays. PR closed without a merge: report, do nothing. Halt: refuse until
   `egon resume`. `Failed`: refuse until `egon resume <id>`.
8. **`verify` on the base** is a state of the queue, bound to the base commit (ADR-004 2.4):
   red means no FR starts; a new base commit checks again on its own, without `resume`. A red
   result is tried again on the same commit by itself, three times at most (ADR-004 2.4,
   2026-12-16).

### 2.4 Reporting

Over channels under ADR-008: notices (`notify`) and questions (`ask`). In addition
`/egon:status` and the view of the channel `local`. After every merged FR of the owner, the
project's `report` runs, if set (ADR-003).

### 2.5 Operation modes, identity and what is enforced where

Decided by Boris (2026-11-30): native first, Docker later.

| Operation mode | Where                                 | Repository                                         | GitHub identity (ADR-006)                         | Claude login                                                                  |
| -------------- | ------------------------------------- | -------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------- |
| attended       | the user's dev machine                | their checkout, worktrees under `.egon/worktrees/` | the user's login, or the app with `identity: app` | token from `claude setup-token` in the Keychain (required)                    |
| autonomous     | Mac mini, dedicated macOS user `egon` | own clone; GitHub is the meeting point             | always the GitHub App                             | token from `claude setup-token` in the Keychain of the user `egon` (required) |

**What is enforced where:**

| Layer                                       | Holds                                                                                                                                                          | Does not hold                                                                                                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub, rules of `main`                     | everything that comes through a token without bypass                                                                                                           | commands with the login of an owner with bypass                                                                                               |
| Core                                        | mistakes, shortcuts, consequences of prompt injection                                                                                                          | a session that reaches GitHub past it                                                                                                         |
| Net 1: deny rules                           | the direct way (`gh …`, also with the full path, `git push …`)                                                                                                 | detours; the patterns match the start of the command (`git -C <dir> push`, `bash -c '…'` are not matched)                                     |
| Net 2: auto mode classifier                 | much, by judgment                                                                                                                                              | nothing reliably: a net, not a gate                                                                                                           |
| Net 3: env of sessions and profile commands | `gh` login, git credential helper (`osxkeychain`), SSH agent and SSH keys for `git`, logins for `kubectl`, `gcloud` and AWS, also through the detours of net 1 | a session that gets around the nets on purpose: reads the Keychain, calls `ssh` directly (`UseKeychain` in `~/.ssh/config`) or resets the env |
| dedicated macOS user                        | access to the owner's login and keys                                                                                                                           |                                                                                                                                               |

- **Attended:** `merge: auto` may apply here too (Boris, 2026-12-01). The gate is the check
  results; only the core merges. Three nets keep a session away from GitHub: deny rules,
  classifier and env. The residual gap (H1) is "a session that reads the Keychain on
  purpose", through `security`, through `ssh` with `UseKeychain` or with a reset env. Only a
  dedicated user in autonomous operation helps against it. With `identity: app` the app
  separates the authorship, not the rights of the process.
- **The residual gap applies per machine, not per repository** (Boris, 2026-12-01): a session
  can reach whatever the owner's macOS user can reach, including repositories and access
  outside the project, other projects' access among them. Attended operation is therefore
  accepted only for projects whose risk allows it: for the client project, yes. A project
  with production access runs only autonomously, under its own user.
- **Env of sessions and profile commands without GitHub and cloud access** (Boris,
  2026-12-01): the core builds the env anew instead of copying and trimming it. The base is
  `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_*`, `TERM` and `TMPDIR`, plus the
  names from the profile field `env_pass` (from `origin/<base>`; `validate` rejects names that
  bring back a credential or overwrite a value of the core). On top of that it sets:
  `GH_CONFIG_DIR` and `CLOUDSDK_CONFIG` to empty directories in the run state, created anew
  before every start; `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`,
  `GIT_TERMINAL_PROMPT=0`, `GIT_SSH_COMMAND` with `ssh -F /dev/null` without agent and key;
  `KUBECONFIG`, `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE` to `/dev/null`;
  `AZURE_CONFIG_DIR` to an empty directory, `NPM_CONFIG_USERCONFIG` to `/dev/null`,
  `DOCKER_CONFIG` to a directory with a `config.json` that names a credential helper of the
  core's own (it knows no registry; first on `PATH`). Without it Docker finds the machine's
  helper (`desktop`, `osxkeychain`) on its own, even with an empty `DOCKER_CONFIG`; checked
  live: with it, the stored registry login is out of reach, and public images still load.
  With `local` in `test_env` the core adds `DOCKER_HOST`: the person's Docker context is not in
  this `DOCKER_CONFIG`, and the agent has a Docker of its own (ADR-004 §2.2, ADR-010 §2.12).
  After the security review: `~/.npmrc` with a token, `~/.docker` and `~/.azure` would
  otherwise lie open through `HOME`; `HOME` itself stays. `env_pass` checks names regardless
  of case (npm also reads `npm_config_userconfig`). Because the global git configuration is
  missing, the core sets author and committer through `GIT_AUTHOR_*` and `GIT_COMMITTER_*`,
  from `user.name` and `user.email` of the main checkout. Project hooks through
  `core.hooksPath` still run. Sessions also get the Claude values (token,
  `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`,
  `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`, and `CLAUDE_CODE_AUTO_COMPACT_WINDOW` from
  `sessions.compact_window`, ADR-003; with `local` in `test_env` also `BASH_MAX_TIMEOUT_MS`,
  ADR-004 §2.2). Private packages come later, through
  a separate read-only way, never through the user's login. Checked live (probe 7, Claude
  Code 2.1.333), in the session and as a profile command: `gh auth status` fails,
  `git credential fill` for github.com returns nothing (also with Apple's `/usr/bin/git`, also
  through `bash -c`), `git` over SSH does not reach GitHub, `kubectl config current-context`
  and `gcloud auth list` find nothing, `npm` sees no token from `~/.npmrc`; the control with
  the owner's setup has access everywhere. Not checked live: `az` (not installed).
- **Names the profile allows** (Boris, 2026-12-12, FR 0021): the check of names guards against
  credentials tools pick up on their own; it is no boundary against the person, who could pass
  a value under any other name. So a project that needs a cloud or a registry in its tests says
  so by name, visibly, in the profile on the base: `env_allow` lists names of two groups, cloud
  (`AWS_*`, `CLOUDSDK_*`, `GOOGLE_APPLICATION_CREDENTIALS`, `AZURE_*`) and registry
  (`NPM_TOKEN`, `NODE_AUTH_TOKEN`, `NPM_CONFIG_*`, `BUN_CONFIG_*`, `BUN_AUTH_TOKEN`, `DOCKER_*`, `NETRC`), and `env_pass` and the
  local env files (ADR-004 §2.2) may then carry them. Never allowed: GitHub, git and SSH (a
  session could push or merge past the core's gate), Anthropic and Claude (the sessions'
  login), and every value the core sets itself (`CLOUDSDK_CONFIG`, `KUBECONFIG`,
  `DOCKER_CONFIG`, `DOCKER_HOST`, `DOCKER_CONTEXT`, …). `doctor` warns for each allowed name:
  what it reaches, a session and the code it writes may use within its rights.
- **Bun's own configuration** (Boris, 2026-12-13, FR 0022): Bun reads the user's `.npmrc` where
  `NPM_CONFIG_USERCONFIG` points, so `/dev/null` covers it, but also a global `.bunfig.toml` in
  `$HOME` (the core passes no `XDG_CONFIG_HOME`), whose registry entries may carry a token.
  Pointing `XDG_CONFIG_HOME` elsewhere would cut off other tools' configuration (mise's, and
  with it a Bun it provides), so the core leaves it, and `doctor` warns, attended, when that
  file holds a credential as a value. Autonomous, the agent's `HOME` is its own.
- **Claude login of the sessions** (Boris, 2026-12-01): the core passes every session the
  token from `claude setup-token` (valid for one year, subscription) from the Keychain as
  `CLAUDE_CODE_OAUTH_TOKEN`; stored by the person with `egon secret claude-token`, set up in
  `.claude/egon.local.md` with `claude_token: keychain`.
  The token is required: sessions run with their own `CLAUDE_CONFIG_DIR` (next point), and
  there is no stored login there. Without a token no session starts; `doctor` reports it as
  an error, `/egon:setup` guides through it. Checked live (Claude Code 2.1.333): the token
  takes effect in `claude -p`, an invalid one fails with 401 instead of falling back. What
  would come before it in the precedence (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, cloud
  providers) the core removes from the env of every session; otherwise the session would
  silently run over the API. Profile commands get none of these variables. **Residual gap:**
  a session sees its own env and could read the token; as the same macOS user it reaches the
  stored login just as well. Accepted on purpose, like the residual gap above.
- **Isolation of the sessions** (Boris, 2026-12-01, after the live probes): without it, every
  plugin, hook and MCP server from the owner's user scope loads into every session, along
  with the owner's `CLAUDE.md`, rules and the repository's auto memory, which all worktrees
  share. The core therefore starts and resumes every session with `--setting-sources project`
  (without `local`: `settings.local.json` is per person and not in git),
  `--strict-mcp-config`, a `CLAUDE_CONFIG_DIR` of its own per project (`.egon/claude`, stable
  across runs, otherwise `--resume` does not find the transcripts; excluded through
  `info/exclude`) and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. Because the transcripts contain FR
  text and code, deny rules block `Read` and `Edit` on this directory. For each session the
  core writes the loaded plugins, skills, agents, MCP servers and the CLI version from the
  `init` event into the run state; `doctor` shows them and warns about everything except
  `egon` and Claude Code's built-in plugins. MCP servers from `.mcp.json` only later, through
  a profile field. Checked live (probes 5 and 6, Claude Code 2.1.333): deny rules and
  `autoMode` from `--settings` still take effect, nothing from the user scope loads,
  `--resume` finds the session, `/code-review` and `/security-review` are there;
  `bash -c 'cat …'` still reads the directory (the same residual gap as above).
- **Secrets in the process** (Boris, 2026-12-01, checked live on macOS 15.7): every user sees
  arguments; `ps eww` shows the env of non-system processes of the same user. In autonomous
  operation, core and sessions today share the user `egon`: a session could read the
  installation token from the env of `gh` and the app key from the Keychain.
  **Prerequisite for phase 3:** sessions run under a user of their own, and only the core
  reads the app key. ADR-010 builds it: a pair of users per project. In attended operation
  this is part of the known gap "on purpose".
- **Autonomous:** the dedicated macOS user is the sandbox (own clone, Keychain, logins);
  launchd keeps `egon run` alive. Local test environments run without nesting. This is the
  pattern of Grok Bot, an agent with a machine of its own, but with separate credentials.
  "Autonomous" means a dedicated user, not necessarily a dedicated machine.
- **Docker, later:** an image as a thin shell around the same core, for Linux or cloud hosts.
  **In a container egon never provisions a test environment itself**; there it works only
  with the stage `remote` of `test_env` (ADR-004 §2.2). A clone of its own in a volume, never a
  mount of a human's working checkout.

### 2.6 Name

**egon** (Boris, 2026-12-01): brand and domain egon.works, technical name `egon`, formerly
`autopilot`. The name applies everywhere: plugin and skills (`/egon:run`), command
`bin/egon`, profile `.claude/egon.md` and `.claude/egon.local.md`, state `.egon/` and
`<git common dir>/egon/`, variables `EGON_*`, Keychain services `egon-claude-token`,
`egon-telegram-token`, `egon-github-app-key`. A hard cut without fallback to the old names:
nothing had been published, and transition logic would stay forever. The slug of the GitHub
App is fixed nowhere; the core reads it through `GET /app`. According to the docs, plugin
names allow letters, digits, `.`, `_` and `-`; a name that is not kebab-case gives a warning
in `claude plugin validate`, hence `egon` instead of `egon.works`.

## 3. Alternatives

- **Driver as a Claude session** (first version of this ADR): sits at the merge, without
  tests, uses up quota while it waits, needs an exception from the classifier, loses context
  over days. Rejected after the concept review.
- **Only variant B, in the cloud right away:** needs a platform with persistence, events and
  plugins; the ones checked (Scheduled Tasks, Managed Agents) cannot run worktrees with
  plugins, or bill per token. Deferred. The idea of a manager with judgment of its own can
  come later as a layer on top, for example as a PM agent that prepares FRs; a model never
  drives the flow and the merge.
- **Only variant A, without a model:** choosing the FR, code and review are judgment. That
  stays in the sessions.
- **Docker first:** on the Mac mini the container would run in Docker's Linux VM, and every
  local test environment would need Docker in Docker or the host's socket. Rejected for the
  start.
- **Mounting the working checkout into the container:** git stores worktree paths as
  absolute paths, human and egon share index and branch, UIDs and speed on macOS. Rejected.

## 4. Consequences

- The core is TypeScript, without a build step on Node ≥ 22.18 (type stripping), with tests.
  One dependency: `yaml` (ISC, without dependencies of its own), pinned and shipped in the
  plugin's repository, because a plugin has no install step. IDs are compared as strings
  (`0001`), never as numbers.
- Sessions run headless. The core passes plugins, settings, deny rules, permission mode,
  model, effort and isolation again on every start and every `--resume` (`--plugin-dir`,
  `--settings`, `--permission-mode`, `--model`, `--effort`, `--setting-sources project`,
  `--strict-mcp-config`, `--output-format stream-json`; in the env the token,
  `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`,
  `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW`). ADR-003 2.2 sets
  where the values come from.
- A project pins the plugin to a tag in `.claude/settings.json`. `egon doctor` checks that
  the running version matches the pinned one and that there is no install in the user scope.
  `/egon:setup` adds `.egon/` and `.claude/egon.local.md` to `<git common dir>/info/exclude`,
  not to the project's `.gitignore`.
- The Mac mini needs: Node, `gh`, Claude Code, for projects whose local test stage uses Docker
  the Mac's one Docker VM of egon and never a person's Docker (ADR-010 §2.12, changed
  2026-12-11), the user `egon`, the clone confirmed as trusted, the plugin
  installed in the clone, at least one channel (ADR-008). `egon doctor` checks this, reports
  a missing Claude token as an error and warns 14 days before it expires, computed from
  `claude_token_created`, because `claude -p` with a token returns no
  `credential_expires_at`.
- The Docker image gets its own ADR when a Linux or cloud host comes up.

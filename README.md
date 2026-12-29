# egon

**An autonomous loop for Claude Code. Write the feature request; egon ships the pull request.**

[egon.works](https://egon.works) · [Get started](#get-started) ·
[How the loop works](#how-the-loop-works) · [Documentation](#documentation)

Coding agents are good enough to build and test on their own. What they need is a clear task and
some structure around it. egon is that structure: a Claude Code plugin that takes feature
requests (FRs) as files from your repository, builds them test-first, has a fresh session review
them, and merges them through the rules of your `main`. It stops only on a stop condition, and
then tells you why and what it needs to go on.

Status: v0.68.0, attended on your own Mac or autonomous on a dedicated one. What this version
does and does not do is in [What's next](docs/whats-next.md).

## From idea to merged PR

Today you think a change through with Claude, then sit and watch it build. The watching is the
part a loop can take over. You stay where the decisions are: what gets built, and how you will
know it is done.

1. **Discuss.** `/egon:new` grills you on your idea, one question at a time. It reads the
   project's goal, its architecture decisions and earlier FRs first, so nothing gets planned in a
   vacuum.
2. **Specify.** Out comes a standard FR in `draft/`: goal, scope, the requirements with the
   scenarios that become its tests, an approach where one matters, stop conditions, and the
   model and effort to build it with.
3. **Release.** `/egon:ready` opens a pull request that moves the FR to `ready/`. Merge it, and
   egon picks it up: `ready/` is your steering wheel.
4. **Build and review.** egon builds it test-first with exactly that model and effort, has a
   fresh session review it, then opens the pull request and merges it if your rules allow. The
   FR's requirements land in the project's specs of what the system does today.
5. **Ask.** Anything still unclear, egon asks you on Telegram, on its local page or in a
   notification, then picks up where it left off. On Telegram that can be a group: several
   people talk the question over, and the first of them to answer by button decides.

## How the loop works

**Agents judge. Code decides.** The core is a plain TypeScript loop with no model in it. It runs
the steps, the checks and the merge. Claude sessions handle what needs judgment: which FR is
next, what code to write, whether a review finding holds up.

- **The core** picks up FRs from `ready/`, reserves a branch, starts the sessions, runs its own
  checks, pushes, opens the pull request, waits for CI and merges through the merge gate. Push,
  pull request and merge are its commands, never a session's.
- **Pick:** when more than one FR is ready, a session picks one and says why. The core accepts a
  pick only from its own list.
- **Build:** writes the FR's tests first and commits them on their own, then the code, in a
  working copy of its own. It never pushes.
- **Review:** a fresh session that never saw the build. It gets the FR, the diff and the check
  results, runs `/code-review` and `/security-review`, and weighs every finding against the FR.

Sessions run as `claude -p` with deny rules for `gh`, `git push`, `git tag` and `git remote`,
isolated from your own Claude Code setup, in an environment without a way to GitHub or a cloud
([ADR-002](docs/architecture/ADR-002-local-orchestration.md)).

## Built to stop the classic failures

When a stop condition hits, egon stops the FR and tells you why and what it needs to go on,
instead of letting the agent push on. The conditions live in code and in GitHub, not in a
prompt: you can talk a session out of an instruction, not out of a stop condition.

| When                          | The failure          | What egon does                                                                                                                             |
| ----------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Unclear requirements          | Guessing             | The session asks you. If the answer does not settle it, or does not come in time, egon stops the FR.                                       |
| A requirement needs to change | Moving the goalposts | egon stops: only you change the FR. The reviewer sees every edit to the tests after they were written.                                     |
| Changes outside the scope     | Wandering off        | Each FR lists the files it may touch and the dependencies it may add. Anything beyond, or a change to the agent's configuration, stops it. |
| Fix rounds used up            | Fixing forever       | Review findings go back to the builder, two rounds by default. If any are left, egon asks you, as about red CI or a red test system.       |
| Security issues in the code   | Grading its own work | A fresh session reviews with `/code-review` and `/security-review`. A leaked secret, or an issue it cannot fix, stops the FR.              |
| `main` goes red after a merge | Breaking `main`      | Only the core merges, through your branch protection, never with `--admin`. A red `main` halts the queue until it is fixed.                |

All twelve are in [ADR-005](docs/architecture/ADR-005-stop-conditions.md).

## Two ways to run

Same loop, same rules. Try it attended, then give it a dedicated Mac once you trust it.

- **Attended, on your Mac while you work.** `egon run` in a terminal works through the queue and
  keeps watching for more, asking you on its local page, in a notification or on Telegram.
- **Autonomous, on a dedicated Mac.** `egon host install` sets the project up under two hidden
  users, with a LaunchDaemon that starts at boot. It asks you on Telegram, has no access to your
  home or your keys, and follows a new egon release once you pin it.

## Real runs

Single, dated runs from egon's sandbox repository: what happened, not a benchmark.

| Run                         | What happened                                                                                                              |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| About 2 minutes, 2 Dec 2026 | One FR from reservation to merged and cleaned up: build 18 s and $0.08, review 19 s and $0.14, on Sonnet.                  |
| $3.79, 1 Dec 2026           | Five FRs with Opus building and reviewing: four merged, one stopped on its scope before it wrote a file.                   |
| $0.63, 4 Dec 2026           | The first autonomous run: two FRs merged by the GitHub App, one question answered on Telegram, about seven minutes in all. |

## Get started

You need:

- **macOS.** egon keeps its secrets in the Keychain and notifies through macOS.
- **Claude Code** with a subscription, and a token from `claude setup-token` in the Keychain
  (`egon secret claude-token` stores it). No session starts without it.
- **Node 22.18 or later** and the **GitHub CLI** `gh`, logged in. The core is TypeScript that
  Node runs directly: no build step, no `npm install`.
- **A repository on GitHub** with a base branch. For `merge: auto`, the base must be protected
  and have at least one required check. Where it cannot be (a private repository on GitHub
  Free), `merge: auto-unprotected` lets egon merge by its own gate alone, with the checks named
  in `required_checks`.

On a new Mac, in a terminal of your own:

```sh
curl -fsSL https://raw.githubusercontent.com/bmoers/egon/main/install.sh | sh
```

[`install.sh`](install.sh) installs node, gh and Claude Code from Homebrew where they are missing
(and Homebrew itself, through its own installer), logs gh in to GitHub, and ends with the steps
left to you, with the release to install: the one your repository pins, or the newest. It
changes no settings and no repository. Then, in Claude Code in your repository, `/egon:setup`
checks the machine and the repository and sets up the rest, one yes at a time; `egon doctor`
checks both again whenever you like. Your first FR: `/egon:new`.

Whenever a step is yours (a command in your own terminal, a click on GitHub, a message in
Telegram), egon sets it apart, last in its output, in a block "Your turn": where, the numbered
steps, each command alone on its line to be copied as it is, and what comes after.
`/egon:setup` writes its blocks in the same form in Claude Code.

## Reference

### Install in a repository

Each project pins egon to a release tag, so every clone runs the same version. This repository
is its own marketplace, `egon`. `/egon:setup` walks you through it; by hand:

1. **Pin.** In the project's `.claude/settings.json` (if the file exists, add the two keys):

   ```json
   {
     "enabledPlugins": { "egon@egon": true },
     "extraKnownMarketplaces": {
       "egon": { "source": { "source": "github", "repo": "bmoers/egon", "ref": "v0.68.0" } }
     }
   }
   ```

   Commit it through a pull request. `.claude/` is agent configuration and belongs to a code
   owner (`/egon:setup` proposes the CODEOWNERS lines).

2. **Trust the folder.** Open Claude Code in the repository and accept the trust dialog. Claude
   Code reads the marketplace from the project settings only in a folder you trust.

3. **Install in each clone**, once, at the root of the repository: first the marketplace, then
   the plugin. `claude plugin install` alone does not know a marketplace that only the project
   settings declare ("Plugin "egon" not found in marketplace "egon"").

   ```sh
   claude plugin marketplace add bmoers/egon@v0.68.0 --scope project
   claude plugin install egon@egon --scope project
   ```

   The first command writes the same declaration into `.claude/settings.json` again and may
   re-sort its keys; do not commit a change that only re-sorts them. Then run `/reload-plugins`
   or start a new session.

**Never in the user scope.** A plugin enabled in your user settings overrides every pin;
`egon doctor` reports it as an error.

**Over SSH** the login keychain stays locked, and nothing may ask to unlock it; egon keeps your
secrets there (the GitHub App's key, the Claude token, the bot token). `security unlock-keychain`
unlocks it, asking for your login password, but only for the SSH login it runs in. `install.sh`
puts the command into its steps before `claude`, `egon doctor` names it, and `egon secret` says
so before it asks for a token.

### A new release

In a terminal of your own, at the root of the repository:

```sh
egon update
```

It shows where the clone stands (`egon here`, `pinned on main`, `newest release`), does the next
step, and names what is left in its block "Your turn":

1. A release newer than the pin: it opens a pull request that raises `ref` in
   `.claude/settings.json` and changes nothing else. `.claude/` belongs to a code owner: you
   merge it, egon never does.
2. After the merge, `egon update` again, in each clone: it installs the pinned version. Until
   then `egon run`, `egon sync` and with it every skill refuse there and say so; after
   `egon update`, start a new Claude Code session, since a running one keeps its release. The
   daemon of an autonomous project needs nothing: it sees the new pin at its next look, installs
   exactly that release and starts again with it.

After installing, the checkout follows `main` where that is safe, and an open pin PR for an older
release is closed as superseded. Where the release brings a newer shortcut `egon`, `egon update`
puts it in place; each copy carries a number (`# egon-shim 3`), so a project that pins an older
release never turns it back. When this Mac runs the repository autonomously and the release needs
`egon host install --yes` once more, `egon update` says so too. Run `egon update` before
`egon host install` on that Mac as well: install runs only as the release the base pins.

From a version without `egon update` (before v0.1.8), raise `ref` through a pull request
yourself, then in each clone, with the new tag:

```sh
claude plugin marketplace add bmoers/egon@<new tag> --scope project
claude plugin update egon@egon --scope project
```

`claude plugin marketplace update egon` is not enough: it fetches the tag the machine registered
first. The registration is per machine, so other clones on the same machine need the update too.
`egon doctor` reports an error while the running version does not match the pin.

### Write an FR

In Claude Code, `/egon:new` writes a feature request with you. It questions your idea in rounds,
one question at a time with its recommendation, looks up in the repository what it can, and
writes the FR to `docs/features/draft/` with the next free ID (`egon id`). Before its first
question it reads where the project is going (the document your `CLAUDE.md` names for it, else
`docs/mission-vision.md`), the architecture decisions and every FR, `done/` included, and says
when an idea goes against a decision or undoes what an FR built. The FR's `## Context` names
these files for the build session; the FR's requirements stay the measure. Without a goal
document, `/egon:setup` offers to write `docs/mission-vision.md` with you.

`/egon:ready <id>` then opens the pull request that moves the FR to `ready/`, checked as it will
lie there; you merge it, and a run takes the FR. `/egon:ready` without an ID offers every draft at
once, in one pull request. `draft/` and `ready/` keep a `.gitkeep`, so you
can also put an FR there by hand. Once the pull request is open, the draft is out of your checkout:
egon keeps it aside until the merge, puts it back into `draft/` when the pull request is closed
without one, and gives it back any time with `egon ready --back <id>`.

**Or build it right here.** `/egon:implement <id>` builds a draft or a ready FR in your own
conversation instead of a build session: you watch it grow, steer it and decide on the spot
(ADR-012). egon reserves the FR first, and after you hand it over (`egon implement finish`) does
the rest as for any FR: its checks, the specs, an independent review that never sees your
conversation, the pull request, CI and the merge as your profile says. Findings come back to the
conversation. `implement: off` in the profile turns it off for a project.

**Models and effort.** `sessions` in `.claude/egon.md` sets them for the three kinds of session:
`pick` chooses the next FR, `build` builds it, `review` reviews it. An FR chooses its own build:
`/egon:new` recommends a model and an effort for it and writes
`build: { model: opus, effort: high }` into its frontmatter. egon builds the FR with exactly
these or not at all; an FR without `build` is built with `sessions.build`. `pick` and `review`
never come from an FR. `sessions.build_allowed` limits the choice where a project wants that
(absent or empty: no limit); FRs egon writes itself choose within
`sessions.build_allowed_by_agent`. An FR asking for more than its limit is not taken, and
`egon validate`, `egon ready` and `egon run` say so. `egon doctor` shows which role and which FR
runs with what, and where that comes from. The level of `/code-review` follows the size of the
change (`review.code_review: auto`). `sessions.compact_window` (default `1M`) sets how full a
session's context gets before Claude Code compacts it; since Claude Code 2.1.334 its own default
is about 400k for Sonnet and Opus.

**Fix rounds.** When the review or a check sends an FR back, the builder goes on where it
stopped: the round's build session continues the one before it, so it does not read the
repository again before it fixes a line. The review stays a fresh session every time, and never
sees the builder's conversation.

### Specs

`docs/specs/` holds what the system does today, one spec per capability
(`docs/specs/identity/user-auth/spec.md`), and an index of them, `docs/specs/README.md`
([ADR-011](docs/architecture/ADR-011-specs.md)). Each requirement of an FR says in its first
line what it does to them: `Spec: <capability>, new`, `added`, `changed` or `removed`, or
`Spec: none` for what is no behaviour of the system. A spec the FR starts gets its purpose from
the FR's `## New specs`, or else OpenSpec's placeholder `TBD - …` until someone writes it. egon
writes the specs and the index in the commit that finalizes the FR, word for word from its
requirements and without a model, and `egon validate` checks the lines against the specs on
`main`. `paths.specs: openspec/specs`
keeps OpenSpec's specs as the project's own; `paths.specs: off` turns them off.

For what a project did before egon, `/egon:specs` writes the specs with you, one capability or
area at a time: from the requirements you wrote earlier, the docs, the code and its tests. It
writes only what the code does today and asks you where the sources disagree.
`egon specs <capability or area>` then opens a pull request with them and the index, which you
merge. `/egon:setup` offers it. `/egon:new` and the build session read the specs before the FRs
that built them.

### Design

`docs/design/` holds the design system and the screens of FRs as HTML and CSS, whatever the
project's stack, with images rendered from them
([ADR-007](docs/architecture/ADR-007-design.md)). `/egon:design` makes the design system with
you, from one you have (an artifact in Claude, Figma, a style guide), the project's CSS, or a new
one; `egon design` opens its pull request. `/egon:design <id>` makes the screens of an FR in
`draft/`, one HTML file per screen and state, mapped to the FR's scenarios, and sets
`design: true`; `egon ready <id>` takes them into the FR's pull request, so you review the
requirements and the images together. `egon render` renders the images with the project's own
Playwright, in the profile's viewports and themes, without a network and from files below
`docs/design/` only, and writes a manifest; `egon validate` refuses an image that went stale.

egon takes an FR with design when the profile has the test stage `local`. The build session
builds the UI from the design system and takes the screens' markup as the pattern; the tests of
`uat` save a screenshot of every screen into `$EGON_SHOTS/<id>/`, in the same viewports and
themes, and the review compares each with the design's image. An image missing is a fix round.
The images stay in the git directory of the session's clone and never reach the repository. The
project needs Playwright and its browser for `uat`: its `setup` installs the browser
(`npx playwright install chromium`), as the agent in autonomous operation.

After you merged a pull request egon opened from your checkout (an FR to `ready/`, specs, the
design), you need not tidy up: every skill starts with `egon sync`, which puts back the files that
pull request took, and fast-forwards your checkout to `main`. It never merges, rebases or
overwrites a change of yours, and says why when it leaves the checkout where it is. While `main`
pins another release of egon than the one installed in your clone, `egon sync` refuses and
changes nothing, and the skill stops there: run `egon update`, then start a new Claude Code
session.

### Test against a running instance

With `test_env: [local]` in `.claude/egon.md`, egon tests every FR against an instance of its
worktree before it pushes. The core starts `up` on a free port of `127.0.0.1` (`EGON_PORT`, under
the name `EGON_INSTANCE`), waits until it answers, runs `uat` against `EGON_ENV_URL`, and runs
`down` after it, whatever happened. A red `uat` is a fix round. A build session runs the same
cycle with `egon exec uat`. With Docker, `up` is typically
`docker compose -p "$EGON_INSTANCE" up --build`, its port on loopback; egon takes your current
Docker context, without a registry login. With Docker, the profile also says what one instance
needs (`instance: { cpus: 1, memory: 1GiB, disk: 10GiB }`), which autonomous operation sizes its
VM by. `/egon:setup` proposes the commands
([ADR-004](docs/architecture/ADR-004-autonomous-testing-and-review.md)).

With `remote` in `test_env`, egon also tests on the test system your CI/CD deploys the pull
request to. Your deploy job references a GitHub environment with the URL
(`templates/deploy-test.yml` is the skeleton); egon waits for the deployment of the PR's head,
runs `uat` against it only when its URL matches `deploy_url`, and posts the result on the pull
request. The accounts `uat` logs in with (`uat_secrets`, stored with `egon secret uat <NAME>`)
go to that `uat` alone, and every value is replaced by its name in what egon keeps. egon merges
only after a green `uat`; you can always merge by hand. A red `uat` is a fix round, and egon
never runs it a second time on a commit by itself. When the round finds nothing to change, because
the code is fine and the test system was not, the FR is `Failed`: put the cause right, then
`egon resume <id>` (autonomous `egon host do resume <id>`) runs `uat` again on that commit. With
the fix rounds used up, a red `uat` does not block the FR: egon asks you, with the pull request
open, whether to run `uat` again on the same commit, to grant one more fix round, or to block.

A clone holds what git tracks, so the `.env` your local setup reads is not in it. Name it in the
profile, `local_env: [.env]`, and egon copies it into every clone before a session, `setup` and
the cycle: from your checkout, attended, anew each time; autonomous from a copy that
`sudo egon host env` stores for the agent, which you run again after a change. Sessions may read
it: it holds the development values every developer of the project has. It must be ignored by
git, and a name that would bring a credential back (`GH_TOKEN`, `ANTHROPIC_*`, a cloud or
registry login) keeps it out of the clones. A cloud or registry name your tests need, you allow by
name, `env_allow: [GOOGLE_APPLICATION_CREDENTIALS]`, best for an account of its own with a budget;
`egon doctor` warns for each one, and `egon host env` brings its key file along. GitHub, git, SSH,
Claude and what egon sets itself can never be allowed
([ADR-002](docs/architecture/ADR-002-local-orchestration.md) §2.5, ADR-004 §2.2).

A project with `bun.lock` or `bun.lockb` at its root runs on Bun: its commands in the profile are
Bun's (`bun install --frozen-lockfile`, `bun test`), and egon's hints name Bun's too.
`BUN_CONFIG_*` and `BUN_AUTH_TOKEN` are registry names like `NPM_CONFIG_*` and `NPM_TOKEN`.
Bun also reads a global `~/.bunfig.toml`, and a session's `bun install` or `bun publish` would log
in with a registry token written there as a value: `egon doctor` warns of it, attended; write the
value as `$NAME`, a variable egon does not pass to sessions.

### Run

In a terminal of your own, at the root of the repository, not inside Claude Code:

```sh
egon run
```

`egon` is a small shortcut that `/egon:setup` puts into `~/.local/bin`: it starts the version the
repository pins (without it, `/egon:run` shows the full path). The run works through the FRs in
`ready/` one by one; when nothing is left, or an FR waits for an approval or a merge, it watches
and looks at GitHub again every two minutes. It ends when the queue halts, when an FR fails, or
with Ctrl-C; `egon run --once` or `watch: false` in `.claude/egon.local.md` ends it instead of
watching. What lasts longer than five seconds it says in a line `now: …`, for example the check of
`main`, or the wait for a pull request's checks with those still open, and then how it ended and
how long it took. While an FR waits for you, the run says so again every `notify_repeat` minutes
(`.claude/egon.local.md`, 60 by default), with since when; an autonomous run does the same while
the queue is halted.

**More than one egon on a repository.** Every checkout that runs egon has a name: your GitHub
login, `autonomous` on an autonomous Mac, or `instance` in `.claude/egon.local.md` where you run
it from two checkouts. A reservation is a commit that carries that name, so every `fr/<id>` on
GitHub says who builds it and since when. An FR another egon builds is never touched here: the
run names it once and goes on, and `egon status`, `egon next` and the page list it (ADR-013).

`egon ready` notes in each FR who moved it to `ready/` (`ready_by`, your GitHub login), and your
`egon run` builds yours and those nobody is named for: your questions come to your channels.
`take: all` in `.claude/egon.local.md` lets a checkout build everyone's, which is what an
autonomous Mac does. `egon implement start <id>` builds the FR you name, whoever's it is.

Two egons do not start FRs that may change the same files: a run waits with an FR whose `touches`
overlap those of an FR another egon builds (the same file or folder, or one inside the other),
and takes another that is free. `egon next` says what waits for what; an FR you name yourself is
built all the same. Finer `touches` let more be built at the same time. A reservation another
egon made more than 24 hours ago that has no open pull request is named once, over Telegram too,
and by `egon doctor`: its machine may be gone. On that machine `egon resume <id> --rebuild` or
`egon implement cancel <id>` lets it go; without the machine, delete `fr/<id>` on GitHub. egon
never frees someone else's reservation itself.

While it runs, its local page shows every FR with a link to its file, the session at work with
its model, effort and last action, and any open question; it reloads by itself. At its top it says
what the run is doing now and since when, and the FR's card says the same where no session runs.
In another terminal, `egon watch` follows the sessions step by step, one FR after the other until
Ctrl-C, and says between them what the run is doing now; `egon status` shows where egon stands,
with the same line `now: …`. The steps read in plain words, there and on the page:
what a command is for, not the command; `egon watch --raw` shows the commands themselves.
`egon doctor --fix` repairs what needs no decision, and `egon cleanup` lists what finished FRs
left behind and what it keeps, each with the reason; `--yes` removes the first, step by step.

### Run on its own (autonomous)

On a Mac that runs egon for a project without a person at the keyboard
([ADR-010](docs/architecture/ADR-010-autonomous-operation.md)), in your own checkout, with the
GitHub App and Telegram set up attended first. `/egon:setup` guides through it when you choose
the autonomous way, and `egon doctor --autonomous` names, without sudo, what `install` would
refuse:

```sh
egon host install
```

It lists what it would make: two hidden users for the project, `/var/egon/<project>/`, a sudo
rule and a LaunchDaemon, and, where needed, `chmod o-rx` on your home and `node`, `git` and
`claude` from Homebrew, and `bun` for a project with Bun's lockfile. `--yes` makes it and shows
each step as it ends, with `✓` or `✗`; a step that runs long says so every 30 seconds. What is in
place already it checks again, and such a check shows too, without a number, when it takes a
second or more or fails; so does `egon doctor` as the project's user. Then it names the commands
for your terminal: one per secret, which puts it into its file through stdin
(`egon host secret <name>`), and a second `install --yes`, which loads the daemon once
`egon doctor` passes as the project's user. The shortcut `egon` runs every `egon host` command
through sudo itself, with Homebrew's `node` first, the one the daemon runs; sudo asks for your
password.

- `egon host list` shows each project with its daemon, the nightly job of the tools and the
  Docker VM; `egon host do status` (or `watch`, `resume`, `update`) runs a command as the
  project's user.
- `egon host` works in any folder of the Mac. Outside a repository, or in one without egon, the
  shortcut runs it with the newest egon installed there and says so; `egon host do` takes the
  Mac's one project, and with several it names them for `--project <name>`.
- `egon host stop` stops a project's daemon and keeps it stopped, also after a restart of the
  Mac; `egon host start` starts it again once `egon doctor` passes as its core user. Both act
  on one project, so several can run on one Mac.
- `egon host absent` takes a project away again: it lists what it would remove, and first the work
  that may exist nowhere else; `--yes` removes it, step by step as `install` does.

**The tools stay current.** With the first project, `install` also sets up one job for the whole
Mac: every night at 03:30, as the owner of Homebrew (never as root), it updates Claude Code (the
cask `claude-code`, Claude Code's stable channel), `git`, and `node` and `bun` (where a Bun
project installed it) within their major. It waits while a project is busy with an FR, for up to
three hours, and then leaves the updates to the next night. A new major of `node` or `bun` waits
for you, because a project may not accept it yet. Each project's daemon tells you over Telegram
what was updated, what failed and what a busy night left; a waiting major and a failed night come
first at every `egon host` command, and `egon host list` shows the last night. A new Claude Code
passes one real session before egon goes on with it, and a new `git` one fetch of origin.

**Docker for the agent.** For a project whose profile has `instance`, `install` also sets up
egon's own Docker VM, one per Mac (Lima, Homebrew's `lima`; your own Docker Desktop or Colima stays
untouched): without mounts, so a container sees no file of the Mac, owned by a hidden user of
egon's and kept running by a LaunchDaemon of egon's. Each such project gets a rootless Docker
daemon of its own in it, which only its agent reaches; published ports stay on `127.0.0.1`. The
VM is as large as its projects need (1 GiB and 10 GiB for itself, plus each project's
`instance`); adding or removing a project restarts it. Every night at 04:15 it prunes what costs
nothing to make again, and unused images and the build cache too when less than a tenth of its
disk is free; a failure reaches you over Telegram, and `egon host list` shows the last night.

**egon follows its pin.** The daemon installs a raised pin by itself, without root. A release
that changes what `egon host install` sets up as root (the sudo rule, the LaunchDaemons, the
shortcut, the job of the tools, the Docker VM) raises its level; `egon update`, the daemon over
Telegram and every `egon host` command then tell you to run `egon host install --yes` once in the
project's checkout. It keeps everything else.

### An approval or a merge

A pull request that waits for you says which of the two it needs, on the terminal
(`[waiting_approval]` or `[waiting_merge]`), on the page, over Telegram and in `egon status`:

- **An approval:** a code owner's review is all that is missing. Once you approve, egon merges by
  itself.
- **A merge:** egon leaves the merge to you, and an approval alone changes nothing. So it is with
  `merge: manual`, an FR with an owner checklist, a base without the protection `merge` asks for or
  one that keeps approvals after a push, and, on a base without protection, the paths named below.
  Where a review is pending as well, you approve first and then merge.

After either, a watching run goes on by itself; otherwise start `egon run` again, or, for an FR
built in conversation, call `egon implement finish <id>`.

### Approvals by code owners

When an FR changes a path under CODEOWNERS, its pull request waits for a code owner's approval
(Waiting for Approval). `main` requires a code owner review for that and dismisses earlier
approvals on every push (`dismiss_stale_reviews_on_push: true`; `/egon:setup` shows the command,
`egon doctor` checks it). If `main` moves between the request and the merge, egon catches up,
and the approval is dismissed: a new one is needed. egon then requests the reviewers again and
says so.

### A base without protection

A private repository on GitHub Free cannot protect its base, so `merge: auto` waits for a person
there. To let egon merge all the same, set it on purpose in `.claude/egon.md`, with the checks of
the CI by their job names (`ci`, as a ruleset names it, not `CI / ci (pull_request)` as the pull
request shows it), each running on pull requests and on pushes to `main`:

```yaml
merge: auto-unprotected        # or auto-unprotected-codeowners
required_checks: [ci]
```

egon's own gate then decides alone (ADR-006 §2.1): it waits for each named check and wants it
green besides all the others. A pull request that touches the agent configuration (`.claude/`,
`CLAUDE.md`, `AGENTS.md`, `.mcp.json`, in any folder) or the CI (`.github/workflows/`,
`.github/actions/`) waits for a person with both values. With `auto-unprotected`, so does one
that touches a path with an owner in CODEOWNERS, which egon reads from `main`; with
`auto-unprotected-codeowners` egon merges those.
`egon doctor` warns every time, and the pull request and the notice of the merge say that egon
merged without protection. A push to `main` between the gate and the merge is not held off;
`post_merge` waits for the named checks on `main` and halts the queue when one is red. On a
protected base both values behave as `auto`.

Nothing at GitHub stops a push to such a base, so the CI must not hand a branch's code a token
that may write it: put `permissions: contents: read` at the top of each workflow that runs on pull
requests or on pushes to branches, and give a job that must write its own `permissions` and only
the trigger of `main`. `egon doctor` names every workflow that does not (`ci token`); it reads
them from `main`, since egon's GitHub App may not read the repository's default. GitHub runs a
branch's own workflow files, so egon does not take an FR whose `touches` reach
`.github/workflows/` or `.github/actions/` on such a base: a person builds it.

## Documentation

- [egon.works](https://egon.works/docs): the guides, from installation to the security model.
- [Mission and vision](docs/mission-vision.md), [decisions](docs/architecture/README.md),
  [what's next](docs/whats-next.md), [design system](docs/design/README.md).

## License

MIT, see [LICENSE](LICENSE). Bundled third-party code keeps its own licence: the `yaml` package
in `vendor/yaml/` (ISC) and the fonts in `assets/dashboard/fonts/` (SIL Open Font License).

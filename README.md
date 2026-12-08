# egon

[egon.works](https://egon.works)

A Claude Code plugin that takes feature requests as files from a repository, builds them, tests
them itself, has them reviewed independently and merges them through the rules of `main`. It
stops only on a stop condition.

Status: v0.21.0, attended, on your own Mac. What this version does and does not do is in
[What's next](docs/whats-next.md).

## Requirements

- **macOS.** egon keeps its tokens in the Keychain and notifies through macOS.
- **Node 22.18 or later.** The core is TypeScript that Node runs directly: no build step, no
  `npm install`.
- **Claude Code** with a subscription, and a token from `claude setup-token` in the Keychain
  (`egon secret claude-token` stores it). No session starts without it.
- **The GitHub CLI** `gh`, logged in.
- **A repository on GitHub** with a base branch. For `merge: auto`, the base must be protected
  and have at least one required check.

## Installation

On a new Mac, in a terminal of your own:

```sh
curl -fsSL https://raw.githubusercontent.com/bmoers/egon/main/install.sh | sh
```

[`install.sh`](install.sh) installs node, gh and Claude Code from Homebrew where they are
missing (and Homebrew itself, through its own installer), logs gh in to GitHub, and ends with
the steps left to you, with the release to install: the one your repository pins, or the
newest. It changes no settings and no repository.

Over SSH, the login keychain stays locked, and nothing may ask to unlock it; egon keeps your
secrets there (the GitHub App's key, the Claude token, the bot token).
`security unlock-keychain` unlocks it, asking for your login password, but only for the SSH
login it runs in. `install.sh` sees it and puts the command into its block before `claude`, so
that Claude Code starts with it open; `egon doctor` names it too, and `egon secret` says so
before it asks for a token.

Whenever a step is yours (a command in your own terminal, a click on GitHub, a message in
Telegram), egon sets it apart, last in its output, in a block "Your turn": where, the numbered
steps, each command alone on its line to be copied as it is, and what comes after.
`/egon:setup` writes its blocks in the same form in Claude Code.

Each project pins egon to a release tag, so every clone runs the same version. This repository
is its own marketplace, `egon`.

1. **Pin.** In the project's `.claude/settings.json` (if the file exists, add the two keys):

   ```json
   {
     "enabledPlugins": { "egon@egon": true },
     "extraKnownMarketplaces": {
       "egon": { "source": { "source": "github", "repo": "bmoers/egon", "ref": "v0.21.0" } }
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
   claude plugin marketplace add bmoers/egon@v0.21.0 --scope project
   claude plugin install egon@egon --scope project
   ```

   The first command writes the same declaration into `.claude/settings.json` again and may
   re-sort its keys; do not commit a change that only re-sorts them. Then run `/reload-plugins`
   or start a new session. `/egon:setup` sets up the repository and the machine; `egon doctor`
   checks both.

**Never in the user scope.** A plugin enabled in your user settings overrides every pin;
`egon doctor` reports it as an error.

### A new release

In a terminal of your own, at the root of the repository:

```sh
egon update
```

It shows where the clone stands (`egon here`, `pinned on main`, `newest release`), does the
next step, and names what is left in its block "Your turn":

1. A release newer than the pin: it opens a pull request that raises `ref` in
   `.claude/settings.json` and changes nothing else. `.claude/` belongs to a code owner: you
   merge it, egon never does.
2. After the merge, `egon update` again, in each clone: it installs the pinned version. Until
   then `egon run` refuses there and says so. The daemon of an autonomous project needs nothing:
   it sees the new pin at its next look, installs exactly that release and starts again with
   it.

After installing, the checkout follows `main` where that is safe, and an open pin PR for an
older release is closed as superseded.

The shortcut `egon` in `~/.local/bin` serves every project on the machine. Where the release
installed brings a newer one, `egon update` puts it in place (`Renewed the shortcut …`). Each
copy carries a number (`# egon-shim 2`), so a project that pins an older release never turns
it back.

From a version without `egon update` (before v0.1.8), raise `ref` through a pull request
yourself, then in each clone, with the new tag:

```sh
claude plugin marketplace add bmoers/egon@<new tag> --scope project
claude plugin update egon@egon --scope project
```

`claude plugin marketplace update egon` is not enough: it fetches the tag the machine registered
first, not the raised one. `marketplace add` with the new tag points the registration at it, and
`plugin update` installs it. The registration is per machine: other clones on the same machine
need the update too. Claude Code installs only a changed `version` from
`.claude-plugin/plugin.json`, so every tag carries a new version. `egon doctor` reports an
error while the running version does not match the pin.

## Write an FR

In Claude Code, `/egon:new` writes a feature request with you: it questions your idea in
rounds, looks up in the repository what it can, and writes the FR to `docs/features/draft/`
with the next free ID (`egon id`). `/egon:ready <id>` then opens the pull request that moves it
to `ready/`, checked as it will lie there; you merge it, and a run takes the FR. `draft/` and
`ready/` keep a `.gitkeep`, so you can also put an FR there by hand. The draft in your checkout
stays while that pull request is open; once it's merged, `egon run`, the next `egon ready` or
`egon doctor --fix` removes it, as long as it's unchanged since `egon ready` read it. A changed
draft stays, and `egon doctor` names it.

An FR is no silo. Before its first question, `/egon:new` reads where the project is going (the
document your `CLAUDE.md` names for it, else `docs/mission-vision.md`), the architecture
decisions (named there, else `docs/architecture/`) and every FR, `done/` included (in full those
near the idea); it says when an idea goes against an ADR or undoes what an FR built. The FR's
`## Context` names these files, and the build session reads them too, for the whole picture; the
FR's requirements stay the measure. Without a goal document, `/egon:setup` offers to write
`docs/mission-vision.md` with you, and gives the line for your `CLAUDE.md`.

### Models and effort

Three kinds of session run with the model and effort that `sessions` in `.claude/egon.md` sets:
`pick` chooses the next FR, `build` builds it, `review` reviews it. An FR chooses its own build:
`/egon:new` asks for the model and then the effort, recommends what the FR needs, and writes
`build: { model: opus, effort: high }` into its frontmatter. egon builds the FR with exactly
these or not at all; an FR without `build` is built with `sessions.build`. `pick` and `review`
never come from an FR.

`sessions.build_allowed` is a limit a project may set, for example a team whose code owners
guard the profile while anyone can bring an FR to `ready/`: a list with values limits the
choice; without one (absent, empty or `[]`), an FR chooses freely. FRs egon writes itself
choose within `sessions.build_allowed_by_agent`, by default the same limit. An FR asking for
more than its limit is not taken: `egon validate` and `egon ready` say so, and `egon run`
names it. `egon doctor`
shows which role and which FR in `ready/` runs with what, and where that comes from. The level
of `/code-review` in the review follows the size of the change (`review.code_review: auto`).

## Run

In a terminal of your own, at the root of the repository, not inside Claude Code:

```sh
egon run
```

`egon` is a small shortcut that `/egon:setup` puts into `~/.local/bin`: it finds the version the
repository pins, in every repository and after every release (without it: `/egon:run` shows the
full path). The run works through the FRs in `ready/` one by one; when nothing is left, or an FR
waits for an approval or a merge, it waits and looks at GitHub again every two minutes. It ends
when the queue halts, when an FR fails, or with Ctrl-C; `egon run --once` or `watch: false` in
`.claude/egon.local.md` ends it instead of waiting.

While it runs, its local page shows every FR with a link to its file, the session that works on
it with model, effort and its last action, and any question; it reloads by itself. In another
terminal, `egon watch` follows a session step by step, and `egon status` shows where egon stands.

## Run on its own (autonomous)

On a Mac that runs egon for a project without a person at the keyboard (ADR-010), in your own
checkout, with the GitHub App and Telegram set up attended first. `/egon:setup` guides through it
when you choose the autonomous way, and `egon doctor --autonomous` names, without sudo, what
`install` would refuse:

```sh
egon host install
```

The shortcut `egon` runs `egon host install`, `absent`, `stop`, `start`, `do` and `secret` through sudo itself,
with Homebrew's `node` first, the one the daemon runs; sudo asks for your password. It lists what
it would make: two hidden users for the project, `/var/egon/<project>/`, a sudo rule and a
LaunchDaemon, and, where needed, `chmod o-rx` on your home and `node` and `claude` from Homebrew.
`--yes` makes it, then names the commands for your terminal: one per secret, which puts it into
its file through stdin (`egon host secret <name>`), and a second `install --yes`, which loads the
daemon once `egon doctor` passes as the project's user. `egon host list` shows the projects,
`egon host do status` (or `watch`, `resume`, `update`) runs a command as the project's user, and
`egon host stop` stops a project's daemon and keeps it stopped, also after a restart of the Mac;
`egon host start` starts it again once `egon doctor` passes as its core user. Both act on one
project (the checkout's, or the one named), so several can run on one Mac and the others run
on. `egon host absent` takes a project away again.

With the first project, `install` also sets up one job for the whole Mac that keeps egon's tools
current: every night at 03:30, as the owner of Homebrew (never as root), it updates Claude Code
(the cask `claude-code`, Claude Code's stable channel), `git`, and `node` within its major. A new
major of `node` waits for you, because a project may not accept it yet. Each project's daemon
tells you over Telegram what was updated and what failed; a waiting major and a failed night
come first at every `egon host` command, and `egon host list` shows the last night. A new Claude
Code passes one real session before egon goes on with it. `egon host absent` of the Mac's last
project takes the job away too.

The daemon follows a raised pin by itself, without root. A release that changes what
`egon host install` sets up as root (the sudo rule, the LaunchDaemons, the shortcut, the job of the
tools) raises its level; `egon update`, the daemon over Telegram and every `egon host` command
then tell you to run `egon host install --yes` once in the project's checkout. It keeps
everything else.

## For projects: approvals by code owners

When an FR changes a path under CODEOWNERS, its pull request waits for a code owner's approval
(Waiting for Approval). `main` requires a code owner review for that and dismisses earlier
approvals on every push (`dismiss_stale_reviews_on_push: true`; `/egon:setup` shows the command,
`egon doctor` checks it). If `main` moves between the request and the merge, egon catches up,
and the approval is dismissed: a new one is needed. egon then requests the reviewers again and
says so.

## Documentation

[Mission and vision](docs/mission-vision.md), [decisions](docs/architecture/README.md),
[what's next](docs/whats-next.md), [design system](docs/design/README.md).

## License

MIT, see [LICENSE](LICENSE). Bundled third-party code keeps its own licence: the `yaml` package
in `vendor/yaml/` (ISC) and the fonts in `assets/dashboard/fonts/` (SIL Open Font License).

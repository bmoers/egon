# ADR-010: Autonomous operation

**Status:** Accepted (Boris, 2026-12-03); §2.10 added (Boris, 2026-12-07); §2.11 added (Boris,
2026-12-08); §2.12 and the secrets of `uat` in §2.3 added (Boris, 2026-12-11) and changed the
same day after an independent review; §2.12's way decided after a proof of concept and its
operation checked by a probe, and the VM sized from the projects' `instance` (Boris, 2026-12-11);
Bun in §2.10 (Boris, 2026-12-13, FR 0022); §2.13 proposed (2026-12-20), accepted (Boris,
2026-12-21, #110) and built the same day\
**Date:** 2026-12-02\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon\
**Origin:** phase 3 of the roadmap; ADR-002 §2.5 (the prerequisite: sessions under a user of
their own, only the core reads the app's key); ADR-006 §2.4 (keys as files); decisions by Boris
of 2026-12-02; checked live on the owner's Mac on 2026-12-02 (§2.9)

## 1. Context

- Attended, egon runs as the owner's macOS user. The nets of ADR-002 §2.5 (deny rules, the
  classifier, a rebuilt env) keep a session away from GitHub on the direct ways; the residual
  gap H1 remains: a session can reach whatever the owner's user can reach, on the whole machine.
- Autonomous operation is the answer ADR-002 gives: a dedicated user is the sandbox. ADR-002
  §2.5 sets the prerequisite for phase 3: core and sessions do not share a user, or a session
  could read the installation token from the env of `gh` and the app's key from where the core
  keeps it.
- Since v0.1.3 `egon run` watches instead of ending: it waits for a merge, an approval or a new
  FR and looks at GitHub every two minutes. It ends on a halt, on `Failed`, on a refusal and on
  a signal. launchd can keep such a process alive.
- Boris (2026-12-02): several projects run side by side on one Mac, each with its own egon;
  only then does autonomous operation pay off. Nobody maintains accounts by hand: setting up
  and removing a project's accounts is one command each, and egon's accounts are marked so that
  egon never touches anyone else's.
- What was learned live on 2026-12-02 and shapes this: the registration of the marketplace is
  per user, not per project, so two projects under one user fight over their pins; `egon
  update` installs a release per clone.
- The first draft of this ADR let the agent share the core's `.git` with the group's write
  access. Checked live, the agent could then run commands as the core (§2.4); the agent now
  works in clones of its own.

## 2. Decision

### 2.1 Two users per project

Every project that runs autonomously gets a pair of macOS users of its own:

| User                    | Runs                                  | Has                                                                                                                                                                  |
| ----------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_egon_<project>`       | the core: `egon run` under launchd    | the project's repository, the secrets as files (2.3), its own Claude Code configuration and with it its own pin, `egon update` and the plugin copy the sessions read |
| `_egon_<project>_agent` | the sessions and the profile commands | the clones it works in (2.4); no secret but the Claude token of the session it runs, passed in its environment; no login; no write access to anything of the core    |

- `<project>` is derived from the repository (`owner-name`, lower case, at most 20 characters;
  a collision is refused and asks for a name).
- Projects do not see each other: `/var/egon/<project>/` belongs to root and the project's group
  with mode 0750; another user cannot enter it (checked, D3). What lies in Docker is another
  matter until each project has a daemon of its own (2.12).
- The core starts every session and every profile command as the agent user, through
  `sudo -n -u _egon_<project>_agent`, with a sudoers rule that allows exactly that and nothing
  as root (2.5).

Not chosen: one core user for all projects and only one agent user per project. Fewer users,
but each project would need its own `CLAUDE_CONFIG_DIR` for pins, shortcut and `egon update`,
and the core user would hold the secrets of every project.

### 2.2 Marked, hidden accounts; one command for their life

- **Marking:** the names begin with `_egon_`, like macOS's own service accounts (`_www`), and
  the directory service carries a marker, `Comment` = `egon:<owner>/<repo>:core` or `…:agent`.
  egon lists (`dscl . -list /Users Comment`), changes or removes only accounts that carry both,
  never another account, and not on request either.
- **Hidden, without login,** made with `dscl` (`sysadminctl -addUser` wants a password and a
  home under `/Users`): `UniqueID` and `PrimaryGroupID` from 450 to 499 (macOS hides IDs below
  500 from the login window; on 2026-12-02 Apple's own used 200 to 307, 400 and 441 on the
  owner's Mac), the first one free in users and groups; `UserShell` `/usr/bin/false`,
  `Password` `*`, `IsHidden` 1, the home under `/var/egon/<project>/home/`. With the range
  exhausted, `install` refuses. Checked: both users stay out of System Settings, a password
  check fails (`eDSAuthMethodNotSupported`), `sudo -i` ends in `/usr/bin/false`.
- **One group per project,** `_egon_<project>`, the primary group of both users.
- **Removing:** `absent` ends the users' processes (2.5), then `dscl . -delete`, the tool that
  made them. `sysadminctl -deleteUser` works too, without a prompt, but knows no `-keepHome` on
  macOS 15.7, keeps a home outside `/Users` anyway and prints warnings about FileVault.
- **`egon host`**, run by a person in a terminal, as root because it needs root: the shortcut
  `egon` runs `install`, `absent`, `stop`, `start`, `do` and `secret` through sudo by itself (2026-12-04). The
  skills show the command; no session ever runs it.

| Command                                | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `egon host install [--yes]`            | for the repository it is run in: first what it sees to itself (the person's own home closed, `node` and `claude` from Homebrew, §2.7), then the two users, the group, `/var/egon/<project>/` (the core's repository, `work/` for the agent's clones, `secrets/` with mode 0700 for the core user, `logs/`, the users' homes, `bin/egon` owned by root), the core's `egon.local.md`, the plugin at the pin for the core user, the sudoers file, the LaunchDaemon; it loads the daemon only once every secret is in place and the core user's `egon doctor` passes. Idempotent: what exists and is right stays |
| `egon host list`                       | every egon project on this Mac: users, daemon loaded or not; with sudo also the installed version and the last event                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `egon host stop [<project>]`           | stops one project's daemon (`launchctl disable` and `bootout`): the run ends with SIGTERM, everything else stays; it stays stopped after a restart too (Boris, 2026-12-05)                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `egon host start [<project>]`          | starts it again (`enable`, `bootstrap`), only once `egon doctor` passes as the core user, as `install` loads it; `install` leaves a stopped daemon stopped, `absent` clears the stop                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `egon host absent [<project>] [--yes]` | stops and removes the LaunchDaemon, the sudoers file, both users with their processes, the group and `/var/egon/<project>/`, after a list of what goes and a confirmation; unpushed work in the repository and the clones is named first                                                                                                                                                                                                                                                                                                                                                                     |
| `egon host do <command>`               | runs a command of egon as the project's core user, in its repository; a command that writes (`resume`, `update`, `cleanup`) stops the daemon first, which holds the run's lock, and starts it again after; `watch` follows the sessions, its output as it comes, until Ctrl-C; `run` is the daemon's                                                                                                                                                                                                                                                                                                         |
| `egon host secret <name>`              | puts `claude-token`, `app-key`, `telegram-token` or `uat <NAME>` from stdin into its file in `secrets/` (0600, the core user's); the value is never an argument                                                                                                                                                                                                                                                                                                                                                                                                                                              |

As built (Boris, 2026-12-03): `install` and `absent` list first and act only with `--yes`, as
`egon cleanup` does. The core's repository is a clone of the person's checkout at its
`origin/<base>`, with `origin` then on GitHub and the person's git identity; the core's
`egon.local.md` comes from the person's (`operation: autonomous`, the three secrets as `file:`
in `secrets/`, the app, Telegram with its `user_id` and `bot`, no local page). `install` refuses
without the app and Telegram, while another person's home under `/Users` is open to others, and
while `node` or `claude` is not on the daemon's PATH (`/opt/homebrew/bin` first) and Homebrew is
missing; the person's own home and the tools from Homebrew it sees to itself (§2.7). `doctor` warns when an attended
checkout polls the bot an autonomous project of the same repository polls too.

`/egon:setup` guides through it (Boris, 2026-12-03): it asks first whether egon runs attended or
autonomously, and `egon doctor --autonomous` names in the person's checkout, without sudo, what
`install` would refuse (the same list, from one function) and how far the project is. The skill
runs no `sudo` and no `egon host` command but `list`; the person runs the rest in their own
terminal. The project takes the Telegram bot of the checkout: one bot per repository and machine,
whoever runs it, never both at once.

From the first live attempt (2026-12-04, v0.10.0, the sandbox, a private repository):

- The core user has no gh login. Autonomous, git reaches GitHub with the app's installation
  token from the first fetch on, before the profile is read (`usesApp` needs no profile there):
  the git wrapper puts it as `GH_TOKEN` into every call that may reach a remote (`fetch`,
  `ls-remote`, `pull`, `push`) and brings none of its own, never into the agent's git. Before,
  the core's doctor failed on `git ls-remote origin` ("could not read Username"), and so would
  `egon run`. The core's doctor asks gh for no login and leaves out the shortcut: the daemon
  and `egon host do` start the core by its full path.
- **`egon host` in any folder** (Boris, 2026-12-10: on the second Mac, the person no longer knew
  which checkout they had set up from, and `egon host do status` in their home said "not inside
  a git repository"). Outside a repository, or in one without egon, the shortcut runs
  `egon host` with the newest egon Claude Code has installed on the Mac, from
  `installed_plugins.json`, and says which on stderr; in a repository with egon, its pin, as
  before. `egon host do`, `stop`, `start`, `absent` and `secret` without a project name take the
  Mac's one project outside a repository, and with several name them. The shortcut went to
  `egon-shim 4`, and with it the level to 3.
- egon runs as root with Homebrew's `node` first. sudo keeps the person's PATH: `host secret`
  without a prefix ran `node` through the person's mise shim, as root. The shortcut does it
  itself, `exec sudo PATH="/opt/homebrew/bin:$PATH" "$0" "$@"`, for `install`, `absent`, `do`
  and `secret`: the long command was one nobody could remember (Boris). A copy of the shortcut
  from before that has no sudo; `egon doctor` names it, and `egon host` says how to go on.
  The shortcut carries a number (`# egon-shim 2`; a copy without one is 1). `egon update` puts
  the template of the release it installed in place of a lower number, never of a higher one:
  one shortcut serves every project on the machine, each with its own pin (Boris, 2026-12-04).
- `install` names what the person runs next apart from its list, indented, one command a line,
  each install command with `--name` when the person gave one.
- `claude` was missing from Homebrew, the person's own home open: each a refusal and a round
  more. `install` now sees to both itself (§2.7).
- The second attempt (v0.11.0): the agent could not read the run state (§2.4), `install` left the
  core's plugin on the release before, and the core's doctor checked an old pin. Fixed in
  v0.11.1.
- The third (v0.11.1) ran: FR 0001 and FR 0003 were merged by the app, the question of 0003 was
  answered over Telegram, and the build session went on with it. 0.63 USD for both. Watching it
  wanted `egon watch` as the core, now `egon host do watch`. The answer seemed lost: Telegram
  showed only a toast and `run.log` nothing; now the chat gets a reply and `run.log` a line
  (ADR-008).

### 2.3 Secrets as files

The core user has no unlocked Keychain under launchd (ADR-006 §2.4). In
`.claude/egon.local.md` of the core's repository the values take the form `file:<path>`, for
`claude_token`, `app_key` and the Telegram token (`channels.telegram.token`). The core reads such
a file only when it belongs to the core user and has no rights for group or others (0600 or
0400), in a folder of the core user with none either (0700); it refuses a link, for the file and
the folder, opens the file without following one and checks it on the open descriptor. Otherwise
`doctor` and `run` refuse, before a byte is read. The path is absolute. Attended operation may
use files too; the Keychain stays its default (Boris, 2026-12-03). ACLs are not checked (Node
cannot read them): `egon host install` makes `secrets/` without one, and `chmod -N` removes
one. `egon host install` creates `secrets/` and says which file goes where; the person
pipes each value into `sudo egon host secret <name>` (from the Keychain, or the app's key file:
the same key as the machine's other projects, one key per machine, ADR-006 §2.4). The agent user can read none
of them (checked, D2; `doctor` checks it by trying, as the agent).

The secrets of `uat` (ADR-004 §2.2, Boris, 2026-12-11) are the core's like the others:
`secrets/uat/<NAME>`, a file with mode 0600 in a folder with 0700, which
`egon host secret uat <NAME>` makes and fills from stdin; `<NAME>` is the name of an environment
variable. The core alone reads them and puts them into the env of the remote `uat`, which runs
through sudo, where nobody but root reads it (2.5). The agent reads none of them, and `doctor`
checks these files too. A first draft let the agent read them (0640 for the group, for a
session's `egon exec uat`): that contradicted the rule above, which reads a secret only from a
folder without rights for the group, and gave every session the values (review, 2026-12-11).

### 2.4 The agent's own clones, no shared repository

Checked live (§2.9, A): with the first draft's shared `.git` (directories 2770, `umask 007`),
the agent

- could write `.git/config`; a `core.fsmonitor` it set there ran as the core at the core's next
  `git status`;
- could move `refs/remotes/origin/main`, the ref the core reads the profile from;
- could point `.git/worktrees/<id>/commondir` at a repository of its own; the core's
  `git status` in that worktree then ran the command from that repository's config as the core.

Modes do not close this: to commit at all, the agent must write objects, refs and the worktree's
own directory under `.git/worktrees/`. Hence:

- The core's repository belongs to the core user, with `umask 027` for everything the core
  writes: the group reads, never writes (checked, C9).
- The agent works in clones of its own, `/var/egon/<project>/work/<id>`, made by itself with
  `git clone --no-local <core's repository>`. `--no-local` goes through `upload-pack` like a
  fetch: no ownership check and no hardlinks to the core's files (C3b, C3c; a plain local clone
  refuses another user's repository, C1). That is Homebrew's git (2.56, checked); Apple's
  (2.39.5, Apple Git-154) refuses the clone as dubious ownership (the second Mac, 2026-12-05),
  so `install` takes git from Homebrew for the daemon and both users, as it does node and
  claude (§2.7). The agent updates its clone from the core with
  `git fetch origin` (C10b), and the core's own commits (finalize, catching up with the base)
  reach it that way.
- The core takes the result with `git fetch --no-tags <clone> +refs/heads/fr/<id>:<ref of its
  own>`. `upload-pack` runs no command from the agent's config (checked with `core.fsmonitor`
  and `uploadpack.packObjectsHook`, C8) and needs no `safe.directory` (C5). The core checks and
  pushes from its own repository and never runs git inside the agent's clone as itself; it does
  so only as the agent, through sudo (the crossings below), without the clone's `core.fsmonitor`
  and hooks, and treats what that git says about the clone as the agent's word.
- As built (Boris, 2026-12-03): two crossings per session. Before it, the clone takes the
  core's `fr/<id>` and `origin/<base>` under the same names and follows the core fast-forward;
  commits of a session the core has not taken yet (the run ended in between) come to the core
  the other way. After a build session, the core takes the clone's branch into its worktree, as
  long as its worktree is still where the session started; a review session must leave the
  clone as it found it. Everything else is for a person. A conflict round's merge is opened in
  the clone, where the session resolves it; the core's worktree never keeps a merge open.
  Profile commands, verify on the base (in a clone of the base) and the pick session run in the
  agent's clones as well. A session's own commands (`egon brief`, `exec`, `scope`, `weakening`)
  read the core's run state through `EGON_STATE` and never write it; `egon exec` logs into the
  clone's git directory. The session's settings (`claude --settings`) and its brief lie there
  too. So the run state of an autonomous project has folders 0750 and files 0640: the
  project's group reads it, never writes it. Attended it stays 0700 and 0600. A run fixes what
  a version before left private (live, 2026-12-04: "Refusing to read a file whose path could not
  be vetted", the pick session as the agent).
- The agent's `verify` result is the agent's word: a session could make the clone look clean
  while it is not. The core checks scope, commits and the agent configuration in its own
  repository; the required checks of the merge gate on GitHub stay the proof the code holds.
- No `safe.directory` on this path. Where one is needed: `<repository>/.git` for clone and
  fetch, the work tree for commands in it; git matches `/var/…` to `/private/var/…` (A2, A3, C2).
- The core removes a clone as the agent, through sudo (N3). The agent's npm works there with
  its cache in its own home (N1).
- Claude Code's configuration for the sessions (`CLAUDE_CONFIG_DIR`, ADR-002 §2.5) lies under
  the agent's home, so the transcripts are the agent's; the core reads a session's output from
  its stdout.
- Attended operation takes the same way (Boris, 2026-12-03): the agent is the core's own user,
  nothing goes through sudo, and the clones lie under `.egon/work/` next to the core's worktrees
  in `.egon/worktrees/`. One way means the clones run every day where a person watches, before
  they run where nobody does; the price is a second copy per FR. `operation: autonomous` turns
  on the agent user, derived from where the repository lies (`/var/egon/<project>/repo`).

### 2.5 sudo

- `/etc/sudoers.d/egon-<project>`, installed only after `visudo -cf` passed (a broken file there
  breaks sudo for everyone), one rule: `_egon_<project> ALL=(_egon_<project>_agent) NOPASSWD:
  ALL`. No `env_keep`: the rule `ALL` implies `SETENV`, so the core passes exactly the names of
  a session's env with `--preserve-env=<names>`, also names no list knows (E2, E3), and a
  profile's `env_pass` needs no change to the sudoers file. Since 2.13 this holds only where a
  Mac has no wrapper yet (below level 8); with one, the agent's commands go through it and need
  its `env_keep` list. The names are on the command line, the values in the env: `ps` shows the
  names only.
- macOS's sudo keeps the caller's `HOME` (E1): the core sets `HOME` and `TMPDIR` to the agent's
  own and passes them; sudo sets `USER`, `LOGNAME` and `SHELL`.
- Since 2.13: agent commands go through a wrapper of root's, which moves them into the agent's
  own launchd domain, with a second rule and an `env_keep` list instead of `SETENV`.
- The core may run anything as the agent and nothing as root, the owner or any other user; the
  agent may run nothing through sudo (S3 to S6).
- Nobody but root reads the environment of a process the core starts through sudo, not the core,
  not the owner, not even the agent's own processes (V1, V2, V3, V5): a profile command cannot
  read a session's token with `ps`.
- The core cannot signal the agent's processes (V4). It stops a session through its sudo: TERM
  to sudo's process group, which sudo passes on (L, three runs). After every session the core
  ends whatever the agent left: `sudo -n -u <agent> /bin/kill -KILL -1` (K1; exit 137, because
  `kill` ends itself too). Apple's per-user agents (`distnoted`, `cfprefsd`, `lsd`, `trustd`,
  `secd`) end with it, and launchd starts them again on demand; they are not the session's.

### 2.6 launchd

- One LaunchDaemon per project, `/Library/LaunchDaemons/works.egon.<project>.plist`, with
  `UserName` and `GroupName` of the core user, `WorkingDirectory` the core's repository,
  `ProgramArguments` the shortcut `egon run` (the pinned version), `EnvironmentVariables` with
  `PATH`, `Umask` `"027"` (a string, read as octal), `KeepAlive` and a `ThrottleInterval` of five
  minutes: a run that ends on `Failed` or a halt is refused again at once and does not spin
  (ADR-005 §2.3). Standard output and errors go to `logs/`.
- launchd sets `HOME`, `USER`, `SHELL` and `TMPDIR` of the core user, and `PATH` to
  `/usr/bin:/bin:/usr/sbin:/sbin` only, hence `EnvironmentVariables` (checked).
  `ThrottleInterval` counts from the previous start: a job that ended after 2 s started again
  10 s after its start (L8).
- `launchctl bootout` returns at once; launchd sends TERM, the core passes it to its sessions
  (2.5), and nothing of a session is left (L6).
- With `local` in `test_env` the core runs `down` on TERM, with a limit of 60 seconds
  (ADR-004 §2.2). launchd sends KILL after `ExitTimeOut`, which is "system-defined" unless set
  (`man launchd.plist`), so the plist sets 90 seconds (2026-12-11): 10 for the end of the
  instance's group, 60 for `down`, 20 to spare. A changed plist raises the level (2.11).
- `claude -p` as the agent, started by the core under launchd with the token from the core's
  file, without any login session, Keychain or `~/.claude`: answered in 2 s (L3).
- It runs from boot, without anyone logged in.
- `operation: autonomous` in the core's `egon.local.md`: at least one channel besides the
  terminal (ADR-008), in practice `telegram`; no local page, no macOS notifications; `run` opens
  no browser.
- As built (Boris, 2026-12-03): with `operation: autonomous` the run always watches and never
  ends on its own. A refusal (a halt, an FR on `Failed`) and an end are said once and looked at
  again every two minutes, instead of a new start and the same notice every five minutes.
  `sudo egon host do resume` stops the daemon, resumes, and starts it again.
- The daemon follows the pin itself (Boris, 2026-12-06): when the base pins another release
  than the one running, the run installs exactly that release in the core's clone, as the core
  user (`claude plugin marketplace add <repo>@<tag>`, `plugin update`, as `egon update` does),
  says so (Telegram: the release), and ends; launchd starts the new one. The decision stays a
  person's: a code owner merged the pin PR that `egon update` opened, and the daemon never
  installs a newer release than the pin nor opens a pin PR. It follows only a release of the
  repository its marketplace was registered from (`known_marketplaces.json` of the core user);
  a pin that names another repository, or none it can read, is a person's to install with
  `egon host do update`. A pin back to an older release it follows, as a code owner's rollback.
  No root: the shortcut in
  `/var/egon/<project>/bin` is root's and stays. An install that fails is said and the run
  waits; `egon host do update` is the way by hand. Before, a raised pin stopped the run until a
  person ran `egon host do update`.

### 2.7 Binaries and the people's homes

- Checked (H1): the owner's home had mode 755; the agent could read `~/Apps` (every project's
  code), `~/.gitconfig` and `~/.docker/config.json`, and ran `claude` from `~/.local`. A user of
  its own closes H1 only where people's homes are closed to others.
- `egon host install` refuses while another person's home under `/Users` can be read by
  others, and names `chmod o-rx <home>`; the core's `doctor` says the same. The home of the
  person who runs it (`SUDO_USER`, the same folder as `/Users/<name>` whatever its case) it lists
  and closes itself with `--yes` (Boris, 2026-12-04).
- `claude` and `node` come from outside any person's home, for both users: Homebrew
  (`brew install node`, `brew install --cask claude-code`, `/opt/homebrew/bin`). The cask
  follows the native install by a few versions (2.1.330 against 2.1.334 on 2026-12-02; 2.1.332
  against 2.1.335 on 2026-12-04). `DISABLE_AUTOUPDATER=1` for both users; egon's nightly job
  updates them (§2.10). Where one is missing, `install` lists it and gets it with `--yes`, before the plugin
  needs `claude`: Homebrew refuses root (`brew.sh`, "Running Homebrew as root is extremely
  dangerous"), and `brew as-brew-user install --yes <formula>` is its way from an
  administrative script (Homebrew 7.0.19, `brew help as-brew-user`): it runs as the owner of
  the prefix, with that owner's home and a clean environment. It trusts the prefix owner as
  root does already, whose `node` egon runs on. Without Homebrew, `install` refuses and names
  https://brew.sh (Boris, 2026-12-04). Only Apple silicon's Homebrew counts (`/opt/homebrew`);
  one in `/usr/local` on an Intel Mac is not on the daemon's PATH, and the refusal says so.
- The cask's lag is by design (code.claude.com, Setup, read 2026-12-07): `claude-code` follows
  Claude Code's stable channel, about a week behind the newest release and without releases
  with major regressions; `claude-code@latest` would follow the newest. Homebrew installs never
  update themselves; since §2.10 egon's nightly job does.
- The plugin: the core user installs it, `claude plugin marketplace add` and
  `claude plugin install` without a login (P1, P2); its files have mode 0640, the agent reads
  them for `--plugin-dir` and cannot change them (P4, P5).

### 2.8 Several projects on one Mac

- Each project is a pair of users, a daemon and a directory; they share nothing but the Mac, the
  app's key (one per machine), Homebrew's binaries, the Claude subscription and, where their
  local tests use Docker, the Mac's one Docker VM (2.12).
- The subscription's limits are shared: several sessions at once may hit them. A limit across
  the Mac's projects is a later step, when it shows up.

### 2.9 Checked live

On 2026-12-02 on the owner's Mac (macOS 15.7.4, sudo 1.9.13p2, git 2.56.0, Claude Code
2.1.334), three runs of `test/live/host-probe.sh` as root with a test pair `_egon_probe` and
`_egon_probe_agent`; the IDs above (U, D, S, E, V, H, A, C, N, K, P, L) are the probe's. Every
run removed what it made. Not checked: the start at boot; two projects side by side; an FR from
start to merge under the two users, which is the live run with the sandbox at the end of phase 3.

### 2.10 The tools stay current

Boris (2026-12-07): egon updates the binaries it runs on itself, and the person always hears
how it went, a failure too.

- **One job per Mac,** not per project, because the projects share Homebrew's binaries (2.8):
  `/Library/LaunchDaemons/works.egon.tools.plist`, every night at 03:30
  (`StartCalendarInterval`; a Mac asleep then runs it when it wakes), with `UserName` the owner of
  Homebrew's prefix. No root and no sudo rule: Homebrew runs as its owner, as `install` already
  lets it (2.7). `install` sets the job up with the first project, `list` shows it and its last
  night, and `absent` of the last project removes it. A Mac set up before needs
  `egon host install --yes` once: the daemon follows a pin without root (2.6); 2.11 says when.
- **Its script is root's:** `/var/egon/_tools/egon-tools.mjs`, mode 0755, copied from the release
  that installed it and numbered like the shortcut (`// egon-tools 1`); `install` puts its own in
  place of a lower number, never of a higher one. It runs on Homebrew's `node` and imports
  nothing. Not chosen: the daemon updating through a sudo rule, or the job running the egon the
  core has: that egon lies in the core user's home, and code a core user can change must never
  run as root or as Homebrew's owner. Its reports lie in `/var/egon/_tools/state/`, the owner's,
  0755: `status.json` and `update.log`, the output of the last night. The `_` keeps them apart
  from the projects, whose names have none. Since 2026-12-22 (Boris) the folder of the claims,
  `/var/egon/_tools/busy/`, lies beside them, root's, 0755, and in it one file per project,
  `busy/<project>`, that project's core user's, 0644: so only that project's run writes it, and
  every user of the Mac reads it. `install` makes the folder and the file of its project, `absent`
  removes the file, and with the Mac's last project the folder goes too. A claim is what a job
  that is not the project's can tell by whether the project is busy: one JSON object with the
  run's process ID (`pid`) and since when (`since`); an empty file is no claim. The run sets it
  when a look takes up work, before it drives an open FR and before it verifies the base for a new
  one. It clears it before it pauses until its next look, while it waits for a person's answer,
  when it starts and when it ends, by a result, an error or a signal. A run that was killed leaves
  a claim whose process is gone, by which a reader tells it from a live one. Without the file the
  run works all the same, and an attended run claims nothing.
- **What it updates:** `brew update`, then the cask `claude-code`, `git`, and `node` within its
  major. A new major of `node` (the formula follows the newest) waits for a person: a project may
  not accept it (egon.works on 2026-12-07: `engines` with `engine-strict` refused Node 26, and no
  FR started). A formula a person pinned (`brew pin`) stays as it is. `bun` likewise, within its
  major, where `install` got it for a Bun project (Boris, 2026-12-13, FR 0022: a project with
  `bun.lock` or `bun.lockb` at the root of its base); a report of a job before `egon-tools 2`
  names no `bun` and is read all the same.
- **It waits while a project is busy** (Boris, 2026-12-22, FR 0048; until then "Nothing stops for
  it", and the night upgraded whatever the projects did). With something to upgrade, the job looks
  at the claims first. While one names a process that exists, whichever user's, it upgrades
  nothing and looks again every 5 minutes, for up to 3 hours; then it leaves the upgrades to the
  next night and says so in its report (`waited`). A run that only waits claims nothing, and a
  project without a claim file counts as not busy. Once no claim counts, the job upgrades what it
  found and looks at no claim again. So for a run that takes up an FR while an upgrade is under
  way, what held before still does: a new `claude` or `git` takes effect from the next session or
  command. `node` within its major keeps its ABI. The daemon itself goes on on the `node` it
  started with; once no FR is open and Homebrew's `node` is another, the run ends and launchd
  starts it on the new one.
- **The report goes to the person every time something happened.** Each daemon reads
  `status.json` at every look and says a new report once over its channels: what was updated
  (from, to), what failed (the tool and the step; brew's output stays on the machine, ADR-008),
  and a new major of `node` that waits, with the command (`brew upgrade node`, as Homebrew's
  owner). A night that upgraded nothing because a project stayed busy is told too: the tools it
  left, how long it waited, and whether this project was busy, never with another project's name.
  A night with nothing to update says nothing. As long as a major waits or the last night
  failed, every `egon host` command says so first, and so does every start of the run in its
  log, so it is not lost.
- **A new `claude` is checked before egon goes on with it.** When `claude --version` at a look is
  not the last version that passed, the run takes up no FR, a new one or an open one, until one
  real session as the agent passes, as `egon doctor --live` runs it: it starts, answers with
  structured output and loads nothing beyond egon. A failure is said once and tried again every
  30 minutes. An FR the run is driving between two looks goes on with the new `claude`. The check does not probe
  the deny rules (`test/live/probes.ts` stays a person's); autonomous, the users of 2.1 are the
  first barrier.
- **A new `git` is checked before egon goes on with it** (2026-12-22, FR 0045: on a project's Mac
  the night's job had upgraded `git`, the first fetch with the new one hung, and every start of
  the run ended at it for ten and a half hours). When `git --version` at a start of the run or at
  a look is not the last version that passed, the run takes up no FR, a new one or an open one,
  until one fetch of origin passes, made as the run makes every fetch of origin: through the
  core's git wrapper, in the core's repository, with the app's token and the same time limit. A
  failure is said once and tried again every 30 minutes; a `git` that does not answer for its
  version has failed without a fetch. An FR the run is driving between two looks goes on with the
  new `git`. The check comes before the look's own fetch, and so before the pin and the night's
  report, which need origin; the check of `claude` comes after it. It needs no session and no
  token of Claude, and it does not find out why a fetch fails.
- Not chosen: a job that finds out by itself whether a project is busy, so the run says it (the job
  cannot read the projects' run state, and the process table gives no rule: helper processes of
  the projects' users live for days, and a profile command can be any program); taking a new major
  of `node` by itself. Left for later: a job that asks a run to pause between two FRs, should a
  queue be busy night after night, and keeping the old version of a tool for a day.

### 2.11 What `install` sets up has a level

Boris (2026-12-08): the daemon follows a pin without root (2.6), so what `egon host install`
sets up as root stays as an older release made it: the sudo rule, the LaunchDaemons, the
project's shortcut and the job of the tools. The person must hear when a release needs
`install --yes` once more, not find it out.

- **A release says its level** in `templates/host-level`, a number. `install` writes it into the
  marker of both LaunchDaemons (`egon host install, level 3`), which every user may read; a plist
  from before levels counts as 1, a missing one as 0. A project's level is the lower of its own
  LaunchDaemon and the job of the tools.
- **A test keeps it honest:** `test/host-level.test.ts` holds a fingerprint of what install writes
  as root (the sudo rule, both plists, the shortcut, the job's script) and fails until the level
  goes up when any of it changes. What it does not cover (users, folders and their modes) raises
  the level by hand.
- **Who says it,** each without sudo, with `egon host install --yes` in the project's checkout as
  the way, which keeps everything else:
  - `egon update`, after it installed a release, when this Mac runs the repository autonomously
    below that release's level: a step of its own under "Your turn", as it names other clones;
  - the daemon, against its own release: once over its channels, and at every start of the run;
  - every `egon host` command but `install`, for the whole Mac, naming the projects behind first.
- The first `install --yes` after a new level writes the project's LaunchDaemon again, and with
  it stops and starts the daemon, as for any plist that changed.
- **`install` runs as the pinned release.** It sets the Mac up as the egon it runs: the person's
  own, which only `egon update` raises, while the daemon follows the pin itself. So `install`
  refuses when the person's egon is another release than `origin/<base>` pins, and when that pin
  is older than what the core runs already: a checkout that has not fetched since. The daemon
  and its notice name `egon update` before `install --yes`. Live on 2026-12-11: a person's
  v0.20.0, in a checkout whose `origin/main` still pinned v0.20.0, set a daemon on v0.28.0 back
  to v0.20.0; the core's doctor then kept the daemon from loading anew. A pin lowered on GitHub
  on purpose the daemon follows itself.

### 2.12 Docker for the agent

Boris (2026-12-11): the local tests run the way the CI builds, with Docker where the project uses
it (ADR-004 §2.2), autonomous too. Changed the same day after an independent review of the draft;
the way decided the same evening after a proof of concept on the Mac mini, and how it runs
under launchd checked by a probe (`test/live/docker-probe.sh`; both in CLAUDE.md).

- On a Mac, Docker runs in a Linux VM of one user (Docker Desktop, Colima), and its socket lies
  in that user's home: `~/.docker/run/docker.sock` for Docker Desktop, with `/var/run/docker.sock`
  as an option; `~/.colima/<profile>/docker.sock` for Colima, moved with `COLIMA_HOME`. Whoever
  reaches the socket commands the VM and everything it mounts; Docker's own documentation says
  that its group "grants root-level privileges to the user" (Linux post-installation steps).
  Both share the person's files with the VM by default: Docker Desktop `/Users`, `/Volumes`,
  `/private`, `/tmp` and `/var/folders`, Colima the home, writable (their docs, read
  2026-12-11). So the agent never gets the person's Docker, and a person's Docker never gets the
  agent's users in its group.
- **One Docker VM for egon per Mac, for all its projects,** that mounts nothing of the Mac: a
  Lima VM of its own from Lima's rootless `docker` template, made with `--mount-none`
  (`mounts: null`; in Colima `mounts: []` is the default and mounts the home). A container then
  reaches no file of the Mac: the agent builds images from its clone (the
  build context goes through the socket) and starts containers whose ports the core reaches on
  `127.0.0.1`. A bind mount of the worktree, as a Compose file for development has it, finds an
  empty folder in the VM; `up` builds what it runs into the image, as the CI does.
- **A rootless Docker daemon per project in that VM** (Boris, 2026-12-11, decided after the
  proof of concept held). Each project gets a Linux user in the VM with a daemon of its own
  (`dockerd-rootless-setuptool.sh install`, `loginctl enable-linger`, so it starts when the VM
  boots), and its agent reaches that daemon's socket and no other. Images, volumes, containers
  and the build cache are the project's own, and a container is root only in the project's own
  user namespace, not in the VM. Colima is not used: it documents no rootless Docker, and it
  forwards a published port to every interface of the Mac.
- **The way to each daemon goes through a socket of root's and a proxy as the project's user**
  (Boris, 2026-12-11, after a security review of the first build and a second proof of concept,
  `test/live/docker-proxy-probe.sh`, CLAUDE.md). Lima forwards `/run/egon/<project>/docker.sock`
  to a socket on the Mac (`portForwards`, `guestSocket` and `hostSocket`): a socket unit of the
  VM's systemd, in a folder of root's, that only Lima's user may open. Each connection goes on
  through `socat` as the project's own user to its daemon's socket, `/run/user/<uid>/docker.sock`.
  The first way forwarded that socket itself, with an ACL for Lima's user: but the project
  controls its runtime folder (a container of its own daemon reaches it through a bind mount),
  so it could replace the socket with a link to another project's, and Lima's user, which the
  ACLs let into every project's folder, followed it into that project's daemon; a link to a
  daemon of Lima's own user, which is sudo's in the VM, would have made it root there. Now a
  link reaches only what the project's user may reach anyway. Lima's docker template sets up
  such a daemon for its own user at every boot; egon's VM leaves that provision and its probe
  out. `socat` passes what `systemd-socket-proxyd` lost (the output of containers, stdin to its
  end and the output after it, a 20 MB build context, `exec`, `compose up --wait`).
- **The fallback, not needed: one daemon for all** (accepted by Boris, 2026-12-11, should the
  proof of concept have failed; a VM per project stays too much). The agents are then in a group
  that may use its socket, and more remains than the first draft said: through the daemon, one
  project's agent reads another's images, volumes, containers and build cache (`docker save`,
  `docker cp`, `docker exec`), so its code and its test data, can stop its containers, and can
  leave an image under a tag that a later build takes without pulling. It reads no file of the
  Mac. This softens 2.1 and 2.8 for what lies in Docker. A project that cannot bear it uses
  `local` without Docker, or `remote` only.
- **Either way** each project gets its `DOCKER_HOST` from what `install` set up: the socket in
  the project's folder of egon's layout, the way the core finds its secrets (Boris, 2026-12-11),
  never a path of a person's Docker; going from one daemon to one per project changes the setup
  only;
  and an instance's name carries the project (`EGON_INSTANCE`, ADR-004 §2.2), or two projects'
  FRs with one ID would be one Compose project.
- **A published port stays on the Mac.** Docker publishes a port without a host address on every
  interface, and Colima forwards such a port to every interface of the Mac (its
  `environment/vm/lima/yaml.go`, read 2026-12-11; Lima alone forwards to `127.0.0.1`). The
  daemon in egon's VM binds published ports to loopback by default (`"ip": "127.0.0.1"` in its
  `daemon.json`), whatever a Compose file says. On `127.0.0.1` of the Mac every account reaches
  it, the agents of other projects too, as it reaches an `up` that runs as a plain process: the
  core and `uat` need it there (ADR-004 §2.2). So a local instance holds test data from the
  worktree only, and its `uat` gets no secret (review, 2026-12-11).
- **The VM never fills the disk** (Boris, 2026-12-11). `down` removes an instance after its
  cycle (ADR-004 §2.2). A job every night, in the manner of 2.10, prunes in every daemon what
  costs nothing to make again: stopped containers, images without a tag, and every unused
  volume, named ones too (`docker volume prune --all`; `docker system prune` leaves named
  volumes, Docker Docs, "Prune unused Docker objects"). Unused images and the build cache go
  only when less than a tenth of the VM's disk is free (`docker image prune --all`,
  `docker builder prune`); the build cache also has a cap (`builder.gc` in the daemon's
  `daemon.json`, Docker Docs, "Build garbage collection"). By space, not after every cycle: the
  layer cache is what keeps the next cycle short, a seeded database among it. Not by age either
  (Boris, 2026-12-11, on a second read): `until` compares an image's creation time, not its last
  use (Docker CLI reference, `image prune`, read 2026-12-11), and a base image from a registry
  was made upstream, mostly weeks before; as `down` removes every container after its cycle, it
  would go every night, and the day's first cycle would pull it again. It never touches a
  running container. `egon doctor` warns at the same tenth, by the free space at that moment, and
  the report of the night says what failed (2.10).
- Not chosen: a VM per project (each holds memory of its own; Boris: overkill); the person's
  Docker with the agents in its group (the VM mounts the person's files).
- **Checked in the proof of concept** (2026-12-11, CLAUDE.md): two rootless daemons in one Lima
  VM without mounts, each with its own data, started again after a reboot of the VM; each
  socket on the Mac reaches its own daemon; one project sees none of the other's images,
  containers or volumes; a container finds no `/Users`; a published port answers on
  `127.0.0.1` of the Mac and not on its other addresses; `docker compose up --build` of a small
  web app runs. Not checked: a database with a named volume.
- **How it runs, checked by a probe** (`test/live/docker-probe.sh`, 2026-12-11, CLAUDE.md):
  - **A hidden user of egon's owns the VM, one per Mac** (`LIMA_HOME` in its home), and a
    LaunchDaemon of egon's own keeps it running without anyone's login: `UserName` of that
    user, `limactl start --foreground`. It works with Lima 2.0.3; `limactl autostart
    --condition=boot` (Lima 2.2) is not needed, and egon runs with older setups (Boris,
    2026-12-11). `limactl` refuses root, so everything of the VM runs as its owner.
  - **The socket of each project on the Mac** lies in a folder of its own, the owner's, with the
    project's group: macOS gives the socket that group, and an inheritable ACL on the folder
    (`file_inherit`) gives the group read and write on it, also on the socket Lima makes again
    after a restart. Lima makes it 0600 whatever the `Umask`. The project's agent reaches its
    daemon, nobody else does, and nobody but the owner reads the VM's files.
  - A database with a named volume runs, and its data outlives the container; root on the Mac
    reaches every project's daemon. The nightly prune needs no root on the Mac, though (Boris,
    2026-12-11): the VM's owner is root inside the VM and reaches every daemon there through
    `limactl shell`, so the job runs as the owner, its script root's, as in 2.10.
  - Not tried: a reboot of the Mac (a restart of the daemon was).
- **The VM is as small as its projects need** (Boris, 2026-12-11). A project whose `up` uses
  Docker says so in its profile, with what its instance needs (`instance`, ADR-003 §2.2; default
  1 CPU, 1 GiB memory, 10 GiB disk); only such a project gets a daemon, and one with `local` as a
  plain process costs the VM nothing. `egon host install` sizes the VM from every project on the
  Mac with `instance`: memory 1 GiB for
  the VM and its daemons plus the sum of the projects', disk 10 GiB plus the sum, CPUs the most
  any one project needs (the CPUs are shared, the memory is not). One project with the defaults
  gives 1 CPU, 2 GiB and 20 GiB. Lima grows a disk and never shrinks it, so the disk only grows.
  `install` and `absent` restart the VM when they change its size or its `portForwards` (a new
  forward takes effect only at a start), so adding or removing a project restarts it. A restart
  ends the instances that are up; a person runs `install` and `absent`, so a person picks when.
- Then `egon host install` sets it up and `egon doctor` checks it. Until then an autonomous
  project uses `local` without Docker (a dev server as a plain process) or `remote` only.
- **What `egon doctor` checks of it, as it is now and without root** (FR 0036). It asks launchd for
  the VM's service (`launchctl print system/works.egon.vm`, which any user may): the socket on
  the Mac proves nothing, Lima makes it at every start. It asks the project's daemon as the agent
  (`docker info`). Then one container of `busybox` in that daemon, without a network, removed
  when it ends, with the VM's root bound read-only, reads two things: the VM's mounts, of which
  one of the type `virtiofs`, `9p` or `fuse.sshfs` is a file of the Mac and an error, and the
  free space below `/home`, which the night measures too. An answer without the VM's root or
  without the disk is a VM that could not be asked, never one without a mount: doctor then warns,
  the mounts are not checked, and the disk is the last night's report's, with its age. The image
  stays in the project's daemon.
  It does not ask `limactl`, which would know both: nobody but the VM's owner may. `LIMA_HOME`
  lies in the owner's home (0700), `limactl` refuses root, and the core's sudo rules (2.5) reach
  its agent only. A rule, a service or a socket for the question would open a way to the VM that
  holds every project's daemon.

### 2.13 The agent's own launchd domain

**Accepted** (Boris, 2026-12-21, #110), proposed the day before; checked live on the Mac Studio
by eight probes (LD1 to LD8 below), built on 2026-12-21. Not yet run in an autonomous FR.

**Context.**

- An FR of a client project blocked with stop 4 (2026-12-20, autonomous on the Mac Studio): the
  headless shell of Playwright's Chromium (revision 1260) ended with SIGTRAP (exit 133) for the
  agent, also started by hand without Playwright, with `bootstrap_look_up
  org.chromium.Chromium.MachPortRendezvousServer.<pid>: Unknown service name (1102)`. The daemon
  is a LaunchDaemon (2.6); whatever it starts, through sudo too, lies in launchd's system domain
  (`launchctl managername`: `System`), where a user without root registers no Mach service. sudo
  changes the user, never the bootstrap namespace.
- So a browser never ran in an autonomous run: Playwright against the instance (ADR-004 §2.8)
  and the screenshots of `uat` (ADR-007 §2.4) ran attended only, in a person's login. It is not
  only browsers: whatever registers or looks up a per-user Mach service fails the same way.
- launchd has three kinds of domain: `System`; `Background` (`user/<uid>`), a user's services
  without a login; `Aqua` (`gui/<uid>`), only with a login and the WindowServer.

**What each domain gives the agent** (LD1, root moving the agent there with `launchctl asuser`):

| Service                                    | `System` (today) | `user/<agent uid>` | `user/<core uid>`    |
| ------------------------------------------ | ---------------- | ------------------ | -------------------- |
| Playwright's headless shell, `--dump-dom`  | exit 133 (LD3)   | the DOM            | the DOM              |
| Chrome for Testing, `--headless=new`       | not checked      | exit 0, no DOM     | the rendezvous error |
| Google Chrome, `--headless=new`            | crashed (FR)     | exit 138 (display) | exit 138 (display)   |
| `defaults` (cfprefsd), `xcrun simctl list` | not checked      | yes                | yes                  |
| `security list-keychains`                  | not checked      | yes (empty)        | yes (empty)          |
| `pbcopy`/`pbpaste`                         | not checked      | no (Aqua only)     | no                   |

Playwright's `chromium.launch()` headless takes the headless shell; that is what the FR used. Its
Google Chrome (Playwright's `channel: 'chrome'`) crashed in `System` the same way, by the FR's
report; no probe ran it there.
Through Playwright 1.66.1 under Bun, in `user/<agent uid>`, both the headless shell and `channel:
'chromium'` (Chrome for Testing in the new headless mode) loaded a page and ran its script (LD7):
the bare `--dump-dom` of the table is no measure of the new mode.

**What does not work, and why** (LD3 to LD5):

- **The agent or the core moving itself:** from the daemon's context, the agent's own `launchctl
  asuser <its uid>` fails with "Could not switch to audit session … Operation not permitted", the
  core's with "Failed to get user context". Moving into a user domain takes root, every time.
- **The core's domain for the agent:** half works (table, LD1), and a domain shared by two users
  would let the agent register Mach services the core looks up (inferred, not checked).
- **`launchctl asuser` itself in the sudo rule** (`^asuser <uid> /usr/bin/sudo -n -u <agent>(
  --preserve-env=…)? -- .+$`): sudo matches the arguments joined by spaces, and `launchctl` reads
  the uid leniently. `launchctl asuser "<uid> /usr/bin/sudo -n -u <agent> --" /usr/bin/id` passed
  the rule and ran `id` **as root** (LD4). A rule without a regular expression matches the joined
  arguments the same way.
- **A shell wrapper with `SETENV`:** with `SHELLOPTS=xtrace` and `PS4='$(…)'`, in the
  environment with `--preserve-env` or on sudo's command line, the wrapper's shell ran the
  payload **as root** before its first line (LD5). `SETENV` passes what sudo otherwise removes.

**Decision.**

- Every command the core starts as the agent (sessions, profile commands, `egon exec`) runs in
  `user/<agent uid>`, through a wrapper `/var/egon/<project>/bin/agent-exec`: root's, 0755, in
  root's folder (2.6), the agent's name and the names sudo keeps written in
  (`templates/agent-exec`). It takes the names to pass (`-` for none), `--`, and the command;
  it uses only bash's builtins and absolute paths. In short:

  ```sh
  #!/bin/bash -p
  # -p: bash ignores SHELLOPTS, BASHOPTS, BASH_ENV, ENV and functions from the environment.
  set -f
  agent='<agent>'; keep='<the names of env_keep>'
  # -- and a command, else exit 64; then the names, unless -:
  ( LC_ALL=C
    case $names in '' | *[!A-Za-z0-9_,]* | ,* | *, | *,,*) exit 1 ;; esac ) || exit 64
  # each name must match an entry of keep (EGON_* as a pattern), else exit 65 with
  # "egon host install --yes"
  uid=$(/usr/bin/id -u "$agent")
  exec /bin/launchctl asuser "$uid" /usr/bin/sudo -n -u "$agent" "--preserve-env=$names" -- "$@"
  ```

  The check runs in a subshell under `LC_ALL=C`: under `de_CH.UTF-8` and `en_US.UTF-8`, bash
  3.2's `[!A-Za-z…]` lets `É` through (checked on the Mac Studio), and the agent keeps its own
  locale. `set -f`: `EGON_*` stays a pattern, whatever files lie in the folder.

- A second rule in `/etc/sudoers.d/egon-<project>`, **without `SETENV`**, and an exact list of
  the names sudo keeps for the wrapper alone:

  ```text
  Defaults!/var/egon/<project>/bin/agent-exec env_keep = "<names>"
  _egon_<project> ALL=(root) NOPASSWD: /var/egon/<project>/bin/agent-exec
  ```

  The names are every name the core puts into an agent's env, as one list in the code
  (`agentKeepNames` in `core/env.ts`: the base, the core's fixed values, git's, the Claude
  values, the stage's Docker and `BASH_MAX_TIMEOUT_MS`), `EGON_*`, `LC_*` and git's config by
  index as sudo's wildcards, and the profile's `env_pass` and `uat_secrets`. sudo's default `env_check`
  still drops an `LC_*` value with `/` or `%` (`man sudoers`). The values stay in the env;
  `ps` shows the names only, as before (2.5). A value is data: `$(…)` in a kept name stayed
  text (LD6).
- **What root sees.** The kept values reach root's processes before the drop to the agent: the
  wrapper's bash, `/bin/launchctl` and the inner `/usr/bin/sudo`, which run with the real user
  root and so are not restricted like a set-user-ID program (`issetugid`). So a name `env_pass`
  or `uat_secrets` gives must have the shape `^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$`, upper case only,
  which leaves out the mixed-case names Apple's libraries read (`Malloc*` of libmalloc, such as
  `MallocLogFile`, which writes to a path; `NS*`, `CF*`); and never one a shell or the loader
  reads, nor one libc, CoreFoundation, the Objective-C runtime or sudo reads in root's
  processes: `SHELLOPTS`, `BASHOPTS`, `PS4`, `BASH_ENV`, `ENV`, `BASH_FUNC_*`, `IFS`, `CDPATH`,
  `GLOBIGNORE`, `POSIXLY_CORRECT`, `DYLD_*`, `LD_*`, `TZ`, `PATH_LOCALE`, `NLSPATH`,
  `CFFIXED_USER_HOME`, `OBJC_*`, `SUDO_*` (the last five from the reviews of the build). `TZ`
  is out of the profile's list; sudo's own `env_check` still passes a `TZ` it judges safe (no
  `..`, a path below zoneinfo). `install` refuses such a name before
  it makes anything, and doctor names it (`agentKeepProblem`); an attended project's profile
  keeps the rules it had. `bash -p` ignores the first ones should one get through all the same
  (LD6, checked as root with a control). The core's own names reach root too: `PATH` (the
  wrapper uses builtins and absolute paths only), and `HOME` and `TMPDIR` in the agent's home,
  where root's `launchctl` or `sudo` would write nothing (not checked). This part is a list, and a list can
  miss a name a root program reads; the broker below has no such part.
- **`env_pass` and `uat_secrets` are now in a root file:** a name the profile adds needs `egon
  host install --yes` once more, and so does a release that passes a new name of its own (the
  level then goes up anyway: the fingerprint holds the list). The run compares the wrapper's
  list with what this release and the profile pass at every look at the queue, with the
  wrapper's wildcards, and while one is missing it goes on with no FR, the open one included
  (its steps run through the wrapper too, as with a local env file), and says so once (waiting
  `agent_exec`, with install as the way, or the profile where a name may not be kept at all);
  the wrapper itself refuses a
  command with a name it does not keep (exit 65) instead of sudo dropping it unseen; doctor names
  it (area `agent domain`, which also asks the agent's commands for their domain). Before, the
  rule `ALL` with its implied `SETENV` took any name (2.5).
- **Order in `install`:** the wrapper is written after the rule that lets the core run it, and
  removed again when `install` removes a rule that failed `visudo -c`: the core uses the wrapper as
  soon as it exists, and without its rule every command would fail.
- **A Mac below level 8** has no wrapper: the core finds none and runs the agent's commands
  through `sudo -u` as before, in `System`, without a browser; doctor warns, and the level's
  notice (2.11) names `install --yes`.
- The first rule (`ALL=(<agent>) NOPASSWD: ALL`) stays, for what needs no domain: `sweep`'s `kill
  -KILL -1`, `install`'s writes as the agent. `kill` ends a user's processes whatever their
  domain (LD8, with `pkill` as the agent).
- What `install` writes as root changes: the level goes up (2.11).
- **Persistence:** in its domain the agent registers no launchd job: `launchctl bootstrap
  user/<uid>` with a plist in `/tmp` or in its home ended with "Input/output error", `load -w` and
  `submit` failed, and nothing of its own was left in the domain (LD5). A process it leaves in the
  background lives on, as in `System`; `sweep` ends it (2.5).
- **The limit:** what needs Aqua (the pasteboard, windows, a browser with a display) stays out;
  only a login gives it, which autonomous operation does not have (2.6).
- **Kept as the fallback:** a broker in the agent's domain, which root bootstraps once and the core
  talks to over a socket. No root at run time, but its own protocol for stdin, stdout, signals,
  time limits and process groups. Taken only if the wrapper fails one of the points below.

**What the core relies on, checked** (LD8, `core/wrap/proc.ts`'s way: a command in its own
process group, TERM to the group at a time limit, KILL after the grace): through the wrapper,
stdin and its end, stdout as it arrives, exit codes (7; 143 for a command that ends by TERM) and
TERM to the group behave as through today's rule. TERM reaches the agent's command through
`launchctl asuser` and the inner sudo; the core cannot signal those two, root's, and needs not.
A command that ignores TERM outlives the KILL to the group either way, and `sweep` ends it, from
`System` into the agent's domain too.

**Left for the first autonomous run:** `PATH` reaching the agent unchanged through sudo's
`env_keep` (the wrapper does not set it; LD5 passed with `PATH` set by the caller). The check of
the names under `LC_ALL=C` and every refusal of the wrapper are tests (`test/agent-exec.test.ts`).

**Checked live** on the Mac Studio, 2026-12-20 and 2026-12-21 (macOS 15.7.4, sudo 1.9.13p2,
`/bin/bash` 3.2.57), as root, with the project's pair of users; every probe removed what it made:

- LD1: root's `launchctl asuser` into `user/<agent uid>` and `user/<core uid>`: the table above.
  Its column `System`, run through `launchctl bsexec 1`, failed before it began: sudo there said
  "unknown user".
- LD2: the same tests in the daemon's context through `launchctl bsexec <its pid>`: sudo said
  "unknown user" again, so nothing was measured. LD3 to LD6 therefore ran as a LaunchDaemon of
  their own, `UserName` the core user, as the daemon does.
- LD3: in the daemon's context: `System`, the headless shell exit 133; the agent's and the core's
  `asuser` refused; the agent registers no job from `System`.
- LD4: the rule on `launchctl` itself: works, but root through one argument with spaces.
- LD5: the wrapper with `SETENV`: works, arguments hold, root through `SHELLOPTS` and `PS4`;
  `BASH_ENV`, `ENV`, an exported function, `IFS`, `PATH` and `DYLD_INSERT_LIBRARIES` without
  effect (a library of its own loaded into a binary of its own as the control); persistence as
  above.
- LD6: the wrapper as above, the rule without `SETENV` with `env_keep`: the agent in
  `Background`, the headless shell gives the DOM, a secret passes, a name the core names but the
  list lacks does not; every argument and environment attack of LD5 refused or without effect
  (`--preserve-env` and `-E` of a name outside the list: "not allowed"); `bash -p` ignored
  `SHELLOPTS` and `BASH_ENV`, the control without `-p` ran the payload as root.
- LD7 (2026-12-21): the client project's own Playwright (1.66.1, from the agent's clone of the
  base) under Bun 1.4, as the agent in `user/<agent uid>`: the headless shell in 309 ms and
  `channel: 'chromium'` in 827 ms, each with the page's script run. The base's `verify` of that
  project, red in the daemon with 13 browser tests since the FR was merged attended, needs no
  more than this.
- LD8 (2026-12-21): the wrapper beside today's rule, as the core starts a command: the same in
  every point (above).

## 3. Consequences

- The residual gap H1 closes for these projects: a session runs as a user without the owner's
  login, keys or other projects, provided people's homes are closed to others (2.7). What
  remains is what any process of that user can do on the machine (read world-readable files,
  use the network); egon does not sandbox the network.
- Setting up a project for autonomous operation takes admin rights once (`sudo egon host
  install`), and removing it once (`sudo egon host absent`); nobody edits users, sudoers or
  plists by hand.
- The core changes in four places: secrets from files (2.3); sessions and profile commands under
  the agent, in clones of its own, with the core fetching their result (2.4, 2.5); the agent's
  processes ended after every session (2.5); a run without a person (2.6). Attended operation
  stays as it is.
- `egon update` runs as the core user, per project, because each pair has its own registration
  of the marketplace.
- The binaries of an autonomous Mac stay current without a person (2.10); a person decides a new
  major of `node` and hears of every update and every failure.
- A release that changes what `install` sets up as root raises the level (2.11); the person is
  told to run `egon host install --yes` once, by `egon update`, the daemon and `egon host`.
- ADR-002 §2.5 keeps its table; this ADR is how its line "autonomous" is built.
- Local tests with Docker need the Mac's one VM for egon (2.12); the person's own Docker stays
  theirs.
- Since 2.13: an autonomous session can start a headless browser and other per-user services of
  macOS; in exchange the core gets one narrow way to root, the wrapper, and a changed `env_pass`
  needs `egon host install --yes`.

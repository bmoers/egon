# ADR-010: Autonomous operation

**Status:** Proposed\
**Date:** 2026-12-02\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon\
**Origin:** phase 3 of the roadmap; ADR-002 §2.5 (the prerequisite: sessions under a user of
their own, only the core reads the app's key); ADR-006 §2.4 (keys as files); decisions by Boris
of 2026-12-02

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

## 2. Decision

### 2.1 Two users per project

Every project that runs autonomously gets a pair of macOS users of its own:

| User                    | Runs                                  | Has                                                                                                                            |
| ----------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `_egon_<project>`       | the core: `egon run` under launchd    | the project's clone, the secrets as files (2.3), its own Claude Code configuration and with it its own pin and `egon update`   |
| `_egon_<project>_agent` | the sessions and the profile commands | no secret but the Claude token of the session it runs, passed in its environment; no login; write access to the worktrees only |

- `<project>` is derived from the repository (`owner-name`, lower case, at most 20 characters;
  a collision is refused and asks for a name).
- Projects do not see each other: a session of one project cannot read another project's clone
  or worktrees (live to check: the modes of 2.4).
- The core starts every session and every profile command as the agent user, through
  `sudo -n -u _egon_<project>_agent`, with a sudoers rule that allows exactly that and nothing
  as root (2.5).

Not chosen: one core user for all projects and only one agent user per project. Fewer users,
but each project would need its own `CLAUDE_CONFIG_DIR` for pins, shortcut and `egon update`,
and the core user would hold the secrets of every project.

### 2.2 Marked, hidden accounts; one command for their life

- **Marking:** the names begin with `_egon_`, like macOS's own service accounts (`_www`), and
  the directory service carries a marker, `Comment` = `egon:<owner>/<repo>:core` or `…:agent`.
  egon lists, changes or removes only accounts that carry both, never another account, and not
  on request either.
- **Hidden, without login:** a user ID and a group ID from 450 to 499 (macOS hides IDs below
  500 from the login window; on 2026-12-02 Apple's own used 200 to 307 and 441 on the owner's
  Mac), the first one free in both; shell `/usr/bin/false`, no password. With the range
  exhausted, `install` refuses.
- **One group per project,** `_egon_<project>`, with both users: it shares the worktrees.
- **`egon host`**, run by a person with `sudo` in a terminal, because it needs root. The skills
  show the command; no session ever runs it.

| Command                  | Does                                                                                                                                                                                                                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sudo egon host install` | for the repository it is run in: the two users, the group, `/var/egon/<project>/` (the clone, `secrets/` with mode 0700 for the core user, `logs/`, the agent's home), the sudoers file, the LaunchDaemon; then the core user's `egon doctor`. Idempotent: what exists and is right stays |
| `egon host list`         | every egon project on this Mac: users, daemon loaded or not, last run, pin                                                                                                                                                                                                                |
| `sudo egon host absent`  | stops and removes the LaunchDaemon, the sudoers file, both users, the group and `/var/egon/<project>/`, after a list of what goes and a confirmation; the clone's unpushed work is named first                                                                                            |

### 2.3 Secrets as files

The core user has no unlocked Keychain under launchd (ADR-006 §2.4). In
`.claude/egon.local.md` of the clone the values take the form `file:<path>`, for `claude_token`,
`app_key` and the Telegram token. The core reads such a file only when it belongs to the core
user and has mode 0600 in a directory with mode 0700; otherwise `doctor` and `run` refuse.
`egon host install` creates `secrets/` and says which file goes where; the person copies the
app's key there (the same key as the machine's other projects: one key per machine, ADR-006
§2.4) and stores the Claude token from `claude setup-token`. The agent user can read none of
them (`doctor` checks it by trying, as the agent).

### 2.4 The worktrees

- The clone belongs to the core user and the group, directories with mode 2770 (setgid, so new
  files keep the group), `umask 007` for both users; the worktrees under `.egon/worktrees/` are
  where the agent writes. Run state, lock and `events.jsonl` under `.git/egon/` stay the core
  user's alone (mode 0700): a session does not change the core's state.
- git refuses a repository that belongs to another user ("dubious ownership"); the agent's git
  gets the worktree as `safe.directory` through `GIT_CONFIG_*` in the env the core builds, never
  through a global configuration.
- Claude Code's configuration for the sessions (`CLAUDE_CONFIG_DIR`, ADR-002 §2.5) lies under
  the agent's home, not in the clone, so the transcripts are the agent's and the core does not
  need them (the core reads a session's output from its stdout).

### 2.5 sudo

- `/etc/sudoers.d/egon-<project>`, written with `visudo -c` checked first:
  `_egon_<project> ALL=(_egon_<project>_agent) NOPASSWD: ALL` and an `env_keep` that lets
  through exactly the variables of a session's env (ADR-002 §2.5), so the Claude token travels
  in the environment and never as an argument (`ps` shows arguments to every user).
- The core user may run anything as the agent, and nothing as root or as any other user: the
  agent has less than the core.

### 2.6 launchd

- One LaunchDaemon per project, `/Library/LaunchDaemons/works.egon.<project>.plist`, with
  `UserName` and `GroupName` of the core user, `WorkingDirectory` the clone, `ProgramArguments`
  the shortcut `egon run` (the pinned version), `KeepAlive` and a `ThrottleInterval` of five
  minutes: a run that ends on `Failed` or a halt is refused again at once and does not spin
  (ADR-005 §2.3). Standard output and errors go to `logs/`.
- It runs from boot, without anyone logged in.
- `operation: autonomous` in the clone's `egon.local.md`: at least one channel besides the
  terminal (ADR-008), in practice `telegram`; no local page, no macOS notifications; `run` opens
  no browser.

### 2.7 Several projects on one Mac

- Each project is a pair of users, a daemon and a directory; they share nothing but the Mac, the
  app's key (one per machine) and the Claude subscription.
- The subscription's limits are shared: several sessions at once may hit them. A limit across
  the Mac's projects is a later step, when it shows up.

### 2.8 To check live before it is built

On macOS 15.7, with Claude Code 2.1.x, on the owner's Mac with a test project (Boris: first
there, then the Mac mini):

- `sysadminctl -addUser` or `dscl` for a hidden user without shell and password, the attribute
  `Comment`, and `sysadminctl -deleteUser` without the secure-token prompts of a human account.
- `sudo -n -u … --preserve-env=…` with the `env_keep` of 2.5: the token reaches `claude -p`, and
  is not in the arguments.
- `claude -p` with the token under a user without login, Keychain or `~/.claude`.
- git in a worktree of the group with `safe.directory` from the env; `npm` and the project's
  commands under `umask 007`.
- A LaunchDaemon with `UserName`: `egon run` starts at boot, `KeepAlive` and
  `ThrottleInterval` behave as in 2.6, `launchctl bootout` stops it and the sessions it started.

## 3. Consequences

- The residual gap H1 closes for these projects: a session runs as a user without the owner's
  login, keys or other projects. What remains is what any process of that user can do on the
  machine (read world-readable files, use the network); egon does not sandbox the network.
- Setting up a project for autonomous operation takes admin rights once (`sudo egon host
  install`), and removing it once (`sudo egon host absent`); nobody edits users, sudoers or
  plists by hand.
- The core changes in three places: secrets from files (2.3), sessions and profile commands
  under another user (2.1, 2.5), and a run without a person (2.6). Attended operation stays as
  it is.
- `egon update` runs as the core user, per project, because each pair has its own registration
  of the marketplace.
- ADR-002 §2.5 keeps its table; this ADR is how its line "autonomous" is built.

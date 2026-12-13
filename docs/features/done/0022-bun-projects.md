---
id: "0022"
title: Projects that run on Bun
origin: owner
depends_on: []
touches:
  - core/
  - docs/architecture/ADR-002-local-orchestration.md
  - docs/architecture/ADR-010-autonomous-operation.md
  - templates/egon-tools.mjs
  - templates/host-level
  - skills/setup/SKILL.md
  - skills/design/SKILL.md
  - test/
  - README.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A project whose package manager is Bun runs under egon as one with npm does: its registry
credentials stay out of sessions, an autonomous Mac has Bun, and egon's hints name Bun's commands.

## Context

The profile's commands are the project's own (`bun install --frozen-lockfile`, `bun test`), and
attended they run with the person's `PATH` and `HOME`: Bun through a mise shim worked in an env
built as the core builds it, and Bun loads a `.env` itself (2026-12-13, Bun 1.4.4). What egon does
not cover, from Bun's documentation (bun.com/docs, read 2026-12-13):

- Bun takes a registry token from `BUN_CONFIG_TOKEN` (and `BUN_CONFIG_REGISTRY`), names
  `reservation` in `core/env.ts` does not know.
- Bun reads the user's `.npmrc` where `NPM_CONFIG_USERCONFIG` points, which the core sets to
  `/dev/null` already; but also a global `.bunfig.toml`, `$XDG_CONFIG_HOME/.bunfig.toml` when that
  is set, else `$HOME/.bunfig.toml`, whose `install.registry` and `install.scopes` may carry a
  token or a password. The core passes no `XDG_CONFIG_HOME` to sessions (it is no base
  variable), so a session's Bun reads `$HOME/.bunfig.toml`. Pointing `XDG_CONFIG_HOME` elsewhere
  would cut off mise's own configuration and with it the person's Bun; so doctor warns instead
  (Boris, 2026-12-13). Autonomous, the agent's `HOME` is its own.
- `egon host install` gets node, git and claude from Homebrew, and the nightly job keeps them
  current; `bun` is a formula of homebrew/core.

A project is a Bun project when `origin/<base>` has `bun.lock` (Bun 1.2 on) or `bun.lockb` at
its root (Boris, 2026-12-13: by the lockfile, no key in the profile).

## Scope

- `BUN_CONFIG_*` and `BUN_AUTH_TOKEN` among the reserved names, in the group registry.
- doctor, attended: Bun on the `PATH` of a Bun project, and the global `.bunfig.toml`.
- `egon host install` and the nightly job with Bun for a Bun project.
- The hints and skills that name a package manager.

## Out of scope

- pnpm and Yarn.
- A lockfile below the root (a workspace's package in a subfolder).
- Reading `.bunfig.toml` as TOML: doctor looks for credentials line by line.

## Requirements

### R1: Bun's registry names are reserved

`BUN_CONFIG_*` and `BUN_AUTH_TOKEN` are registry names: `env_pass` and a local env file take
them only when `env_allow` allows them by name.

#### R1.1: Not allowed

- **WHEN** the profile has `env_pass: [BUN_CONFIG_TOKEN]` without `env_allow`, or `.env` has
  `BUN_CONFIG_TOKEN=x` on line 2
- **THEN** parsing fails, or the file is refused with `.env:2`, saying that it would bring a
  registry credential back and that `env_allow` may allow it

### R2: doctor for a Bun project, attended

For a Bun project, doctor's area `bun` says an error when `bun` is not on the `PATH`, and a
warning when the global `.bunfig.toml` a session reads holds a credential as a value: a `token`,
`password`, `_authToken` or `_auth` with a value that is not a reference (`$NAME`), or a registry
URL with a user and password. It names the file and the line, never the value.

#### R2.1: A token in the global file

- **WHEN** `$HOME/.bunfig.toml` has `registry = { url = "https://r.example", token = "abc" }` on
  line 2
- **THEN** doctor warns that a session's `bun install` and `bun publish` log in with it, naming
  `~/.bunfig.toml:2`

#### R2.2: A reference

- **WHEN** the line is `"@org" = { token = "$NPM_TOKEN", url = "https://r.example" }`
- **THEN** doctor says nothing of it

#### R2.3: No Bun

- **WHEN** the base has `bun.lock` and `bun` is not on the `PATH`
- **THEN** doctor errs in the area `bun`

### R3: Bun on an autonomous Mac

For a Bun project, `egon host install` (and `doctor --autonomous`) gets `bun` from Homebrew as it
gets node. The nightly job keeps `bun` current within its major; a new major waits for a person,
as node's does. A report without `bun` (a job of an earlier level) is still read. The host level
goes up.

#### R3.1: Install

- **WHEN** the base has `bun.lock` and `bun` is not on the daemon's `PATH`
- **THEN** the plan of `egon host install` names `bun` from Homebrew

#### R3.2: A new major

- **WHEN** the nightly job finds a new major of `bun`
- **THEN** it leaves `bun` as it is, and the run tells the person, once

### R4: Hints and skills

In a Bun project, the hint to install Playwright (`egon render`, doctor's area `design`,
`/egon:design`) is `bun add -d playwright && bunx playwright install chromium`; `/egon:setup`
proposes Bun's commands for a project with `bun.lock` or `bun.lockb`.

### R5: Checks

`npm test`, the type check in `dev/` and `claude plugin validate .` are green, and the PR
description maps every requirement to its evidence.

## Stop conditions

- A requirement here contradicts ADR-002 §2.5 or ADR-010 §2.10: stop and name it.

## Owner checklist

- Before the merge: attended, a Bun project with egon from the branch: doctor's area `bun`, and
  one FR whose commands run Bun.
- After the release: autonomous on the Mac mini, `egon host install --yes` (the new level), and
  one FR of the Bun project.

## Review record

- Decided with Boris on 2026-12-13: a global `.bunfig.toml` with a credential is a warning, not
  an error; a Bun project is known by its lockfile.

## Implementation notes

- **Names** (R1, `reservation` in `core/env.ts`): `BUN_CONFIG_*` and `BUN_AUTH_TOKEN` in the group
  registry. `BUN_AUTH_TOKEN` came from the documentation of `oven-sh/setup-bun` while the test bed
  was set up. The whole prefix stays reserved, as `NPM_CONFIG_*` is, harmless settings
  (`BUN_CONFIG_HTTP_RETRY_COUNT`) included: a later one with a credential is covered, and
  `env_allow` takes any of them by name (code review, left as it is).
- **doctor** (R2, `bunChecks`; `core/bun.ts`): a Bun project is known by `git cat-file -e` of
  `bun.lock` or `bun.lockb` at the root of `origin/<base>`, never read. The global file is the one
  a session reads (`sessionBunfig`): `$HOME/.bunfig.toml`, or `$XDG_CONFIG_HOME/.bunfig.toml` only
  where `env_pass` passes that. `bunfigCredentialLines` reads it line by line: a `token`,
  `password`, `_authToken` or `_auth` with a value that is no `$NAME`, a dotted key
  (`registry.token`) too, and a URL with a password, an empty user too; a file Bun cannot read is
  one it skips, so doctor says nothing of it.
- **Autonomous** (R3): `BUN_TOOLS` in `core/host/install.ts`; the nightly job (`egon-tools 2`) has
  `bun` within its major and writes bun's failures and holds under `later`, so a release before it
  on the same Mac still reads the report (code review). `parseToolsStatus` takes a report without
  `bun`, the new majors are node's and bun's (`toldMajors` keeps those told across a night that
  names none, code review), and `egon host list` shows bun where it is installed. Host level 7.
- **Hints** (R4): `packageManagerAt` and `playwrightInstall` for `egon render`, doctor's area
  `design` and `/egon:design`; `/egon:setup` proposes Bun's commands.
- **`/code-review` (high)** found six points; five taken: a waiting major told again after a
  night that named none; a release before `egon-tools 2` dropping the whole report over bun in
  `failed` or `held`; two credential forms the lines missed; an unreadable global file turned into
  an error; `host list` without bun. **`/security-review`** found nothing above its bar.
- **The owner checklist, attended** (2026-12-13, `bmoers/egon-sandbox-open`, egon from the branch,
  Bun 1.4.4 through mise, Claude Code 2.1.346, Sonnet): #8 made the test bed a Bun project
  (`bun.lock` with `@types/bun`, CI on `oven-sh/setup-bun@v2`, the profile's `setup` and `verify`
  on Bun). doctor said `bun: Bun's lockfile on origin/main; bun is …/mise/installs/bun/1.4.4/bin/bun`.
  `egon run --once` merged FR 0005 as #9 by egon's own gate: the base's `setup` and `verify` and the
  FR's ran `bun install --frozen-lockfile` and `bun test` (11 tests), build 21 s and 0.13 USD,
  review 23 s and 0.20 USD with `/code-review low` and `/security-review`, two minutes from start to
  merge. Autonomous, on the Mac mini: after the release, with `egon host install --yes`.


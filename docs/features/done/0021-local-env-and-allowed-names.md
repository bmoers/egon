---
id: "0021"
title: The project's local env files in every clone, and names the profile allows
origin: owner
depends_on: []
touches:
  - core/
  - docs/architecture/ADR-002-local-orchestration.md
  - docs/architecture/ADR-004-autonomous-testing-and-review.md
  - templates/egon.md
  - skills/setup/SKILL.md
  - test/
  - README.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A project whose local setup reads a `.env` comes up under egon: the core copies the files the
profile names into every clone. A project that needs a cloud or a registry in its tests says so
by name in the profile, instead of hiding the name.

## Context

ADR-004 §2.2 and ADR-002 §2.5, both changed on 2026-12-12 for this FR (Boris). A clone holds
what git tracks; a `.env` is ignored, so it is never there, and Docker Compose, Bun or dotenv
find nothing. The values in it are development values every developer of the project has a
copy of; sessions may read them. The core builds the env of sessions and profile commands
anew; `reservedName` in `core/env.ts` refuses names that bring a credential back, also when a
`.env` would bring them, since tools load it themselves. That check guards against credentials
tools pick up on their own; it is no boundary against the person, who may allow a name.

The clones: `prepareWork` (an FR's) and `prepareBaseWork` (the base's, for pick and the base's
`verify`) in `core/work.ts`. Autonomous, the agent cannot read the person's home; `egon host
secret` shows how a file of the core user is made.

egon keeps no specs of itself: the requirements carry no `Spec:` line (ADR-011 §2.2).

## Scope

- The profile keys `env_allow` and `local_env`, and `env_pass` with allowed names.
- The groups of reserved names, and which may be allowed.
- The copy of the local env files into every clone the core prepares, with its checks.
- `egon host env`, for an autonomous project, with the key files of allowed names.
- `doctor`, the template, `/egon:setup`, the README and What's next.

## Out of scope

- Secrets of a test system: they stay with `remote` (`uat_secrets`).
- Writing back into a person's `.env`; egon only reads it.
- Formats beyond lines `NAME=value`, `export NAME=value` and `NAME: value` (comments and blank
  lines skipped; a line ends at every break dotenv takes: `\r\n`, `\n`, `\r`, U+2028, U+2029).

## Requirements

### R1: Names the profile allows

`env_allow` lists names of the groups cloud (`AWS_*`, `CLOUDSDK_*`,
`GOOGLE_APPLICATION_CREDENTIALS`, `AZURE_*`) and registry (`NPM_TOKEN`, `NODE_AUTH_TOKEN`,
`NPM_CONFIG_*`, `DOCKER_*`, `NETRC`). A name of the groups GitHub, git and SSH, Anthropic and
Claude, `EGON_*`, or a value the core sets (`CLOUDSDK_CONFIG`, `KUBECONFIG`, `AWS_CONFIG_FILE`,
`AWS_SHARED_CREDENTIALS_FILE`, `AZURE_CONFIG_DIR`, `NPM_CONFIG_USERCONFIG`, `DOCKER_CONFIG`,
`DOCKER_HOST`, `DOCKER_CONTEXT`) is an error of the profile, and so is a name that is not
reserved. `env_pass` takes a reserved name when `env_allow` allows it.

#### R1.1: A cloud name

- **WHEN** the profile has `env_allow: [GOOGLE_APPLICATION_CREDENTIALS]` and `env_pass:
  [GOOGLE_APPLICATION_CREDENTIALS]`
- **THEN** it parses

#### R1.2: Never

- **WHEN** the profile has `env_allow: [GH_TOKEN]`, or `[DOCKER_HOST]`, or `[ANTHROPIC_API_KEY]`
- **THEN** parsing fails with an error that says the name can never be allowed, and why

#### R1.3: Not allowed

- **WHEN** the profile has `env_pass: [GOOGLE_APPLICATION_CREDENTIALS]` without `env_allow`
- **THEN** parsing fails as today

### R2: The local env files

`local_env` lists files relative to the repository's root (no `..`, no absolute path, none in
`.git/`, none twice). Before a session, `setup` and the cycle, the core copies each into the
clone: attended from the person's checkout, autonomous from `<root>/env/`. It refuses, and the
run does not start the session or the command, when a file is missing there, when git in the
clone does not ignore its path, or when a name in it is reserved and not allowed; the message
names the file and, for a name, its line.

#### R2.1: A .env in the clone

- **WHEN** the profile has `local_env: [.env]`, `.env` is ignored and holds `GREETING=hello`
- **THEN** a session's clone and the core's cycle have `.env` with that line, and a profile
  command that reads it gets `hello`

#### R2.2: Not ignored

- **WHEN** `.env` is not ignored by git in the clone
- **THEN** nothing is copied, and the run refuses with a message that names `.env` and the
  ignore

#### R2.3: A reserved name

- **WHEN** `.env` has `GH_TOKEN=x` on line 3, or `GOOGLE_APPLICATION_CREDENTIALS=/k.json`
  without `env_allow`
- **THEN** nothing is copied, and the message names `.env:3` and the name

### R3: egon host env

`egon host env`, as root through sudo in the person's checkout, copies each file of
`local_env` into `<root>/env/` as the core user, readable by the project's group; root makes
`<root>/env/` itself. A line of an allowed name whose value is an absolute path to a file: that
file goes to `<root>/env/files/<NAME>`, and the line's value in the copy becomes that path. As
root it reads only files the person behind sudo owns, checks every file before it stores one,
and removes key files no line points to any more. It prints the files and the names it moved,
never a value.

#### R3.1: A key file

- **WHEN** `.env` has `GOOGLE_APPLICATION_CREDENTIALS=/Users/x/k.json`, allowed, and the file
  exists
- **THEN** `<root>/env/.env` has `GOOGLE_APPLICATION_CREDENTIALS=<root>/env/files/GOOGLE_APPLICATION_CREDENTIALS`
  and that file is a copy of `k.json`

### R4: doctor

`doctor` checks the local env files as the run does (area `local env`), an error for each
problem, and warns once for each allowed name that sessions may use.

#### R4.1: Allowed

- **WHEN** `env_allow` has `GOOGLE_APPLICATION_CREDENTIALS` and `.env` carries it
- **THEN** `local env` warns that sessions reach a cloud through it

### R5: Template, setup and documentation

`templates/egon.md` lists both keys with a comment; `/egon:setup` proposes `local_env` when the
repository has an ignored `.env` that its compose file or code reads, and asks; the README and
What's next describe both.

### R6: Checks

`npm test`, the type check in `dev/` and `claude plugin validate .` are green, and the PR
description maps every requirement to its evidence.

## Stop conditions

- A requirement here contradicts ADR-002 §2.5 or ADR-004 §2.2: stop and name it.

## Owner checklist

- Before the merge: attended, in `bmoers/egon-sandbox-open`, an FR runs with `local_env: [.env]`
  and a check that reads it.
- After the release: autonomous, on the Mac mini, `egon host env` in a project with a `.env`,
  and one FR.

## Review record

- Decided with Boris on 2026-12-12: `.env` values are development values and sessions may read
  them; the names `local_env` and `env_allow`; a file with a reserved name that is not allowed
  is refused whole; `egon host env` for autonomous projects, with the key files of allowed names.

## Implementation notes

- **Names the profile allows** (R1, `reservation` in `core/env.ts`): every reserved name has a
  group and a reason. Cloud (`AWS_*`, `CLOUDSDK_*`, `GOOGLE_APPLICATION_CREDENTIALS`, `AZURE_*`)
  and registry (`NPM_TOKEN`, `NODE_AUTH_TOKEN`, `NPM_CONFIG_*`, `DOCKER_*`, `NETRC`) may be
  allowed; what the core sets (`DOCKER_HOST` and `DOCKER_CONTEXT` among them), git, GitHub and
  SSH, Anthropic and Claude, and `EGON_*` never. `env_allow` is read before `env_pass`, and
  `uat_secrets` gives the same reasons.
- **The copy** (R2, `core/local-env.ts`): `placeLocalEnv` in `prepareWork`, in
  `prepareBaseWork` (pick and the base's `verify`) and in the cycle when it runs outside a
  session, where a session may have changed its copy. As the agent (`copyToAgent` in
  `core/agent.ts`), mode 0600; a link the session left at the target is removed, never followed,
  and each folder on the way is looked at before the next is made.
- **The run refuses before it reserves**: `localEnvProblem` (a file missing, unreadable, or with a
  reserved name not allowed) before the open FRs, and `baseCloneProblem` (`core/work.ts`: a file
  git does not ignore in a clone of the base) before the base's `verify`. Both send a notice with
  what to do and end `refused`; no FR is taken.
- **`egon host env`** (R3, `storeLocalEnv` in `core/commands/host.ts`): root makes `<root>/env/`
  (core user, the project's group, 0750); `WRITE_SHARED` writes as the core user, 0640 in 0750
  folders, a key file byte for byte; `PRUNE_SHARED` removes stale key files as the core user, never
  root inside a folder another user owns. The profile is the checkout's `origin/<base>`, without
  a fetch: git as root would leave objects of root's in the person's `.git`; `git pull` first.
- **doctor** (R4, `localEnvChecks`): an error for each problem the run refuses on, the ignore
  check in the person's checkout, and a warning for each allowed name a file carries.
- **`/code-review` (high)** found ten points, all taken: `<root>` is root's, so the core user could
  not make `env/` (now root does, no new host level); the ignore check came only after the
  reservation (now `baseCloneProblem`); `NAME: value` lines got past the check; a key file was read
  as text (now bytes); a problem in the second file left the first stored (now all are checked
  first); `local_env` took `.GIT/…` and paths of the agent configuration (refused, `.git` in any
  case, since macOS does not tell them apart); an unreadable file threw instead of being named;
  `mkdir -p` made folders past a link before the check (now folder by folder, in both scripts);
  stale key files stayed (now removed).
- **`/security-review`** found one: the check split a file at `\n` alone, and `.` in its pattern
  takes no `\r`, so a file with CRLF passed with every name unseen, a `GH_TOKEN` too, while
  dotenv reads it. Now `ENV_LINE_BREAK` splits at `\r\n`, `\n`, `\r`, U+2028 and U+2029, only a
  line's start counts, and `egon host env` keeps each line's break. **The security hook** found
  another: root read whatever file a line of an allowed name pointed to, and attended a session
  runs as the person and could have pointed it at a file of the core user's. Now root reads only
  files the person behind sudo (`SUDO_UID`) owns, judged by `fstat` on the file it opened.
- **The owner checklist, attended** (2026-12-12, `bmoers/egon-sandbox-open`, egon from the
  branch, before the review's fixes): the profile with `local_env: [.env]` and a `verify` that
  starts with `grep -q '^GREETING=hello' .env`; `egon doctor` said "local env: .env goes into
  every clone (2 name(s))", and `egon run --once` merged FR 0004 as #6; the base's clone had `.env`
  with 0600. After the fixes (2026-12-13) doctor said the same; the rest is in the tests.
  Autonomous, on the Mac mini: after the release.

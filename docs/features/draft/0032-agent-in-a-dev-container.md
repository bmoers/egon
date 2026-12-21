---
id: "0032"
title: A project's agent runs its sessions and commands in a container from a devcontainer.json of its own
origin: owner
depends_on: []
touches:
  - core/
  - templates/
  - skills/
  - test/
  - docs/architecture/
  - README.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

A project can say in its profile that its agent works in a container built from a
`devcontainer.json` of the agent's own, `.devcontainer/egon/devcontainer.json`, in which the
person sets the tools the project needs. Its build and review sessions and its profile commands
then run in that container, in the project's own Docker daemon. egon's core stays on the Mac. A
`.devcontainer/devcontainer.json` the project has for its people stays as it is, and egon does
not read it.

## Context

Boris decided this on 2026-12-21, after ADR-010 §2.13. It was built first, and it is the way a
browser starts for the agent of an autonomous run on macOS (v0.49.0; sandbox #105 the first FR
with Chromium in `uat` on the Mac mini). The container is the second step. It is not a
replacement: a project without the key runs as it does today.

Why a container on top of §2.13:

- **Linux like CI.** A project's tools are those of its CI, not those of the Mac and Homebrew.
- **What the person adds is declared.** `devcontainer.json` (containers.dev) is a standard that
  editors and Codespaces read too. The project's tools live in the repository, not on the Mac.
- **A file of the agent's own, in the standard's place for a second configuration.** The
  specification (containers.dev, "devcontainer.json", read 2026-12-21) names three places a
  tool looks in: `.devcontainer/devcontainer.json`, `.devcontainer.json` and
  `.devcontainer/<folder>/devcontainer.json`, one level deep, and says a tool lets the user
  choose where several exist. egon's is `.devcontainer/egon/devcontainer.json`: it never
  collides with the file a project has for its people, and a person can open the agent's
  container in an editor to see what a session sees.
- **Two configurations share nothing by themselves.** The specification has no way for one
  `devcontainer.json` to extend another; each carries its own `containerEnv` and `remoteEnv`.
  What both can share is a Dockerfile both name (`.devcontainer/Dockerfile`): the project's
  tools once, the people's editor settings and env on top in their file, nothing of that in the
  agent's.
- **The env stays the core's.** `containerEnv` and `remoteEnv` may take values of the host's
  environment (`${localEnv:NAME}`). For a person that is the point; for egon the host is the
  core. The project's env has its ways already: `local_env` and `env_allow` (FR 0021).
- **The known gap closes.** ADR-002 §2.5, H1: `git -C <dir> push` and `bash -c '…'` get past
  the deny rules. Today only the env the core builds stops them. In a container, no credential
  of the Mac exists at all.

What it builds on:

- **ADR-010 §2.12: egon's Lima VM.** It mounts nothing of the Mac and runs a rootless `dockerd`
  per project. The agent reaches its daemon through `/run/egon/<project>/docker.sock` and Lima's
  forward, and reaches no other project's daemon. The container runs in that daemon.
- **ADR-010 §2.13: the core starts every agent command through `agent-exec`** (`core/agent.ts`,
  `core/wrap/proc.ts`). `docker exec` takes that place for a project with a container.
  Everything that today goes through sudo and `launchctl asuser` must hold the same way:
  - stdin and its end, and stdout as it arrives;
  - exit codes;
  - TERM to the process group and the time limit;
  - names passed into the env, never values in process arguments.
- **ADR-004 §2.2: the stage `local`.** `up` runs `docker compose` against the project's daemon.
  From the container that is "Docker outside of Docker": the container gets its daemon's
  socket, not a daemon of its own. Compose bind mounts resolve on the daemon's host, so the
  clone must lie there at the path the container sees.

What the Dev Containers CLI does (`devcontainers/cli`, source and README, read 2026-12-21
through Context7; to be confirmed live in R1):

- `devcontainer up --workspace-folder <dir>` builds the image from `.devcontainer/` and starts
  the container. The image comes from the `image` field or a Dockerfile, plus `features`. Its
  options include `--docker-path`, `--id-label` and `--config`.
- The workspace is mounted with `--mount type=bind,source=<dir>` on the daemon's host.
- It ends with JSON: `outcome`, `containerId`, `remoteUser`, `remoteWorkspaceFolder`.
- `devcontainer exec --workspace-folder <dir> <command>` runs in that container.
  `--mount-git-worktree-common-dir` needs worktrees made with `--relative-paths`.
- It is a Node program (`@devcontainers/cli` on npm). As a package of the core it would break
  ADR-002's one dependency.

Must not undo:

- ADR-006: merge only through the core.
- ADR-002 §2.5: the env the core builds and the deny rules, also in a container.
- ADR-010 §2.12: never a person's Docker for an autonomous project, and the VM mounts nothing of
  the Mac but what ADR-014 allows.
- FR 0016 (one daemon per project).
- FR 0018: a review reads the build's images in the clone's git directory.

## Scope

- ADR-014 is accepted before this FR goes to `ready/` (see the approach). The build keeps
  ADR-014 and the ADR index in step with what it builds.
- A profile key that names the container's `devcontainer.json`, by default
  `.devcontainer/egon/devcontainer.json`, with its check in `validate`.
- The definition is read from the base only, and a pull request that changes anything below
  `.devcontainer/` waits for a person.
- The image built from the project's `devcontainer.json` in the project's daemon, kept per
  content, and egon's own part added to it: Claude Code, git, node for the hooks, and egon's
  plugin at the pinned release, read only.
- Sessions and profile commands of that project run in the container. That covers build,
  review, fix rounds, `egon exec` from inside a session, and setup, verify and uat of the cycle.
- Where the clone lies, so that the core and the container both reach it.
- `egon doctor`, `egon host install` and `egon host absent` for it, the night's prune of its
  images, and the host level.
- A browser in the container: Playwright's Chromium for Linux, as a person adds it in
  `devcontainer.json`.

## Out of scope

- The core in a container. It comes later and needs a daemon of its own, never the agent's: a
  Docker socket mounts any path of its daemon, so a shared one would reach the core's secrets.
  This FR keeps that way open and builds none of it.
- A Linux host for egon.
- `docker-compose.yml` as the source of a dev container (`dockerComposeFile`). Only `image`, a
  Dockerfile and `features`, unless ADR-014 decides otherwise.
- A person's attended run with a container. First autonomous, on the Mac's VM; attended in a
  later FR.
- Images that need a registry login (ADR-004 §2.2).
- Env shared with the people's `.devcontainer/devcontainer.json`, or taken from the host's
  environment. The project's env comes through `local_env` and `env_allow`, as today.

## Approach

The core stays native: launchd, the Keychain, GitHub, Telegram and the run state never enter a
container. Per FR there is one container, started before the build and removed at the FR's end.
The image is per content of `devcontainer.json` plus egon's release, so a second FR starts
without a build.

The person writes only the project's part of `devcontainer.json`. egon adds its own part, so a
pin raised to a new egon never needs a change in the project.

**Decided before this FR goes to `ready/`.** A person, not a session, does this: the probes
need root on the Mac mini, and a session may not change `CLAUDE.md`. ADR-014 answers these open
points, and each is checked by a probe on the Mac mini, like `test/live/docker-probe.sh`:

- **Where the clone lies** so that the core (git, scope, push) and the container both reach it
  while the VM mounts nothing else of the Mac. The options:
  - one folder per project mounted into the VM, readable only by its daemon's user;
  - the clone in the VM, with git between core and VM through the socket;
  - another way.
- **The Dev Containers CLI or a subset of the core's own.** Which fields of
  `devcontainer.json` egon reads, and how `features` are built without the CLI, if it does
  without. The CLI would be a tool of the Mac like lima, never a package of the core.
- **What reaches the container from the core**, and how. `egon brief` and `egon exec` inside a
  session read the run state, and the hooks write marks under `.git/egon/`. The token goes in
  through `docker exec -e NAME`, from the env and not from the arguments. Who can read it
  there (`docker inspect`, `/proc`)?
- **How `uat` in the container reaches the instance that `up` started beside it**
  (`EGON_ENV_URL`): the daemon's network, `host.docker.internal`, or another way.
- **What `docker exec` does** with stdin, its end, stdout, exit codes, TERM to the process
  group and the time limit. LD8 of ADR-010 §2.13 checked the same through the wrapper.
- **That the container reaches no file of the Mac and no credential:**
  - `git push` and `gh` from inside fail;
  - no other project's daemon or files can be reached, also through a link in the clone.

CLAUDE.md then names what each probe checked and found, ADR-014 is accepted and names the way
that is built, and Boris agreed to it. The requirements below are written for that way. Where
ADR-014 decides otherwise, this FR changes with it before it goes to `ready/`.

The requirements are what the core does, checked by `node --test` with stubs for `docker`, as
`test/helpers/sudo.ts` stubs sudo. What only a live run shows is in the owner checklist.

## New specs

### agent/container

The agent of a project working in a container built from a `devcontainer.json` the project
keeps for it, for a project whose tools are those of its CI and not those of the Mac.

## Requirements

### R1: The profile names the container

Spec: agent/container, new

A key of the profile names the `devcontainer.json` the agent's container is built from; the
setup proposes `.devcontainer/egon/devcontainer.json`. Without the key, nothing changes. egon
reads no other `devcontainer.json` of the repository. `egon validate` refuses:

- a path outside the repository;
- a file that is not there on the base;
- a field ADR-014 does not allow;
- a value taken from the host's environment (`${localEnv:…}`), in any field.

#### R1.1: A project without the key

- **WHEN** the profile has no key for a container
- **THEN** sessions and profile commands run through `agent-exec` as before, and no test of
  that way changes

#### R1.2: A field egon does not take

- **WHEN** the project's `devcontainer.json` has a field ADR-014 does not allow
- **THEN** `egon validate` and `egon doctor` name the field and the file, and the run takes no FR

#### R1.3: A value from the host's environment

- **WHEN** the file has `"containerEnv": { "TOKEN": "${localEnv:TOKEN}" }`
- **THEN** `egon validate` refuses it and names the field and the file

#### R1.4: A devcontainer.json for the project's people

- **WHEN** the repository also has `.devcontainer/devcontainer.json`, with fields ADR-014 does
  not allow, and the key names `.devcontainer/egon/devcontainer.json`
- **THEN** `egon validate` has no problem with it, and the image is built from the named file
  alone

### R2: The image and the container

Spec: agent/container, new

The image is built in the project's daemon from the project's part and egon's part. It is kept
per content and rebuilt when either changes. Per FR one container starts, and it is removed at
the FR's end, also after a block, a Failed or a stop of the run.

#### R2.1: A second FR

- **WHEN** a second FR starts and neither `devcontainer.json` nor egon's release changed
- **THEN** the core starts its container from the kept image and asks the daemon for no build

#### R2.2: A raised pin

- **WHEN** the pin goes up to a new egon release
- **THEN** the core builds a new image that carries that release's plugin, and the project's
  `devcontainer.json` is unchanged

#### R2.3: An FR that ends

- **WHEN** an FR is merged, blocked or Failed, or the run is stopped with SIGTERM
- **THEN** the core removes that FR's container from the project's daemon

### R3: Sessions and commands run in it

Spec: agent/container, new

Build, review, fix rounds and the cycle's setup, verify and uat run in the container as the
container's user. They run with the same flags, deny rules and env as today. No secret goes into
the arguments of a process on the Mac or in the VM.

#### R3.1: A session in the container

- **WHEN** the core starts a build or review session for a project with the key
- **THEN** it starts `claude -p` through `docker exec` in that FR's container, with the same
  flags and deny rules as through `agent-exec`, and the token's name, never its value, in the
  arguments

#### R3.2: The time limit

- **WHEN** a profile command in the container runs past `command_minutes`
- **THEN** the core ends it as it does through `agent-exec` today, and the command's processes
  in the container are ended too

### R4: Docker outside of Docker

Spec: agent/container, new

`up` and `down` in the container use the project's daemon through its socket. The clone lies at
the path the daemon sees, so compose bind mounts resolve.

#### R4.1: The daemon from inside

- **WHEN** the core starts an FR's container
- **THEN** the container gets the project's daemon socket and `DOCKER_HOST` for it, and the
  clone at the same path as on the daemon's host

### R5: Nothing of the Mac, no credential

Spec: agent/container, new

The container reaches the clone and egon's plugin, read only, and nothing else of the Mac. It
holds no credential for GitHub or a cloud.

#### R5.1: What the container gets

- **WHEN** the core starts an FR's container
- **THEN** it mounts only the clone and egon's plugin, read only, and passes no name of a
  GitHub, cloud or registry credential into its env

### R6: A browser

Spec: agent/container, new

The project's part of `devcontainer.json` decides what the container holds; egon's part takes
nothing of it away. A browser that the project installs there starts in it.

#### R6.1: The project's tools stay

- **WHEN** the project's `devcontainer.json` installs a tool, Playwright's Chromium among them
- **THEN** the image the core builds holds the project's part unchanged, and egon's part only
  adds to it

### R7: doctor, install, absent and the night

Spec: agent/container, new

`egon doctor` names the container's state:

- the image built or not;
- the CLI's version, if ADR-014 chooses the CLI;
- a container of an FR that is no longer open.

`egon host install` sets up what ADR-014 needs and raises the host level. `egon host absent`
removes the project's images and containers. The night's prune removes images no FR uses.

#### R7.1: A container left behind

- **WHEN** a container of an FR that is done is still in the project's daemon
- **THEN** `egon doctor` names it, and `egon doctor --fix` removes it

### R8: The container's definition is a person's

Spec: agent/container, new

The core reads the named `devcontainer.json`, and every file below `.devcontainer/` that its
build uses, from the base, never from an FR's branch. A pull request that changes a file below
`.devcontainer/` is not merged by egon, whatever `merge` says: it waits for a person, and the
pull request and the notice say why.

#### R8.1: A branch changes the definition

- **WHEN** an FR's branch changes `.devcontainer/egon/devcontainer.json`
- **THEN** the FR's own sessions still run in a container built from the base's file

#### R8.2: Waiting for a person

- **WHEN** an FR's pull request changes `.devcontainer/Dockerfile` and `merge` is `auto`
- **THEN** the merge gate does not let egon merge it, and its reason names the path

## Stop conditions

- The build finds that ADR-014's way for the clone does not hold, so the container or the core
  does not reach it: stop and ask. ADR-014 changes first, and Boris decides.
- The Dev Containers CLI needs root, a person's Docker or the network on every call: stop and
  ask before a subset of the core's own is built.
- A credential or a file of the Mac outside the clone and egon's plugin reaches the container
  in a test: stop.

## Owner checklist

- Before `egon ready`: the probes of the approach all `ok` on the Mac mini, their results in
  CLAUDE.md, ADR-014 read and agreed.
- Before the merge, on the Mac mini with egon from the branch:
  - `egon host install --yes`, and one autonomous FR in the sandbox with the key set; the app
    merges it;
  - the sandbox's `up` (`docker compose … up --build`) from inside the container, `uat` reaching
    the instance, `uat/home.uat.js` with Chromium green;
  - from inside the container, `git -C <clone> push` and `bash -c 'gh auth status'` fail, and a
    link in the clone to another project's folder or socket reaches nothing of it;
  - after the FR, no container of it is left.
- After the merge and its release, before another project's pin goes up: one FR of a client
  project with a browser in `uat`, in the container.

## Review record

- 2026-12-21, the place and the name of the file. Weighed: `.egon/egoncontainer.json` (the
  folder is excluded from git in every checkout and holds the machine's state, so a committed
  file there needs the exclusion rebuilt); `.claude/egoncontainer.json` (agent configuration,
  but no editor reads it); `.devcontainer/egon/devcontainer.json`, the standard's own place for
  a second configuration. Decided: the last, with the three rules of R1 and R8.
- Sharing the env of the people's `.devcontainer/devcontainer.json` was the reason asked for
  that place. The specification has no inheritance between configurations, and env from the
  host is what the core keeps out of sessions; a shared Dockerfile is the way to share tools.
- Whether the agent's file may name a Dockerfile outside `.devcontainer/` is ADR-014's to say.

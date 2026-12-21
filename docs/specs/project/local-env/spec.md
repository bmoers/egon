# The environment of sessions and commands, and the local env files

## Purpose

Everything egon starts for a project, its sessions and the profile's commands, runs in an
environment egon builds anew, so that the machine's logins to GitHub, clouds and registries stay
out of reach. This capability is how a project says what its local setup needs all the same: the
names it passes from the machine (`env_pass`), the cloud or registry names it allows by name
(`env_allow`), and the local env files, such as `.env`, that egon copies into every clone
(`local_env`).

The check of names guards against credentials that tools pick up on their own. It is no boundary
against the person: a project that needs a cloud or a registry in its tests says so by name,
visibly, in the profile on the base, and `egon doctor` warns for each such name. The values in a
local env file are development values every developer of the project has; sessions may read
them. The secrets of a test system are not part of this.

## Requirements

### Requirement: The environment is built anew

A session and a profile command get: `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `TERM`,
`TMPDIR` and every `LC_*` of the machine; the names `env_pass` lists, where the machine has them;
and the values egon sets itself, which nothing overrides. Nothing else of the machine's
environment reaches them.

#### Scenario: A name the profile passes

- **WHEN** the profile has `env_pass: [DATABASE_URL]` and the machine has `DATABASE_URL` and
  `STRIPE_KEY`
- **THEN** a profile command sees `DATABASE_URL` and no `STRIPE_KEY`

#### Scenario: A value of egon's own

- **WHEN** the machine's environment has `KUBECONFIG` pointing at the person's file
- **THEN** a session's `KUBECONFIG` is egon's, and the person's cluster is out of reach

### Requirement: Reserved names

A name is reserved when it would bring a credential or a configuration with one back, or when
egon sets it. Names are compared regardless of case. Each group has its reason, which every
message about such a name gives:

Never allowed:

- set by egon: the values egon sets (`GH_CONFIG_DIR`, `GIT_CONFIG_GLOBAL`, `GIT_SSH_COMMAND`,
  `KUBECONFIG`, `CLOUDSDK_CONFIG`, `AWS_CONFIG_FILE`, `AWS_SHARED_CREDENTIALS_FILE`,
  `AZURE_CONFIG_DIR`, `NPM_CONFIG_USERCONFIG`, `DOCKER_CONFIG`, `GIT_AUTHOR_*`,
  `GIT_COMMITTER_*`, the sessions' Claude values), `DOCKER_HOST`, `DOCKER_CONTEXT` and `EGON_*`;
- git: `GIT_CONFIG_*`, `GIT_ASKPASS`, `GIT_SSH`, `GIT_SSH_VARIANT`, `GIT_PROXY_COMMAND`;
- GitHub and SSH: `GH_*`, `GITHUB_*`, `SSH_AUTH_SOCK`, `SSH_ASKPASS`;
- Anthropic and Claude: `ANTHROPIC_*`, `CLAUDE_*`.

Allowed only by name, in `env_allow`:

- cloud: `AWS_*`, `CLOUDSDK_*`, `GOOGLE_APPLICATION_CREDENTIALS`, `AZURE_*`;
- registry: `NPM_TOKEN`, `NODE_AUTH_TOKEN`, `NPM_CONFIG_*`, `BUN_CONFIG_*`, `BUN_AUTH_TOKEN`,
  `DOCKER_*`, `NETRC`.

A name egon sets is never allowed, also where its prefix is a cloud's or a registry's.

#### Scenario: Either case

- **WHEN** the profile has `env_pass: [npm_config_userconfig]`
- **THEN** it is refused as `NPM_CONFIG_USERCONFIG` is: set by egon

### Requirement: env_pass takes no reserved name unless it is allowed

`env_pass` lists variable names. Reading the profile fails, naming the key and the name, for an
entry that is not a variable name, for one that is always passed (`PATH`, `HOME`, …, `LC_*`),
and for a reserved name that `env_allow` does not allow. For a cloud or registry name the
message says that `env_allow` may allow it by name.

#### Scenario: Allowed and passed

- **WHEN** the profile has `env_allow: [GOOGLE_APPLICATION_CREDENTIALS]` and
  `env_pass: [GOOGLE_APPLICATION_CREDENTIALS]`
- **THEN** it reads without a problem

#### Scenario: Not allowed

- **WHEN** the profile has `env_pass: [GOOGLE_APPLICATION_CREDENTIALS]` without `env_allow`
- **THEN** reading fails: the name would bring a cloud credential back, and `env_allow` may
  allow it by name

#### Scenario: Always passed

- **WHEN** the profile has `env_pass: [HOME]`
- **THEN** reading fails and says that `HOME` is always passed

### Requirement: env_allow takes cloud and registry names only

`env_allow` lists names of the groups cloud and registry, one by one; it takes no pattern.
Reading the profile fails for a name of a group that is never allowed, with "can never be
allowed" and the reason; for a name that is not reserved, since it needs no allowance; and for
an entry that is not a variable name. An allowed name counts for `env_pass` and for the local
env files, never for the secrets of a test system.

#### Scenario: Never

- **WHEN** the profile has `env_allow: [GH_TOKEN]`, or `[DOCKER_HOST]`, or `[ANTHROPIC_API_KEY]`
- **THEN** reading fails with an error that says the name can never be allowed, and why

#### Scenario: Nothing to allow

- **WHEN** the profile has `env_allow: [DATABASE_URL]`
- **THEN** reading fails: the name is not reserved and needs no allowance

### Requirement: local_env names files of the repository

`local_env` lists files relative to the repository's root. Reading the profile fails for a path
that is empty, absolute, ends in `/`, has a `..`, a `.` or an empty segment, lies in `.git`
(in any case of the letters), lies in the agent configuration, or is named twice.

#### Scenario: A file in a subfolder

- **WHEN** the profile has `local_env: [.env, services/api/.env.local]`
- **THEN** it reads without a problem

#### Scenario: Out of the repository

- **WHEN** the profile has `local_env: [../.env]`, or `[/etc/hosts]`, or `[.GIT/config]`
- **THEN** reading fails: not a file relative to the repository's root, outside `.git`

#### Scenario: The agent configuration

- **WHEN** the profile has `local_env: [.claude/settings.local.json]`
- **THEN** reading fails: the path is in the agent configuration, which only a human changes

### Requirement: Which names a local env file may set

A local env file is read line by line; a line ends at `\r\n`, `\n`, a lone `\r`, U+2028 or
U+2029. A line sets a name when it starts, after blanks and an optional `export`, with the name
and `=` or `:`; only the start of a line counts, never its value. A file that sets a reserved
name the profile does not allow is refused whole. The message names the file with the line, the
name and the reason, and for a cloud or registry name that `env_allow` may allow it.

#### Scenario: A reserved name

- **WHEN** `.env` has `GH_TOKEN=x` on line 3
- **THEN** the file is refused with `.env:3`, the name, and that it would bring a GitHub or SSH
  credential back

#### Scenario: A cloud name, allowed

- **WHEN** `.env` has `GOOGLE_APPLICATION_CREDENTIALS=/k.json` and `env_allow` lists that name
- **THEN** the file passes

#### Scenario: CRLF and the other forms

- **WHEN** a file with CRLF line ends has `export GH_TOKEN=x`, or `GH_TOKEN: x`
- **THEN** it is refused as with `GH_TOKEN=x`

#### Scenario: A name in a value

- **WHEN** `.env` has `NOTE=set GH_TOKEN=x later`
- **THEN** the file passes

### Requirement: The local env files go into every clone

Before a session, before the profile's `setup`, and before the test cycle egon runs itself, egon
copies each file of `local_env` into the clone: the FR's, and the base's for the pick session and
the base's `verify`. Attended it copies from the person's checkout, anew each time; autonomous
from the project's store, where `egon host env` put them. The copy is readable by the clone's
user alone. Nothing is copied, and the step does not start, when a file is missing or cannot be
read at its source, when it sets a name it may not, or when git in the clone does not ignore its
path. Egon never writes through a link a session left: a link at the target is removed and not
followed, and a link among the folders on the way is refused.

#### Scenario: A .env in the clone

- **WHEN** the profile has `local_env: [.env]`, `.env` is ignored and holds `GREETING=hello`
- **THEN** a session's clone and the cycle have `.env` with that line, and a profile command that
  reads it gets `hello`

#### Scenario: Not ignored

- **WHEN** `.env` is not ignored by git in the clone
- **THEN** nothing is copied, and the message names `.env`, that a copy could land in a commit,
  and `.gitignore` through a pull request

#### Scenario: A session changed its copy

- **WHEN** a build session changed `.env` in its clone, and egon then runs the cycle itself
- **THEN** the cycle runs with the file as it is at the source

### Requirement: A run refuses before it takes an FR

`egon run` checks the local env files before it reserves an FR: the files at their source, and
whether git ignores them in a clone of the base. With a problem it takes no FR, the open one
neither, tells the person over the channels what is wrong and what to do, and counts as
refused, not as failed. Attended the way on is to fix the file in the checkout and start
`egon run` again; autonomous, to fix it and run `sudo egon host env`, after which egon looks
again by itself; for a file git does not ignore, a pull request that adds it to `.gitignore`.

#### Scenario: A file is missing

- **WHEN** the profile names `.env` and the person's checkout has none
- **THEN** the run reserves nothing and says that `local_env` names `.env`, which is not in the
  checkout

#### Scenario: Missing in the store

- **WHEN** autonomous, and the project's store has no `.env`
- **THEN** the notice says that `egon host env` puts it there

### Requirement: egon host env stores the files for an autonomous project

`egon host env`, run through sudo by the person in their checkout, stores each file of
`local_env` for the project's autonomous runs: owned by the project's core user and readable by
the project's group, so the agent can read them. The profile is the one of the checkout's
`origin/<base>` as it is, without a fetch. It reads only files the person behind sudo owns, and
none that a link leads to outside the checkout. Every file is read and checked first: with a
problem in any, nothing is stored. It prints each stored file with the number of its names, and
the names whose key files it moved, never a value. Without `local_env` in the profile it says
that there is nothing to store.

A line of an allowed name whose value is an absolute path (or `~/…`) to a file brings that file
along: it is stored byte for byte under the name, and the line's value in the stored copy
becomes the stored file's path; quotes around the value are taken off, and every other line and
every line break stays as it was. One name that points to two different files is refused. A
stored key file no line points to any more is removed.

#### Scenario: A key file

- **WHEN** `.env` has `GOOGLE_APPLICATION_CREDENTIALS=/Users/x/k.json`, allowed, and the file
  exists and is the person's
- **THEN** the stored `.env` has `GOOGLE_APPLICATION_CREDENTIALS=<store>/files/GOOGLE_APPLICATION_CREDENTIALS`
- **AND** that file is a copy of `k.json`

#### Scenario: Not the person's file

- **WHEN** a line of an allowed name points to a file another user owns
- **THEN** the command refuses and stores nothing

#### Scenario: A problem in the second file

- **WHEN** the profile names two files and the second sets `GH_TOKEN`
- **THEN** neither is stored

#### Scenario: No longer allowed

- **WHEN** the line of a name is gone from `.env` and `egon host env` runs again
- **THEN** the key file stored for that name is removed

#### Scenario: Not through sudo

- **WHEN** the command runs without a person behind sudo
- **THEN** it refuses and names `sudo egon host env`

### Requirement: doctor shows the local env files and warns for allowed names

With `local_env` or `env_allow` in the profile, `egon doctor` has the area `local env`. For each
file: an error for what keeps it out of a clone (missing or unreadable at its source, a name it
may not set), attended also when git does not ignore it in the person's checkout; else a line
that the file goes into every clone, with the number of its names. For each allowed name that
`env_pass` passes or a local env file sets, one warning: sessions and the code they write may
use that cloud or registry credential, so it should reach only what a session may do.

#### Scenario: A file in order

- **WHEN** `.env` is ignored and sets two names, none reserved
- **THEN** doctor says ".env goes into every clone (2 name(s))"

#### Scenario: An allowed name

- **WHEN** `env_allow` has `GOOGLE_APPLICATION_CREDENTIALS` and `.env` sets it
- **THEN** `local env` warns that sessions may use a cloud credential the profile allows

#### Scenario: Allowed and not used

- **WHEN** `env_allow` lists a name that neither `env_pass` nor a local env file carries
- **THEN** doctor warns of nothing for it

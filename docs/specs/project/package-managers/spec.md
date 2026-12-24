# Package managers: npm and Bun

## Purpose

A project's commands are its own: the profile names how it installs and tests, with npm, Bun or
anything else. This capability is what egon itself knows of a package manager, so that a project
on Bun runs under egon as one on npm does: the registry credentials of the machine stay out of
sessions, `egon doctor` says what egon cannot keep out, an autonomous Mac has Bun and keeps it
current, and egon's own hints name the commands of the project's package manager.

egon knows npm and Bun. A project is a Bun project by its lockfile, never by a key in the
profile. pnpm and Yarn get no treatment of their own.

## Requirements

### Requirement: A Bun project is known by its lockfile

A project is a Bun project when its base on origin has `bun.lock` or `bun.lockb` at the root of
the repository. egon only looks whether the file is there and never reads it. A lockfile below
the root does not count. For its hints to a person in a checkout, egon goes by the same two
files at the root of that checkout: with one of them the package manager is Bun, else npm.

#### Scenario: A text lockfile

- **WHEN** `origin/<base>` has `bun.lock` at its root
- **THEN** the project is a Bun project

#### Scenario: The older lockfile

- **WHEN** `origin/<base>` has `bun.lockb` at its root and no `bun.lock`
- **THEN** the project is a Bun project

#### Scenario: No lockfile of Bun's

- **WHEN** the base has `package-lock.json` only, or `bun.lock` only in a subfolder
- **THEN** the project is no Bun project, and `egon doctor` has no area `bun`

### Requirement: Registry credentials stay out of sessions

The environment of sessions and profile commands points npm's user configuration at nothing, so
a token in the person's `~/.npmrc` reaches neither npm nor Bun, which reads the same file. The
names that carry a registry credential or setting are reserved, regardless of case: `NPM_TOKEN`,
`NODE_AUTH_TOKEN`, every `NPM_CONFIG_*`, every `BUN_CONFIG_*` and `BUN_AUTH_TOKEN`. `env_pass`
and a local env file take one only when `env_allow` allows it by name; the name that points npm
at its user configuration is egon's own and never allowed.

#### Scenario: Bun's token in env_pass

- **WHEN** the profile has `env_pass: [BUN_CONFIG_TOKEN]` without `env_allow`
- **THEN** reading the profile fails: the name would bring a registry credential back, and
  `env_allow` may allow it by name

#### Scenario: Bun's token in a local env file

- **WHEN** `.env` has `BUN_CONFIG_TOKEN=x` on line 2 and `env_allow` does not list the name
- **THEN** the file is refused with `.env:2` and the same reason

#### Scenario: Allowed by name

- **WHEN** the profile has `env_allow: [BUN_AUTH_TOKEN]` and `env_pass: [BUN_AUTH_TOKEN]`
- **THEN** it reads without a problem

#### Scenario: A harmless setting

- **WHEN** the profile has `env_pass: [BUN_CONFIG_HTTP_RETRY_COUNT]` without `env_allow`
- **THEN** reading fails as for the token: the whole prefix is reserved

### Requirement: doctor checks that a Bun project has Bun

For a Bun project, `egon doctor` has the area `bun`. With `bun` on the `PATH` it says that the
base has Bun's lockfile and where `bun` is. Without, it is an error: the project's commands and
its sessions need it. The fix it names is `brew install bun` attended, and
`sudo egon host install --yes` for an autonomous project.

#### Scenario: Bun is there

- **WHEN** the base has `bun.lock` and `bun` is on the `PATH`
- **THEN** doctor says that `origin/<base>` has Bun's lockfile, and the path of `bun`

#### Scenario: No Bun

- **WHEN** the base has `bun.lock` and `bun` is not on the `PATH`
- **THEN** doctor has an error in the area `bun`

### Requirement: doctor warns of a credential in Bun's global configuration

Bun reads a global `.bunfig.toml` on its own, and egon leaves it: the file a session's Bun reads
is `.bunfig.toml` in the person's home, or in `XDG_CONFIG_HOME` only where `env_pass` passes
that name with an absolute path. Attended, for a Bun project, doctor reads that file line by
line, not as TOML, and warns in the area `bun` for each line that holds a registry credential as
a value: a `token`, `password`, `_authToken` or `_auth` (also as the last part of a dotted key)
whose value is not empty and no reference `$NAME`, or a URL with a password before its `@`, also
with an empty user. The warning names the file, a file in the home as `~/…`, and the line, never
the value, and says that a session's `bun install` and `bun publish` log in with it. Comment
lines are skipped. A file that is missing or cannot be read gives nothing: Bun skips it too. For
an autonomous project doctor does not look: the agent's home is its own.

#### Scenario: A token in the global file

- **WHEN** `~/.bunfig.toml` has `registry = { url = "https://r.example", token = "abc" }` on
  line 2
- **THEN** doctor warns, naming `~/.bunfig.toml:2`, and `abc` is nowhere in its output

#### Scenario: A reference

- **WHEN** the line is `"@org" = { token = "$NPM_TOKEN", url = "https://r.example" }`
- **THEN** doctor says nothing of it

#### Scenario: A password in a URL

- **WHEN** a line has `registry = "https://user:secret@r.example"`
- **THEN** doctor warns for that line

#### Scenario: A comment

- **WHEN** the line is `# token = "abc"`
- **THEN** doctor says nothing of it

#### Scenario: Not a project of Bun's

- **WHEN** the base has no lockfile of Bun's and `~/.bunfig.toml` holds a token
- **THEN** doctor says nothing of it

### Requirement: An autonomous Mac gets Bun for a Bun project

For a Bun project, `egon host install` gets `bun` from Homebrew when it is not on the daemon's
`PATH`, as it gets `node` and `claude`: as the owner of Homebrew, never as root. The plan of
`egon host install` and `egon doctor --autonomous` name it as something install sees to itself,
not as a refusal; without Homebrew it is a refusal that names Homebrew first. For a project
without Bun's lockfile, install neither asks for `bun` nor gets it.

#### Scenario: Install

- **WHEN** the base has `bun.lock` and `bun` is not on the daemon's `PATH`
- **THEN** the plan of `egon host install` names `bun` from Homebrew, and `install --yes` gets it

#### Scenario: Not a Bun project

- **WHEN** the base has no lockfile of Bun's
- **THEN** the plan names no `bun`

### Requirement: The nightly job keeps Bun within its major

The nightly job of an autonomous Mac updates `bun` as it updates `node`, where Homebrew has it
installed: within its major, and, like every tool, not in a night in which a project stays busy
until the job gives up. A new major is left as it is and waits for a person; the project's run
tells them once per major, with the version it found, the one running and the owner of
Homebrew, and does not tell it again after a night that names none. A `bun` a person pinned in
Homebrew stays as it is. The night's report lists `bun` beside the other tools; a failure or a
hold of `bun` is reported apart from theirs, so that an earlier release of egon on the same Mac
still reads the report. A report that names no `bun`, from a job set up before, is read all the
same. `egon host list` shows `bun` with the last night's versions only where it is installed.

#### Scenario: A patch release

- **WHEN** Homebrew has a newer `bun` of the same major and no project is busy
- **THEN** the job upgrades it, and the report names the version before and after

#### Scenario: A new major

- **WHEN** the nightly job finds a new major of `bun`
- **THEN** it leaves `bun` as it is, and the run tells the person, once

#### Scenario: A report from before

- **WHEN** the night's report names `claude`, `git` and `node` and no `bun`
- **THEN** the run reads it, and `egon host list` shows no `bun`

#### Scenario: No Bun on the Mac

- **WHEN** no project of the Mac had install get `bun`
- **THEN** the job does nothing for it, and nothing about it fails

#### Scenario: A busy night

- **WHEN** Homebrew has a newer `bun` of the same major and a project stays busy until the job
  gives up
- **THEN** `bun` stays as it is, and the report names it among the tools the night left

### Requirement: Hints name the project's package manager

Where egon tells a person how to add Playwright and its Chromium to the project (`egon render`
without Playwright or without its browser, doctor's area `design`, `/egon:design`), the command
follows the checkout's lockfile: `bun add -d playwright && bunx playwright install chromium`
with Bun's, else `npm install --save-dev playwright && npx playwright install chromium`.
`/egon:setup` proposes Bun's commands (`bun install --frozen-lockfile`, `bun test` or
`bun run <script>`) for a project with a lockfile of Bun's at its root, never npm's, and names
`bun.lock` and `bun.lockb` among the lockfiles it proposes for `lockfiles`.

#### Scenario: Playwright missing in a Bun project

- **WHEN** the checkout has `bun.lock` and no Playwright, and a person runs `egon render`
- **THEN** it refuses and names `bun add -d playwright && bunx playwright install chromium`

#### Scenario: Playwright missing in an npm project

- **WHEN** the checkout has no lockfile of Bun's and no Playwright
- **THEN** the hint is `npm install --save-dev playwright && npx playwright install chromium`

#### Scenario: Only the browser is missing

- **WHEN** a Bun project has Playwright without its Chromium
- **THEN** doctor's area `design` names `bunx playwright install chromium`

# Setting up a project's profile

## Purpose

A person who runs `/egon:setup` decides every setting of the project's profile `.claude/egon.md`
with egon, setting by setting, each with a short explanation and a proposal, instead of getting
defaults they have never seen. A project that has a profile already sees its values and the
settings it does not set yet, and changes them in the same way.

The setup is a conversation: `egon doctor` says what is missing, the session proposes each fix,
and it carries one out only after the person said yes to exactly it. The profile is agent
configuration: the setup leaves it in the working tree, and a person brings it to the base
through a pull request.

## Requirements

### Requirement: The template names every setting the profile accepts

egon ships a template of the profile. It names every key the profile accepts, at its place in
the tree, each with a one-line comment, and it reads as a valid profile whose values are the
defaults. The list of accepted keys is one list: a key outside it is refused when the profile is
read, with "is not a known key", and a key in it that the template does not name is a failure of
egon's own tests. So a setting a newer egon adds reaches the setup through the template.

#### Scenario: The template as a profile

- **WHEN** the template is read as a profile
- **THEN** it reads without a problem
- **AND** it gives the defaults: `base: main`, `merge: auto`, `limits.fix_rounds: 2`, the review
  level `auto` with 50 and 400 changed lines as its bounds, and no limit on what an FR may
  choose for its build session

#### Scenario: A nested key

- **WHEN** the profile accepts `sessions.build.model`
- **THEN** the template has `model` below `build` below `sessions`, not merely the word in a
  comment

#### Scenario: A key nobody knows

- **WHEN** a profile sets `sessions.build.temperature`
- **THEN** reading it fails and says that `sessions.build.temperature` is not a known key

### Requirement: The setup asks for every setting, in groups

Where the project has no profile, `/egon:setup` goes through the template's settings one group
at a time: the base and the paths (with the areas of a monorepo and the test stages); the
commands (with `lockfiles`, `weakening_patterns`, `env_pass`, `local_env`, `env_allow`); merge
and identity (with `implement`, `language`, `permission_mode`); the sessions and the review; the
limits. For each setting it says in one sentence what it does, names its default and a proposal,
and asks. Nothing stays on a default the person has not seen. The person may take a whole
group's defaults at once. A setting egon does not build yet (`paths.builds`, `paths.reviews`) is
named as such and keeps its default. The profile is then written from the template with the
chosen values, the template's comments kept.

#### Scenario: A project without a profile

- **WHEN** a person runs `/egon:setup` in a repository without `.claude/egon.md`
- **THEN** the session asks for the settings group by group, each with its explanation, its
  default and a proposal
- **AND** the file it writes carries the template's comments

#### Scenario: A group's defaults at once

- **WHEN** the person answers "defaults for the limits"
- **THEN** every limit keeps its default, and the session goes on with what is left

### Requirement: A proposal says where it comes from

Where the repository can tell, the proposal comes from it, and the session says from where:

| Setting                             | The proposal comes from                                                          |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| `base`                              | the repository's default branch                                                  |
| `commands.setup`, `commands.verify` | the project's own scripts; only commands that exist there                        |
| `lockfiles`                         | the lockfiles that exist in the repository                                       |
| `weakening_patterns`                | the ignore comments of the tools the project uses                                |
| `merge`                             | `egon doctor`: `auto` only without a problem in `base protection`, else `manual` |
| `local_env`                         | an ignored `.env` or `.env.local` that the compose file, scripts or code read    |
| `language`                          | the language of the repository's documentation and commit messages               |
| `commands.up`, `uat`, `down`        | with the test stage `local`: the project's compose file or dev server            |
| `areas`                             | in a monorepo: its module folders or the workspaces its build tool names         |

`verify` is proposed as one command that runs every deterministic gate. The session never
proposes `env_allow` and never picks `auto-unprotected` or `auto-unprotected-codeowners` itself:
it names them only where the person says the tests need a credential, or where doctor reports a
base that cannot be protected, says what each costs, and the person chooses.

#### Scenario: The base

- **WHEN** the repository's default branch is `trunk`
- **THEN** the proposal for `base` is `trunk`, named as the default branch

#### Scenario: A base without protection

- **WHEN** `egon doctor` reports a problem with `base protection`
- **THEN** the proposal for `merge` is `manual`

#### Scenario: A project on Bun

- **WHEN** the repository has `bun.lock` or `bun.lockb` at its root
- **THEN** the proposals for `setup` and `verify` are Bun's commands, never npm's

### Requirement: An existing profile shows its values and what it does not set

Where the project has a profile, the setup shows its values group by group and, apart from
them, names every setting of the template the profile does not set: the default applies there.
It asks what the person wants to change and changes only those lines; everything else stays as
it is, comments and order included. Where the profile has `areas`, it compares them with the
repository's modules and with the areas in use in `draft/` and `ready/`, and proposes what
changed.

#### Scenario: A setting a newer egon added

- **WHEN** the profile was written before egon knew `local_env`
- **THEN** the setup names `local_env` among the settings the profile does not set, with its
  default

#### Scenario: One line changed

- **WHEN** the person asks to change `limits.fix_rounds` and nothing else
- **THEN** only that line of the file differs afterwards

### Requirement: The profile is checked and left to the person

In both cases the setup checks the file with `egon validate .claude/egon.md` until it reports no
problem. It never commits or pushes the profile: the file stays in the working tree, and the
session tells the person to commit it through a pull request.

#### Scenario: A problem in the new profile

- **WHEN** `egon validate .claude/egon.md` names a problem
- **THEN** the session fixes it with the person and checks again before it goes on

#### Scenario: After the last setting

- **WHEN** the profile validates
- **THEN** it lies in the working tree, uncommitted
- **AND** the person is told to bring it in through a pull request

### Requirement: Around the profile, the setup follows doctor

`/egon:setup` first asks whether egon is to run attended or autonomous on this Mac, then runs
`egon doctor` and goes through its findings one by one: for each it says what it is for, shows
the exact command or change, asks, and acts only on a yes. Among them, besides the profile:

- The local settings `.claude/egon.local.md` are made from their template. The setup asks for
  the language the person wants to be addressed in and whether the local page should run; for a
  name of this checkout only where the person runs egon from more than one; and whether this
  egon should build everyone's FRs only where more than one person runs egon on the repository.
- The local files `.egon/` and `.claude/egon.local.md` are ignored through the repository's
  `.git/info/exclude`, never through `.gitignore`.
- Where doctor reports `fr folders`, the empty `.gitkeep` files it names are made in `draft/`
  and `ready/` (and their area folders), and likewise in the folder of the specs, in the working
  tree, for a pull request of the person's.
- In a monorepo, FRs that lie directly in `draft/` or `ready/` are moved into an area after a
  yes; `done/` and `blocked/` stay as they are.

What needs a login, a hidden prompt, a browser or root is the person's own step: the session
gives it as a block "Your turn" and waits. It never changes `.claude/settings.json`,
`CLAUDE.md`, `AGENTS.md` or `.mcp.json`, never types or shows a secret, and never runs
`egon run`.

#### Scenario: No local settings yet

- **WHEN** doctor reports that `.claude/egon.local.md` is missing and the person says yes
- **THEN** the file is made from the template, with the person's language and their choice for
  the local page
- **AND** the lines of the Claude token stay commented out, for `egon secret claude-token` to
  note

#### Scenario: A fix without a yes

- **WHEN** the person says no to a fix
- **THEN** the session does not carry it out, and names it at the end among what is left

#### Scenario: An empty `ready/`

- **WHEN** doctor reports `fr folders`
- **THEN** after a yes, `draft/` and `ready/` each hold an empty `.gitkeep` in the working tree

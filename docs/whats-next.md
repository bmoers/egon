# What's next

As of 2026-12-06. egon is at the end of phase 1 (attended, serial); v0.1.1 is the first public
release, v0.67.0 the current one. The concept, its review and the decisions up to 2026-12-01 were
worked out in an earlier private history; the decisions themselves are in the [ADRs](architecture/README.md), the
facts about Claude Code and GitHub they rest on in [CLAUDE.md](../CLAUDE.md).

---

## 1. Where things stand

### What v0.67.0 does

- **The core** (`bin/egon`, TypeScript on Node ≥ 22.18, no build step, one vendored dependency):
  `run` (the loop without a model), `status`, `watch`, `resume`, `doctor`, `cleanup`, and the
  steps it is made of:
  `validate`, `next`, `reserve`, `block`, `finish`, `brief`, `exec`, `scope`, `weakening`,
  `verify`, `finalize`, `merge-gate`, `merge`; `notify-test`, `telegram link`,
  `app-key import`, `secret`.
- **FRs as files** in `docs/features/<status>/` (ADR-001, ADR-003): the profile and the FRs are
  read from `origin/<base>`, never from a branch; reservation by creating `fr/<id>` on GitHub;
  run state, lock, halt and `events.jsonl` under `<git common dir>/egon/`; the core's worktrees
  under `.egon/worktrees/`, the clones sessions and profile commands work in under `.egon/work/`
  (ADR-010 §2.4). In a monorepo, `areas` in the profile adds one level per area,
  `<status>/<area>/`, with IDs unique across the repository; `/egon:setup` asks for it and
  proposes the areas, and modules may change over time (`done/` keeps an area that is gone).
- **Sessions** `pick`, `build`, `review` as `claude -p` with a JSON schema (ADR-002): deny rules
  for `gh`, `git push`, `git tag`, `git remote`; isolated from the owner's Claude Code setup
  (`--setting-sources project`, `--strict-mcp-config`, an own `CLAUDE_CONFIG_DIR`, no auto
  memory); subagents in the foreground, so a session gives its status after they end
  (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`, v0.1.4); an environment the core builds anew, without a way to GitHub or a cloud; the core
  checks the `init` event for foreign plugins, skills, agents and MCP servers. A session's
  context is compacted only at `sessions.compact_window`, by default 1M (Boris, 2026-12-09:
  Claude Code 2.1.334 lowered its own default to about 400k without notice).
- **Testing and review** (ADR-004): the project's commands instead of frameworks; tests before
  code; `verify` on the base per base commit, a red one tried again up to three times; review
  before the first push with
  `/code-review` on the exact range (level from the size of the diff) and `/security-review`
  (skipped for documentation only), triaged against the FR; findings `fix`, `polish` (form
  only, never a round of its own) and `note`; fix rounds up to the limit, each followed by a
  follow-up review of the fix when the review has seen every file it changed. Red CI egon can
  neither explain nor fix (a log it could not read, the rounds used up, a CI round without a
  commit) is a question to a person, with the PR open: re-run by the person, one more round, or
  block (stop 12; ADR-004 §2.7, Boris, 2026-12-14). So is a red `uat` on the test system with the
  rounds used up: run `uat` again on the same commit, one more round, or block (ADR-004 §2.7,
  FR 0038; not run live). And so are findings of the review with the rounds used up: egon opens
  the PR with the review as a comment and asks for one more round or block (stop 7), and never
  merges it with open findings; a person who accepts them merges it (ADR-004 §2.7, FR 0046; not
  run live). A person may settle it on GitHub instead: a
  question about an FR, the core's or a session's, ends when a person merges or closes the FR's
  PR, and the run goes on from there (ADR-008 §2.1, FR 0049; not run live). An FR whose work a
  person brought to `done/` on the base another way than by its PR is let go; one whose PR a
  person merged is finished as always; one whose PR a person closed waits for
  `egon resume <id> --rebuild` or `--block` (ADR-005 §2.2).
- **Merge** (ADR-006): the merge gate with code PRs and blocking PRs; squash with
  `--match-head-commit`, never `--admin`; `merge: auto` only on a protected base with a required
  check and the dismissal of stale approvals; `merge: manual` stops before the merge; a conflict
  when catching up with the base is a fix round with a strict check of the merge commit (the FR
  folder without git's detection of renamed folders, which took FRs moving from `ready/` to
  `done/` for one); paths
  under CODEOWNERS wait for a code owner's approval, which egon requests again after a dismissal;
  an FR with an owner checklist waits for a person's merge, with `merge: auto` too, and the PR
  and the notice carry the checklist; after the merge, the notice carries only what it names for
  after the merge (Boris, 2026-12-06: FR 0009 of egon.works repeated "Before the merge: read the
  diff" once merged).
  On a base without protection, `merge: auto-unprotected` and `auto-unprotected-codeowners` let
  egon merge by its own gate alone (FR 0019): it waits for the checks the profile names in
  `required_checks`, the agent configuration, `.github/workflows/` and `.github/actions/` wait
  for a person, with
  `auto-unprotected` the paths of CODEOWNERS on the base too; doctor, the PR and the notice say
  so. doctor also names each workflow on such a base that runs a branch's code with a token that
  may write the contents, or with a default egon cannot read, and egon does not take an FR whose
  `touches` reach the CI there (FR 0020).
- **The project's local env files** (FR 0021): `local_env` names files such as `.env`, which the
  core copies into every clone (attended from the person's checkout, autonomous from what `egon
  host env` stores); `env_allow` allows a cloud or registry name by name, never one of GitHub,
  Claude or the core.
- **Bun** (FR 0022): a project with `bun.lock` or `bun.lockb` on the base gets `bun` from Homebrew
  on an autonomous Mac, kept current within its major by the nightly job (host level 7);
  `BUN_CONFIG_*` are registry names, `doctor` warns of a registry token in `~/.bunfig.toml`, and
  egon's hints name Bun's commands.
- **Identity** `user` (the owner's `gh` login) or `app` (a GitHub App: JWT in memory,
  installation token per repository; `doctor` checks app, key fingerprint, installation,
  permissions and the CI logs).
- **Secrets** (ADR-010 §2.3): the Claude token, the app's key and the Telegram token in the
  Keychain or as `file:<absolute path>`; a file is read only when it is the user's own, with no
  rights for group or others, in a folder likewise, and never through a link. `doctor` names
  where each one is.
- **Clones** (ADR-010 §2.4): sessions and profile commands work in clones of their own under
  `.egon/work/` (`git clone --no-local`); the core's worktree stays the copy it checks,
  finalizes and pushes, and takes a session's commits after it. With `operation: autonomous`
  they run as the project's agent user through `sudo -n`, and whatever they started ends after
  each; `doctor` proves the agent reads none of the secret files.
- **Autonomous projects** (ADR-010 §2.2, §2.6): `egon host install` sets one up for the
  repository it is run in (two hidden users, `/var/egon/<project>/`, sudoers, a LaunchDaemon),
  `egon host secret` takes each secret from stdin, `egon host list` shows the projects,
  `egon host do <command>` runs a command as the core user (`watch` follows its sessions), and
  `egon host absent` removes a project again; the shortcut `egon` calls sudo for them. An autonomous run waits out a halt or a failed FR instead of ending.
  `/egon:setup` guides through it; `egon doctor --autonomous` names, without sudo, what
  `install` would refuse and how far the project is. A nightly job per Mac keeps the tools
  current (ADR-010 §2.10, Boris, 2026-12-07): as the owner of Homebrew, never as root, it
  updates the cask `claude-code`, `git`, and `node` within its major; a new major of `node`
  waits for a person. It upgrades nothing while a project's run says that it is busy with an FR:
  it looks again every 5 minutes for up to 3 hours, then leaves the upgrades to the next night
  (FR 0048, Boris, 2026-12-22; host level 10; not run live yet). Every daemon tells its person
  what was updated or failed, and a night that waited in vain; a waiting major
  and a failed night come first at every `egon host` command and every start of the run. A new
  `claude` passes one real session before the run takes up an FR with it, and a new `git` one
  fetch of origin, before the run calls origin with it (FR 0045, 2026-12-22; not run live yet).
  A run on an older `node` than Homebrew's ends once no FR is open, so launchd starts it on the
  new one. What
  `install` sets up as root has a level (ADR-010 §2.11, Boris, 2026-12-08): a release that changes
  it raises the level, and `egon update`, the daemon and every `egon host` command tell the
  person to run `egon host install --yes` once; a test keeps the level honest. `install` runs
  only as the release the base pins, and never sets the core back to an older pin than it runs
  (2026-12-11: from a checkout behind GitHub, an older egon set a daemon back to v0.20.0).
  `install` and `absent` show each step as it ends, with its duration, and the plan before it in
  the same form (`core/form.ts`, FR 0041): a title of at most 48 characters, the path alone below
  it, `✓`, `!` and `✗`, and on a terminal colour and an indicator at the running step. Homebrew's
  own output is no longer passed on. Not run live yet: the owner checklist of FR 0041.
  What `install` does for a thing it keeps, and the core's doctor, show as checks (FR 0047): without
  a counter, and only when they take a second or more or fail. Not run live yet: its owner checklist,
  which says where the minutes of a run with the Docker VM go.
  The other commands of `egon host` and `egon cleanup` follow the same form (FR 0042): `list` has a
  block per project, the tools and the Docker VM, and `egon cleanup` shows what it removes as
  steps and what stays under `Kept`; one item that cannot go gets its `✗` and the rest is still
  removed. `install` and `start` take the core's doctor as data (`egon doctor --json`) and show
  it for the person's terminal. Not run live yet either.
- **Watching** (ADR-002 §2.3, v0.1.3): where nothing is left to do, or an FR waits for an
  approval or a merge, `run` waits and looks at GitHub every two minutes instead of ending; it
  ends on a halt, on `Failed` and with Ctrl-C. `watch: false` or `egon run --once` end it. An
  FR in `ready/` that egon does not take is named with why. An FR that waits for a person, and
  autonomous a halted queue, is said again every `notify_repeat` minutes as a repeat with since
  when, until the state is over; the page shows it once (ADR-008 §2.3, FR 0034). Not run live
  yet: the owner checklist of FR 0034. A pull request that waits says whether it needs an
  approval, after which egon merges, or a person's merge, in every channel, `egon status`,
  `egon watch <id>` and `egon implement finish` (FR 0053; not run live yet).
- **Following a run:** the local page shows each FR with a link to its file on GitHub, the
  session that runs now (model, effort, last action) and whether the run watches, and reloads
  when the run state changes; sessions write their log while they run, and `egon watch`
  follows one in a terminal. A step reads in plain words, on both: the description the session
  gave its command, which the skills ask for, else egon's own words for the commands it knows,
  else the command; `egon watch --raw` shows the commands (FR 0055; not run live yet). Where no
  session works, the run says what it does instead, and since when: `setup` or `verify` on the
  base, a command for an FR, the wait for the checks of a commit with those still open, for a
  deployment or for the test system. It keeps that in the run state (`activity.json`,
  `core/activity.ts`) while the work lasts; its terminal prints it after five seconds and how it
  ended, and `egon watch`, `egon status` and the page's head and cards show it. Information only:
  nothing decides on it, and it is no notice (FR 0054; not run live yet). The
  shortcut `egon` in `~/.local/bin` (`/egon:setup` installs it) starts the pinned version.
  Ctrl-C ends a run cleanly: the sessions it started end too, and no lock, watch or
  activity file stays behind.
- **After the merge** (ADR-005 §2.4, FR 0058): an FR is finished and the queue goes on also when its
  worktree or the agent's clone has uncommitted changes. That folder stays, and the person hears once,
  over Telegram too, which one, and which command of the profile egon saw change the clone last; from
  the merge on, the FR's stage is `deploy`. A run that ends three times in a row with the same
  unexpected error on the same FR makes that FR `Failed` (ADR-005 §2.3), attended and autonomous, so
  that it waits for `egon resume <id>` instead of being started again for hours. Not run live yet.
- **Questions and channels** (ADR-008): a session asks, the core reaches the person and resumes
  the same session with the answer. Channels `local` (a page on 127.0.0.1 on the design system,
  with desktop notifications; a notifier that fails is reported, and `auto` falls back from
  terminal-notifier to osascript) and `telegram` (one bot per repository and machine, answers only
  from the registered user). Or a group instead (ADR-008 §2.2, Boris, 2026-12-09): everything
  goes there, several people may answer, by button, and talk a question over first; the bot
  does not read along, exactly one answer counts, the PR names who gave it, and `/open` shows
  the open question again.
- **Metrics** per session from `modelUsage` (tokens, list price, duration), in the FR's
  implementation notes and in the PR. An FR's duration, on the page and in the notes, leaves out
  its pauses (`Failed`, a question, an approval or a merge by hand, blocked). The page shows the
  cache reads apart from the other tokens: each call reads the whole context again, so they are
  most of the sum (93 % for FR 0002 on egon.works); the notes keep the sum.
- **Setup:** `/egon:setup` guides through `doctor`'s findings and acts only after a yes, and
  asks for every setting of the profile, each with a proposal from the repository (FR 0010);
  `/egon:status`, `/egon:run`; templates for `.claude/egon.md` and `.claude/egon.local.md`.
- **Building in conversation** (ADR-012, 2026-12-18): `/egon:implement <id>` builds an FR in the
  person's own Claude Code conversation, in the FR's clone, with `egon implement start`, `exec`,
  `finish` and `cancel`. The core reserves it as `egon run` does, keeps the FR's text as handed
  over (a draft of the checkout alone too), and `finish` drives it with the steps of `egon run`
  as far as they go now: checks, finalize with the specs, the independent review, push, PR, CI,
  merge as the profile says; it never waits, and findings, stops, a red check and a question of
  the review go back to the conversation, without a limit of rounds. `egon run` never starts a
  build session for it, and leaves a reservation of another machine alone instead of failing it.
  `implement: off` in the profile refuses it.
- **Several instances on one repository, first part** (ADR-013, FR 0024): every checkout has a
  name (`instance`, by default the person's GitHub login, or `autonomous`); a reservation is a
  commit through the API that names it, and `fr/<id>` at that commit; the checks leave that
  commit out; before every push and at every look the core checks that the branch on origin
  still contains its own reservation, else the FR is Failed and nothing is pushed; egon deletes
  a `fr/<id>` on origin only while it is its own, and `egon resume <id> --rebuild` lets such an
  FR go here. A branch
  without run state here is read from its reservation: another instance's is named once with
  who and since when and listed by `egon status`, `egon next` and the page; one under this
  instance's name is named, not Failed, and `egon doctor` warns. A block keeps the FR's
  reservation until its blocking pull request is merged, so no other instance takes an FR that
  is being blocked; a missing login is told apart from GitHub out of reach; a run asks once who
  the person is and refuses without a name; `egon next` shows the queue whatever the name
  (FR 0025). `egon ready` writes `ready_by`, the login of who moved the FR to `ready/`, and with
  `take: mine`, the default attended, a run builds its person's FRs and those without one;
  `take: all`, the default autonomous, builds everyone's; someone else's is named once and in
  `egon next`; only `egon implement start <id>` takes a named FR whoever's it is, and `egon
  reserve <id>` keeps to `take` (FR 0026, FR 0033). A run waits with an FR whose `touches`
  overlap those of an FR built elsewhere, files and folders alike, and takes another that is
  free; `egon next` names what it waits for, and a person who names such an FR takes it all the
  same. A reservation elsewhere older than 24 hours without an open pull request is named once
  by a run, warned about by `egon doctor` and marked in `egon status`; nothing is freed by it
  (FR 0028). It is named once per reservation, across starts of the run, and over Telegram too,
  from its catalog with the instance's name and the date (FR 0029). Two instances ran side by
  side in the open sandbox as two checkouts on one Mac (2026-12-19); two people on two machines
  have not.
- **A fix round continues the build session** (ADR-004 §2.7, FR 0027): the round's build is a
  fork of the FR's last build session, under an ID of its own and with every flag passed again,
  so it starts from what the builder knows; a new session where none can be continued. A
  session's tokens and cost are counted once: Claude Code's totals run on over a session's
  history, and until then a session resumed after a question counted its first run twice.
- **A stop that is cut off** (ADR-005 §2.2, FRs 0043 and 0050; not run live) loses nothing: egon
  records the stop in the run state before it changes anything, opens the blocking pull request
  first, and puts the FR's own (its pull request, worktree, clone and local branch) away only once
  the run state says `blocked`. Cut off before that, the run's next look carries the recorded stop out
  again after its looks at the FR's pull request and reservation, without a session, a check or a
  question; cut off after it, the next look puts away what is left. What the try before left under
  the name `fr/<id>-block` is taken up, so that the FR ends with one blocking pull request: the
  worktree and the local branch are made anew, and a pushed branch, with its open pull request, is
  egon's own at exactly the commit the run state notes. Any other branch of that name on origin,
  and a worktree with someone's changes, stays for a person; nothing is force-pushed. In a client
  project on 2026-12-22 a fetch that hung had left an FR without worktree, clone and stop.
- **Repairs:** `egon doctor --fix` recreates the missing worktree of an FR in progress and the
  entries of `info/exclude`, and touches nothing that needs a decision (FR 0012). It takes
  origin's branch for a missing worktree only where the run state shows no work that branch
  lacks, neither a commit it names nor a build session that ended since the last verify; else it
  says why and names a kept branch `fr/<id>-blocked-<n>` the work may be on, instead of
  deciding (FR 0051; in a client project on 2026-12-22 it had offered origin's reservation
  commit for work that lay on the kept branch). `egon cleanup` lists what finished FRs left
  behind and removes it with `--yes` (FR 0011). It removes the kept work of a blocked attempt
  only with `--kept` and only once its FR is done (FR 0052).
- **Writing an FR:** `/egon:new` questions an idea in rounds into an FR in `draft/` (the ideas of
  grill-me: only what earlier answers make answerable, facts from the repository, done when a
  stranger could decide every requirement), with the ID from `egon id` and the template
  `templates/fr.md`; `/egon:ready` and `egon ready <id>...` open the pull request that moves it to
  `ready/`, which a person merges; several FRs go in one, checked together (2026-12-17). `draft/` and `ready/` keep a `.gitkeep`. A draft
  only the checkout has leaves it as soon as its pull request is open (FR 0056, Boris, 2026-12-24;
  until then it stayed until the merge): egon keeps it whole in its state directory
  (`core/aside.ts`), forgets it once merged, puts it back when the pull request is closed, and on
  request with `egon ready --back <id>`; `egon id` counts it. Not run live yet. A blocked FR
  edited where it lies goes back to the committed version once the base has the edit,
  so `egon sync` follows the base (2026-12-14: in a client project, sync stayed behind such an
  edit until a `git restore`). No FR in a silo
  (Boris, 2026-12-06): `/egon:new` first reads the project's goal (the document `CLAUDE.md`
  names, else `docs/mission-vision.md`), its ADRs and every FR, `done/` included, and names
  them in the FR's `## Context`; the build session reads them too, as information, never as
  scope; `/egon:setup` offers to write the goal document where there is none. An FR's measure
  is `## Requirements` (ADR-011 §2.2, Boris, 2026-12-08): `R1`..`Rn` with their scenarios
  `R1.1`.., each a WHEN and a THEN, and every scenario a test the build session writes first;
  the review gives evidence by these IDs, and the PR description shows each requirement with
  where the tests of its scenarios are. An optional `## Approach` binds the build and the
  review; the build session's summary goes into the PR as "How it was built". FRs in the earlier
  form (`## Acceptance requirements`, `## Test requirements`) stay valid.
- **Specs** (ADR-011, Boris, 2026-12-08): `<paths.specs>/<capability>/spec.md` (default
  `docs/specs`, or `off`) says what the system does today, in OpenSpec's format, with an index
  `README.md` for people. Each requirement's line `Spec:` says what it does to them (`new`,
  `added`, `changed`, `removed`, `none`); `egon validate` checks it against the specs on the
  base and what `depends_on` adds first. A spec the FR starts takes its purpose from the FR's
  `## New specs`, else OpenSpec's placeholder `TBD - created by FR …`, which the index, doctor
  and `/egon:specs` name (Boris, 2026-12-09). `finalize` writes the specs and the index from the
  base, word for word, without a model, in its commit; the scope check leaves them to it, a
  catch-up whose conflict is only in them needs no session, and doctor names a spec the core
  cannot read. `/egon:specs` writes the specs of what is there with a person, one capability or
  area at a time, from the project's earlier requirements, docs, code and tests; it asks where
  the sources disagree and writes only what the code does. `egon specs <capability or area>`
  opens its pull request, checked and with the index; a person merges it, and `/egon:setup`
  offers it. `/egon:new` and the build session read a complete spec before the FRs in `done/`
  that built it (§2.9).
- **Updating egon:** `egon update` shows where a clone stands, installs the pinned version in it
  and, for a newer release, opens the pull request that raises the pin; a code owner merges it
  (ADR-006 2.6). An installed release that the base does not pin refuses to run (FR 0013), and
  `egon sync` refuses it before it changes anything, so every skill stops at its first step and
  names `egon update` and a new session (FR 0030). Not run live yet: the owner checklist of FR
  0030 in the sandbox.
- **Releases of egon** come from CI: tests, type check and `claude plugin validate` on every
  pull request and push; after a green push to `main`, semantic-release makes the release from
  the Conventional Commits, raises the version in its four files and tags it.

### Checked live

In the private sandbox `bmoers/egon-sandbox` (five small FRs: the normal path, a dependency, a
question, a scope stop, a path under CODEOWNERS); details and dates in CLAUDE.md:

- The live probes of the session flags, deny rules and isolation (`test/live/probes.ts`), last
  63/63, also with the plugin pinned in the project settings.
- Runs with `identity: user` and `identity: app`, questions over `local` and `telegram`, a
  conflict round in a path under CODEOWNERS, an approval dismissed by a catch-up and requested
  again.
- A run with the target models (Sonnet for `pick`, Opus for `build` and `review`): all five FRs
  as expected, 3.79 USD in total; single runs, not a general statement.
- The release installed from its tag into the plugin cache: `doctor` without an error or a
  warning, one FR built, reviewed and merged from the cache.
- The update of a project to a new tag (`v0.1.0` to `v0.1.1` in the sandbox): `marketplace add`
  with the new tag, then `plugin update`, as the README says; `marketplace update` alone stays
  on the tag registered first.
- terminal-notifier from Homebrew on macOS 15.7 ends with exit 3 and shows nothing until macOS
  has asked for its permission; until v0.1.2 the core did not notice. Now `egon notify-test`
  fails and says how to get the permission (`terminal-notifier -diagnose`, launch its app once).
- A review session's subagent ran in the background by default (Claude Code 2.1.334): the
  session gave its status before the subagent ended, and `claude -p` went on with further
  results without one, so FR 0002 on egon.works failed twice in review. Since v0.1.4 sessions
  run subagents in the foreground, and the core reads several results correctly.
- Catching up with the base reported a conflict in the FR folder that did not exist: the FR
  branch had moved the last FR out of `ready/`, the base had added a new one there, and git took
  the emptied folder as renamed to `done/`. Since v0.1.5 the core leaves that detection out where
  only the FR folder conflicts through it; in the code it stays.
- An owner checklist that named a secret for before the merge reached the owner only after it;
  the deploy on `main` went red, and `egon resume` lifted the halt with nothing fixed. Since
  v0.1.7 the checklist is in the PR and in the notice that waits for the person, the halt names
  the command that re-runs the failed jobs, and `resume` looks at the checks again first.
- On egon.works (2026-12-03): the logs of nine reviews of one FR showed `/code-review` diffing
  against a stale local `main` in three of them; since v0.3.0 it gets the exact range, and a fix
  round gets a follow-up review. FR 0005 hung halfway through a block since the Finder race
  before v0.2.2; `egon doctor` named it, `egon doctor --fix` recreated its worktree, and
  `egon cleanup` then found nothing to remove. The follow-up review has not run live yet.
- Autonomous operation under launchd, set up with a real `sudo egon host install`: on the
  owner's Mac (2026-12-04, FRs 0001 and 0003, the question answered over Telegram) and on a
  Mac mini set up from `install.sh` over SSH (2026-12-06, FR 0002). There the daemon also
  followed a merged pin PR to v0.17.1 by itself and started again with it.
- Specs (ADR-011): FR 0006 (2026-12-08, v0.24.0) wrote two specs and the index in its merge
  commit, and `/egon:specs` with `egon specs` opened the pull request of a spec; both new specs
  took the FR's goal as their purpose. Since v0.25.0 the FR gives each its own in
  `## New specs`: FR 0007 (2026-12-09) wrote two specs with their own purpose and one with
  OpenSpec's placeholder, which the index and doctor name. `/egon:specs` on a placeholder has
  not run live yet.
- A review session with the core's flags compared the design's images with a build's
  (2026-12-12, before FR 0018): it read them from the git directory of its clone, found a form
  in a row instead of stacked, a changed label, a colour outside the tokens, 20 px more space
  and a monospace value set in sans, and called identical pairs `matches`; 6 pairs with Sonnet
  in 23 s for 0.10 USD. With FR 0018, `egon run` built FR 0014 with three screens in the
  sandbox (#97, 2026-12-12): the build wrote the screenshots into `uat` itself, and the review
  called all six pairs `matches`, which they are.
- A forked skill such as `/code-review` lost its report in a session with `--json-schema` from
  Claude Code 2.1.340 on: its subagent ended with `StructuredOutput`, and the review took that as
  no findings. Since 2026-12-12 a hook of the session settings refuses that call in a subagent,
  and a session in which it still goes through fails (probe 9). A second hook marks every
  subagent that ends without a text answer, whatever the cause, and a mark fails the session; a
  full review must have run `/code-review` and `/security-review` as its brief names them.

### Not yet

- **The page's section "Built elsewhere"** (FR 0024) was made without the style guide and not
  looked at in a browser: to check against it once Boris names it.
- **macOS only:** the Keychain and the notifications are macOS; no Linux, no Docker image.
- **Autonomous only in the sandbox:** the sandbox ran under launchd on two Macs; no real
  project has run autonomously yet.
- `test_env` has the stages `local` (FR 0014) and `remote` (FR 0015); an autonomous project's
  `up` runs in egon's Docker VM when its profile has `instance` (FR 0016, ADR-010 §2.12), installed
  and checked as the agent on the Mac mini, not yet in an autonomous run with Docker (that needs
  the release pinned).
  The paths `builds` and `reviews` are `off` only.
- **A browser in an autonomous run** (ADR-010 §2.13, built 2026-12-21): the agent's commands go
  through a wrapper of root's into the agent's own launchd domain, where Chromium starts; until
  2026-12-20 they ran in the system domain, where it cannot, and a client project's FR blocked
  on it. Not yet run in an autonomous FR: it needs the release pinned and `egon host install
  --yes` (level 8) on the Mac.
- The questions about red CI, about a red `uat` on the test system and about findings of the
  review (ADR-004 §2.7) have not run live; their answers are covered by tests.
  That a re-run comes as a new check run, with a new ID under the same name, is not checked
  live: the core keeps waiting while the list (GitHub's default `filter=latest`, "the most
  recent check runs") still shows the old one, either way.
- `/egon:implement` (ADR-012) ran live once (sandbox-open #19, 2026-12-19, ADR-012 §5), from a
  conversation in egon's own repository that read the skill and followed it. Not run live: the
  slash command in a session of the project itself, with its `allowed-tools` and the project's
  `CLAUDE.md`; a fix round; a question of the review; the stage `local`.
- The reservation commit (FR 0024) ran live once, as the app (sandbox-open #12, 2026-12-18), and
  its calls were checked with a person's token too. Two instances ran side by side as two
  checkouts on one Mac (FR 0028, 2026-12-19). Not run live: a full run with `identity: user`,
  two people on two machines, and a branch that is gone or reserved again while an FR is in
  work.
- No FRs written by egon itself (ADR-009 is not written), no parallel builds, no adapter for the
  `command` channel.
- `telegram` in a group (ADR-008 §2.2) ran live with one person (sandbox #73, 2026-12-09): a
  button press reaches a bot in privacy mode, and an own answer through the prompt counts. Not
  run live: `/open`, a second person (the short message to someone not registered, whether the
  prompt opens the reply for the person named alone), a group that becomes a supergroup.
- **The residual gap (H1):** in attended operation a session runs as the owner's macOS user. The
  deny rules and the rebuilt environment close the direct ways to GitHub and the clouds, but
  `git -C <dir> push`, `bash -c '…'` and plain `ssh` with `UseKeychain` get through, and a
  session can reach whatever the owner's user can reach, on that whole machine. Only a separate
  user closes it (ADR-002 §2.5).

### Open on the dashboard

Nothing the run state holds is left off the local page. The last gap, the next step of a
`blocked` FR, came with FR 0001 (2026-12-12): its card shows the stop condition, what it takes to
continue and the blocking PR while that PR waits, as the notice `stopped` says. It had been kept
in `docs/features/draft/` for egon to build on itself; it was built by hand after all and lies in
`done/`: egon has no profile of its own yet, and egon building egon is a topic of its own.

What the first weeks on egon.works showed a person misses (Boris, 2026-12-03) came as FRs 0003
to 0009, built by hand on request and kept in `docs/features/done/`: long lines wrap; the page
and the terminal speak English while notifications and Telegram keep the person's language; a
fix round stays in the review step; "Look again now" ends a watching run's pause; the card shows
the session's last steps; the notices of earlier runs show, and settled ones fold under
"Earlier".

The link of the FR ID to its file (draft FR 0002) came with v0.1.3, built by hand on request.
Closed without an FR (Boris, 2026-12-01): a hint per option (it would need the sessions'
schema, the `build` skill and Telegram, so a decision on ADR-008). There is deliberately no
approve or reject on the page: egon never approves.

---

## 2. Decisions

| ADR | Topic                                          | Core                                                                                                                           | Status                 |
| --- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| 001 | File-based workflow with stages and status     | folder = versioned status, branch `fr/<id>` = reservation, merge = deploy and complete; four values only in the run state      | Accepted               |
| 002 | Orchestration: the core drives, sessions judge | `egon run` as a loop without a model; sessions `pick`, `build`, `review` as `claude -p`; deny rules; attended or autonomous    | Accepted               |
| 003 | Feature request as a file, storage and profile | `docs/features/<status>/NNNN-x.md`, syntax of `touches`, profile from `origin/<base>`, limits                                  | Accepted               |
| 004 | Autonomous testing and independent review      | commands instead of frameworks, review before the first push, triage against the FR, the core checks, the session judges       | Accepted               |
| 005 | Stop conditions, status and cleanup            | twelve general stops; status instead of a stop; `finish`, `resume`                                                             | Accepted               |
| 006 | Merge, release and permissions                 | merge gate with three kinds of PR, `merge: auto` only with a protected base, `auto-unprotected*` by the gate alone; GitHub App | Accepted               |
| 007 | Design in egon                                 | `/egon:design` with a person; the system and the screens as HTML, CSS, rendered images; `build` builds them                    | Accepted, from phase 4 |
| 008 | Questions and channels                         | the core as the messenger, `--resume` with the answer; adapters `local`, `telegram`, `command` (not built)                     | Accepted               |
| 010 | Autonomous operation                           | two hidden users per project, the agent in clones of its own, secrets as files, one LaunchDaemon per project                   | Accepted               |
| 011 | Specs: what the system does today              | `docs/specs/` per capability; FR requirements with scenarios; the core updates the spec in `finalize`                          | Accepted               |

---

## 3. Roadmap

Each phase is usable on its own.

### Phase 1: attended, serial (done with v0.1.1)

The core, the three sessions, the channels `local` and `telegram`, `identity: user` and `app`,
`doctor` and the setup skill; checked in the sandbox with the target models.

### Phase 2: the first real projects

- **egon.works first**, the website of egon (Astro): a required check in CI (build, drift
  against egon's tag, internal links), a ruleset on `main` like the sandbox's (pull request, code
  owner review, the required check strict, squash only, `dismiss_stale_reviews_on_push: true`, a
  bypass only for the owner in the mode "pull requests only"), CODEOWNERS for the agent
  configuration and the gates, the GitHub App, a profile through `/egon:setup`, and a test runner
  so that FRs can have tests first. The first FRs there calibrate with `merge: manual`.
  **Set up on 2026-12-02:** all of this is in place (CI job `check` with design system, types,
  build, tests of the built pages and drift against `v0.1.1`; ruleset; the app installed; pin
  `v0.1.1`; profile with the target models), `egon doctor` without an error. The site's pages
  are checked against `v0.1.1`. FR 0001 is merged; FR 0002 failed in review on v0.1.3 (several
  results, see above), went through review on v0.1.4 (PR #9), then failed on the false conflict
  in the FR folder (see above); resumed on v0.1.5, it caught up with `main` without a conflict,
  and the review found two statements egon does not do: stop 7, in `blocked/` until the page
  or the FR changes. FR 0003 (deploy and release after a green `main`) is merged; its deploy
  waits for the Cloudflare token in the environment `production` and a re-run.
  **On 2026-12-03:** FR 0002, reopened, is merged (#19, the page "Work with egon"); FR 0005
  finished its block on the new pin (stop 7, #22); the pin went to `v0.6.0` (#20) and `v0.7.0`
  (#21), `v0.7.1` follows.
- **Then the first client project:** `identity: app`, because waiting for a code owner's
  approval needs a pull request that is not the owner's own (GitHub does not let anyone approve
  their own); the ruleset with `dismiss_stale_reviews_on_push: true`, without which egon refuses
  `merge: auto`; `merge: manual` for the first FRs.
- A live run with a fix round on v0.3.0 or later: does the follow-up review hold, and what does
  it save against the full review (3 to 4 USD per round on egon.works)?
- Evaluate the metrics of the first FRs (cost, review findings); adjust limits and stop
  conditions.
- **ADR-009, FRs written by the agent**, and the command `report`. Decided already (Boris,
  2026-12-05, ADR-003): such an FR chooses its build's model and effort too, within
  `sessions.build_allowed_by_agent`, by default `build_allowed`'s; the session that writes it
  judges what fits, as `/egon:new` does.
- Draft FR 0001 of the local page, built by egon on egon itself. First egon needs its own setup
  in this repository: `/egon:setup` for the profile, the pin and the app.

### Phase 3: autonomous

Designed in ADR-010 (accepted 2026-12-03): several projects side by side on one Mac, each with
a pair of hidden, marked macOS users (`_egon_<project>` for the core, `…_agent` for sessions and
profile commands, started through `sudo`), the core's repository and the agent's own clones
under `/var/egon/<project>/`, the secrets as files with mode 0600, and a LaunchDaemon that keeps
`egon run` alive; Telegram as the channel. `sudo egon host install`, `egon host list` and
`sudo egon host absent` set a project up and remove it again, so nobody maintains accounts by
hand.

Checked live on the owner's Mac on 2026-12-02 (`test/live/host-probe.sh`, ADR-010 §2.9): users,
sudo, secrets and launchd hold as designed, and `claude -p` ran as the agent under launchd
without a login session. The first draft's shared `.git` did not hold: the agent could run
commands as the core through `.git/config` and a worktree's `commondir`; the agent now works in
clones of its own and the core fetches from them. People's homes must be closed to others, and
`claude` and `node` come from Homebrew. In this order, each a pull request:

1. Secrets as `file:<path>` (built 2026-12-03, also usable attended).
2. Sessions and profile commands under the agent user, in clones of its own (built
   2026-12-03; attended operation works in clones too, as its own user).
3. `egon host` and the LaunchDaemon (built 2026-12-03; not yet run with `sudo` on a Mac).
4. `/egon:setup` for the autonomous way (built 2026-12-03): the skill asks for the way first,
   `egon doctor --autonomous` names what `install` would refuse, and the person runs every
   `sudo` command in their own terminal. The project takes the Telegram bot of the checkout.
5. A live run with the sandbox on the owner's Mac, then the Mac mini. First attempt
   (2026-12-04, v0.10.0): `install` made the project, and the core's doctor kept the daemon
   from loading. The core user has no gh login, and in a private repository git could not reach
   origin before the profile was read. Since then the core reaches origin with the app's token
   from its first fetch on; the commands for the person's terminal start egon with Homebrew's
   `node` first and stand apart in `install`'s output; and `install` closes the person's own
   home and gets `node` and `claude` from Homebrew itself. Second attempt (v0.11.0): the daemon
   loaded, and the pick session failed, since the agent could not read the run state the core
   kept private. Since v0.11.1 that state is the project group's to read. With it:
   - `install` updates the core's plugin to a new pin and checks that it runs it;
   - the core's doctor fetches `origin` before it checks;
   - notices of an autonomous project name `egon host do status`.

   Third attempt (v0.11.1) ran. FR 0001 and FR 0003 were merged by the app, the question of
   0003 was answered over Telegram, and it cost 0.63 USD for both. Since then:
   - the shortcut calls sudo for `egon host` itself;
   - `egon host do watch` follows the sessions;
   - an answer taken is said back in the chat and in `run.log`;
   - `egon update` renews an older shortcut by its number, lets the checkout follow the base,
     and closes a pin PR it supersedes;
   - for the start on a new Mac, `install.sh` (`curl … | sh`) installs node, gh and Claude Code
     from Homebrew and logs gh in;
   - every step left to the person stands apart, last in the output, in a block "Your turn"
     (where, numbered steps, each command alone on its line), in egon's commands, `install.sh`
     and `/egon:setup`, always in English (Boris, 2026-12-05); the skill writes it in the core's
     form in a code block, since in Claude Code's terminal a command in a Markdown list loses its
     indent and reads as text (the second Mac's setup; checked with 2.1.337), asks its
     questions with `AskUserQuestion`, never in a message with a block, and gives one block per
     thing and place;
   - over SSH the login keychain stays locked and nothing may ask to unlock it (`security`
     exit 36, -25308; the second Mac's setup), and an unlock holds only in its own SSH login:
     `install.sh` puts `security unlock-keychain` into its block before `claude`, doctor checks it (`keychain`, with `security show-keychain-info`,
     read only), `egon secret` says so before it asks, and the Keychain wrapper names the way out;
   - `egon secret claude-token` notes `claude_token: keychain` and `claude_token_created` in
     `.claude/egon.local.md` itself, line by line, comments kept (Boris, 2026-12-05: the block
     that asked the person to copy them there was unclear); the template has both lines
     commented out, no placeholder date;
   - an FR chooses its build's model and effort (ADR-003, changed 2026-12-05): `/egon:new`
     asks for both, separately, recommending what the FR needs, and writes `build`; only a
     `sessions.build_allowed` list with values limits it (it was: nothing allowed without one);
     FRs egon writes choose within `build_allowed_by_agent`, by default the same (for
     ADR-009); `egon doctor` shows which role and which FR in `ready/` runs with what, and
     why; `egon run` names a refused FR while it takes others;
   - `egon doctor` reads (Boris, 2026-12-05: 25 lines of ok with an error between them, lines
     of 250 characters): what needs attention first, with its fix; then every group under a
     heading (This Mac, Repository, GitHub, Channels, Sessions, Autonomous, Run state), one mark
     per check (✓ ! ✗, in colour on a terminal, not with NO_COLOR), wrapped at the terminal's
     width up to 100; the sessions as a table; `--json` unchanged;
   - doctor no longer calls a merged FR whose finish was cut off an error (the second Mac:
     `egon host stop` during finish left it `running` without worktree and branch, and
     `egon host start` refused): post_merge green means the next run finishes it;
   - the daemon follows the pin itself (Boris, 2026-12-06): once a person merged the pin PR, the
     next look installs exactly that release as the core user, says so (Telegram names the
     release) and ends, and launchd starts the new one; only from the repository the daemon's
     marketplace came from, a new source stays a person's; no `egon host do update` any more, which
     stays the way by hand when the install fails; checked live on the Mac mini, v0.17.0 to
     v0.17.1 (sandbox PR #62);
   - `egon host stop` and `start` (Boris, 2026-12-05), one project at a time, so several run on
     one Mac and the others run on: stop disables and boots out its daemon, which stays stopped
     after a restart too; start loads it again once doctor passes as the core user; install
     leaves a stopped daemon stopped, absent clears the stop; the shortcut (egon-shim 3) runs
     both through sudo;
   - an error that asks the person to act carries its steps (Boris, 2026-12-06: the command in
     the line of a locked keychain was easy to miss): the CLI prints them in a block "Your turn"
     after the error's line, with the same command again where that is the next step; doctor
     shows them as the fix, and a run's failure, a notice and an event keep them in their line;
   - `build` and `review` list tags with `git for-each-ref` (egon.works FR 0010, 2026-12-06:
     `git tag --sort` in a command line that also cloned egon was denied, and the review took it
     for a denied clone and read the person's checkout instead);
   - `egon secret claude_token` and `telegram_token`, as the settings spell them, work too;
   - git from Homebrew for the autonomous way (the second Mac's first run: Apple's git 2.39.5
     refused the agent's `clone --no-local` of the core's repository as dubious ownership);
     `install` gets it like node and claude, doctor `--autonomous` names it first; a run's
     unexpected end is kept in the run state and said once, where launchd starts the run again
     every few minutes, then once a day while it lasts, and `egon status` shows it until a run
     gets past it (watching, an end of its own, or an FR that got somewhere: merged, waiting
     for an approval, a stop); the hint to `egon host do status` no longer says "with sudo" (the shortcut
     calls it);
   - sudo's files before egon's rule (the second Mac: Colima's `/etc/sudoers.d/colima`, 0644,
     stopped `install` with visudo's words alone): a foreign file that is root's and written by
     no one else but not 0440, `install --yes` sets to 0440 itself (listed first, and by doctor
     `--autonomous`); one not root's or writable by others it refuses, with how to check it;
     `visudo -c` runs before egon's rule too; every stop of `install` ends in a block "Your turn";
   - a fresh clone with the Keychain kept (the second Mac's setup, done twice): `egon update`
     installs the pin through the person's gh login while the app has no settings yet, and
     proposes the pin PR only with the app; doctor names a Claude token or an app's key the
     Keychain holds but the settings do not, with the lines, not a new token or key;
   - a bot that may join groups (`can_join_groups` from `getMe`, Bot API 10.5): doctor warns,
     `egon secret telegram-token` names `/setjoingroups` in BotFather, and so does the skill;
   - `egon secret claude-token` and `egon secret telegram-token` store a token in the Keychain,
     asked once and hidden, checked first, instead of `security add-generic-password -w`, which
     asks twice and says nothing.

   `egon host absent` removed the project again (2026-12-05); the restart of the Mac was left
   out (Boris).

   The Mac mini, set up from `install.sh` over SSH (2026-12-05 and 06): the daemon built FR
   0002 and merged it as the app (sandbox PR #59); after the pin PR for v0.17.1 (sandbox PR #62)
   it installed that release itself and started again with it. Most of the points above came
   from this setup.

### Phase 4: extensions

- The test stages (ADR-004 §2.2, Boris, 2026-12-11), drafted in `docs/features/draft/` and
  changed the same day after an independent review:
  - FR 0014, `local`, built: an instance of the worktree before the push, `up` kept running by
    the core on `EGON_PORT` under the name `EGON_INSTANCE`, `uat` against it, `down` always and
    wherever an instance may be left, no registry login, no secret.
  - FR 0015, `remote`, built: the CI/CD deploys, egon takes the URL from GitHub's deployment of the
    commit, checks it against `deploy_url`, runs `uat` against it with the secrets of `uat`,
    which only the core reads and which it replaces in every output, and writes the result into
    the PR; egon's merge waits for green, a person's never; the app reads Deployments.
  - FR 0016, built: Docker for the agent on one Lima VM of egon per Mac without mounts, owned by
    a hidden user and kept running by egon's LaunchDaemon, a rootless daemon per project with
    `instance` whose socket only its group reaches, the VM sized from the projects' `instance`,
    pruned every night as its owner (ADR-010 §2.12); the proof of concept and the probe held.
  - Checked live first, each in its FR: the VM (0016). Done on 2026-12-11, as ADR-004 §2.2
    assumed (CLAUDE.md): for 0014 the Bash time limit of a session and Docker under egon's own
    `DOCKER_CONFIG`; for 0015 the commit of a deployment on `pull_request` (the PR's head) and
    `inactive`.
- Design (ADR-007): FR 0017 built (`/egon:design`, the design system and an FR's screens as
  HTML with images rendered by `egon render` without a network and held by a manifest,
  `egon design`, `egon ready` with the screens, `validate` and `doctor`). FR 0018 built: the core
  takes an FR with design with the stage `local`; the build brief names the system and the
  screens; `uat` saves the images into `$EGON_SHOTS/<id>/` in the git directory of the clone,
  one folder per round, which the core makes and lists as the agent; a missing image is a fix
  round; the review compares every pair and gives each a verdict, which the core checks.
- Build in parallel, merge serially (ADR-002 §2.3).
- A manifest flow for the GitHub App, if the checklist gets in the way.
- A Docker image with its own ADR, when a Linux or cloud host comes up.

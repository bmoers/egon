---
name: setup
description: Sets up egon for this repository and this machine, attended or autonomous, step by step with the person, after the findings of egon doctor. Started by a person as /egon:setup.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon doctor *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon notify-test), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon validate *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon host list)
---

# Set up egon

You help a person set up egon in the repository of the current directory. Speak in
the language the person uses with you; the blocks for what the person does by hand are always
English (below). `egon doctor` decides what is missing; you propose each fix, and you carry
out a fix only after the person said yes to exactly it.

## What the person does by hand

Every step that is the person's (a command in their own terminal, a click in the browser, a
message in Telegram) stands apart from the rest, so that it is never unclear how to continue
(Boris, 2026-12-05). egon's commands and `install.sh` print such steps as a block "Your turn";
your messages use the same block, so that it looks the same wherever it comes from, and it is
**always in English**, whatever language you speak with the person otherwise:

- At the top of a message, one line on where the setup stands, for example
  `**Setup:** gh ✓ · GitHub App ✓ · **open:** Claude token, Telegram`.
- At the end of the message, with nothing after it, one block in a code block tagged `text`,
  in egon's form. Claude Code's terminal shows a code block's lines as they are, but a command
  in a Markdown list loses its indent there and reads as a line of the text above it: on the
  second Mac the person did not see `claude setup-token` as a command (2026-12-05; checked
  with Claude Code 2.1.337). So no Markdown in the block, no list, no bold, no backticks; they
  would show as they are:

  ````text
  ── Your turn ───────────────────────────────────────────────────────────

  In your own terminal, in /Users/me/Apps/project; not with ! in Claude
  Code, where a hidden prompt stores nothing:

    1  Make a Claude token. It opens the browser; at the end the terminal
       shows the token, which begins with sk-ant-. Copy it.

         claude setup-token

    2  Store it. It asks once and hidden: paste, press Enter; nothing
       shows while you paste.

         egon secret claude-token

  Then say "done" here, and I check it with egon doctor.

  ────────────────────────────────────────────────────────────────────────
  ````

- The form: a rule `── Your turn ` filled up with `─` to 72 columns; one sentence on where,
  ending with a colon: in your own terminal and in which folder, in your browser, in Telegram.
  Then the steps, numbered `  1  `, their text wrapped at 72 columns under an indent of five.
  Each says what it is for, then what the person will see: a browser that opens, a password
  prompt, a hidden paste, a file that downloads. Every command, line for a file or URL to open
  stands alone on its line under an indent of seven, never wrapped, exactly as it is to be run:
  no `$`, no comment, nothing left to fill in that you know. A step in the browser names every
  field and button by its label, in quotes. A single step has no number, its text an indent of
  two, its commands of six. A blank line between all parts. The line "Then …" says how it goes
  on; a rule of 72 `─` closes the block.
- A block that an egon command printed goes into your message as it is, with your "Then …"
  line before its closing rule: Claude Code folds a command's output, so the person sees it
  only in your message.
- A question goes through `AskUserQuestion`, never as text in a message with a block: a yes
  to a fix you would make, a choice between ways. Several fixes found together can be one call,
  one question each. Ask before the block that depends on the answer.
- One block per message, for one thing in one place. Steps elsewhere or for something else
  (delete the key file, make the bot) go into a block of their own, after the person's "done".
  Where two places belong together, such as making the bot in Telegram and then storing its
  token in the terminal, the where line names both in their order, and each step begins with
  where it happens.
- After the person's "done" (in any words), check with doctor, mark the step ✓ in the status
  line, and only then give the next block.
- `egon` in a block is the shortcut. Offer it (doctor's `shortcut`) before the first block that
  names `egon`; until the person has it on their PATH, write the full path
  `${CLAUDE_PLUGIN_ROOT}/bin/egon` instead.

## Attended or autonomous

Ask first how egon is to run for this repository on this Mac:

- **Attended:** the person starts `egon run` in this checkout, as their own user.
- **Autonomous** (ADR-010): a LaunchDaemon runs it under two hidden users of its own, from boot
  and without anyone logged in, and asks over Telegram. It builds on the attended setup:
  `egon host install` makes the project's settings from this checkout's. So go through the
  steps below as for attended, with these differences: the GitHub App is needed whatever the
  profile's `identity` says, and so are Telegram, the Claude token and the shortcut `egon` (the
  `egon host` commands start through it); terminal-notifier and the local page are for a person
  at this Mac and not needed (offer them only if the person also wants to run attended here).
  Then follow "The autonomous way" below.

## Steps

1. Run `${CLAUDE_PLUGIN_ROOT}/bin/egon doctor --json`, for the autonomous way
   `${CLAUDE_PLUGIN_ROOT}/bin/egon doctor --autonomous --json`. Summarize the findings: errors
   first, then warnings, each with its fix.
2. Go through the findings one by one. For each, say what it is for, show the exact command
   or change, ask with `AskUserQuestion`, and act only on a yes:
   - **The login keychain,** when doctor reports `keychain`: over SSH it stays locked, and
     nothing may ask to unlock it, so nothing can be stored there or read from it. An unlock
     holds only in the SSH login it ran in, and doctor here sees this session's. Its block
     comes first, before the GitHub App's key, the Claude token and the bot token, which all go
     into it: the person ends Claude Code (`/exit`), runs `security unlock-keychain` in that
     terminal (it asks for their login password; nothing shows while they type), and starts it
     again there with `claude --continue`. A terminal of their own over SSH needs its own
     unlock; `egon secret` says so there before it asks for a token.
   - **Kept in the Keychain:** when doctor says the Keychain holds a Claude token or an app's
     key that `.claude/egon.local.md` does not name (settings lost, a fresh clone), write the
     lines its `fix` names after a yes; no new token, no new key.
   - **Install a tool:** take the command doctor gives in `fix` (`brew install gh`,
     `brew install terminal-notifier`) and run it after the yes. For Node, ask first how the
     person manages versions (mise, nvm, fnm, asdf, Homebrew) and use that tool's command for
     Node 22.18 or later; do not assume Homebrew.
   - **The shortcut `egon`,** when doctor reports `shortcut`: copy
     `${CLAUDE_PLUGIN_ROOT}/templates/egon-shim` to `~/.local/bin/egon` and make it executable,
     after a yes. It finds the version the repository pins by itself, so `egon run` works in
     every repository with egon and after every release. When `~/.local/bin` is not on PATH,
     show the line for the person's shell profile (`export PATH="$HOME/.local/bin:$PATH"`); they
     add it themselves.
   - **terminal-notifier's permission,** when doctor's `fix` for `notifications` says to
     register its app with LaunchServices: macOS asks only for an app it knows, and the
     Homebrew Cellar is not where it looks. Run the two commands of that `fix` (`lsregister -f`
     with the app's path, then one notification) after a yes; macOS shows its prompt. The
     person allows notifications and sets the alert style to Banners in System Settings >
     Notifications > terminal-notifier. When doctor says macOS answers "denied", the fix names
     `tccutil reset`, which lets macOS ask again. Then run doctor again and offer
     `${CLAUDE_PLUGIN_ROOT}/bin/egon notify-test`; if the test notice shows only in
     Notification Center, a Focus is on. If macOS still does not ask, offer `notify: osascript`
     in `.claude/egon.local.md`.
   - **Ignore the local files:** append `.egon/` and `.claude/egon.local.md` to
     `.git/info/exclude` of the repository (the path doctor names), never to `.gitignore`.
   - **Local settings:** create `.claude/egon.local.md` from
     `${CLAUDE_PLUGIN_ROOT}/templates/egon.local.md`; ask for the language the person
     wants to be addressed in and whether the local page should run (`channels.local`). Where
     the person runs egon on this repository from more than one checkout, ask for a name for
     this one (`instance`); otherwise leave the line commented out, and the name is their
     GitHub login. Where more than one person runs egon on the repository, say that each egon
     builds the FRs its own person moved to `ready/` (`take: mine`, the default), and ask
     whether this one should build everyone's (`take: all`); with one person, leave it. Leave
     the two lines of the Claude token as the template has them, commented out:
     `egon secret claude-token` notes them (step 3).
   - **Profile** (`.claude/egon.md`): the person decides every setting; nothing stays on a
     default they have not seen. `${CLAUDE_PLUGIN_ROOT}/templates/egon.md` names every
     setting with a one-line comment and its default. Go through it in groups, one group at a
     time:
     1. the base and the paths: `base`, `paths`, `areas` (see the monorepo step below),
        `test_env`;
     2. the commands: `commands.*`, `lockfiles`, `weakening_patterns`, `env_pass`, `local_env`,
        `env_allow`;
     3. merge and identity: `merge`, `identity`, `implement`, `language`, `permission_mode`;
     4. the sessions and the review: `sessions.*`, `review.*`;
     5. the limits: `limits.*`.

     For each setting say in one sentence what it does, name its default and your proposal,
     and ask. The person may take a whole group's defaults at once ("defaults for the
     limits"). Where a proposal comes from, say so:
     - `base`: the repository's default branch (`git symbolic-ref --short
       refs/remotes/origin/HEAD`).
     - `commands.verify` and `commands.setup`: the project's own scripts (`package.json`
       scripts, a `Makefile`, a `justfile`, `pyproject.toml`). Propose only commands that
       exist there; `verify` runs every deterministic gate (tests, type check, lint) in one
       command. A project with `bun.lock` or `bun.lockb` at its root runs on Bun: propose
       `bun install --frozen-lockfile` for `setup` and `bun test` or `bun run <script>` for
       `verify`, never npm. Say that egon gets Bun from Homebrew on an autonomous Mac, and
       that `egon doctor` warns when `~/.bunfig.toml` holds a registry token as a value.
     - `lockfiles`: the lockfiles that exist in the repository (`package-lock.json`,
       `bun.lock`, `bun.lockb`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`, `uv.lock`,
       `poetry.lock`, `go.sum`, …).
     - `weakening_patterns`: the ignore comments of the tools the project uses
       (`biome-ignore`, `eslint-disable`, `@ts-expect-error`, `# noqa`, `nosemgrep`, …).
     - `merge`: `auto` only when `egon doctor` reports no problem with `base protection`,
       else `manual`. When doctor reports the base without protection and it cannot be
       protected (a private repository on GitHub Free), name `auto-unprotected` and
       `auto-unprotected-codeowners` as well, and what they cost: egon then merges by its own
       gate alone (ADR-006 §2.1). It waits for the checks the profile names in
       `required_checks` and wants them green; a push to the base between its gate and the
       merge is not held off; a pull request that touches the agent configuration,
       `.github/workflows/` or `.github/actions/` always waits for a person, and with
       `auto-unprotected` one that
       touches a path of CODEOWNERS too. Never pick one of them yourself: ask the person, and
       if they choose one, ask for the CI's job names for `required_checks` (`ci`, as a
       ruleset names a check, not `CI / ci (pull_request)` as a pull request shows it); each
       must run on pull requests and on pushes to the base, where `post_merge` waits for it.
       Nothing at GitHub stops a push to such a base, so advise `permissions: contents: read`
       at the top of each workflow that runs on pull requests or on pushes to branches: with a
       token that may write, a test a build session wrote could push past egon's gate. Show
       doctor's line `ci token`, which names every workflow that does not (FR 0020). Say too
       that egon does not take an FR whose `touches` reach the CI on such a base: a person
       builds those.
       With `auto` or `manual`, `required_checks` stays empty.
     - `local_env`: when the repository has a `.env` (or `.env.local`) that git ignores and its
       compose file, scripts or code read, propose it, and say that egon copies it into every
       clone and that sessions may read it: it should hold development values only. It must be
       ignored by git, and a name like `GH_TOKEN` or `ANTHROPIC_API_KEY` in it keeps it out;
       `egon doctor` names the line. Autonomous, `sudo egon host env` stores the copy.
     - `env_allow`: only when the person says the tests need a cloud or a registry credential,
       by name (`GOOGLE_APPLICATION_CREDENTIALS`, `NPM_TOKEN`, …). Say what it costs: a session
       and the code it writes may use it within its rights, so an account of its own with a
       budget or a small scope; doctor warns for each. Never propose one yourself.
     - `language`: the language of the repository's documentation and commit messages.
     - `paths.specs`: `docs/specs`, where the core keeps the specs of what the system does
       today (ADR-011); `openspec/specs` where the project keeps OpenSpec's specs; `off` only
       when the person wants no specs.
     - `paths.design`: `docs/design`, where the design system and an FR's screens lie as HTML
       and CSS with images rendered from them (ADR-007); `off` for a project without a UI.
       With it on, `design.viewports` (default `1280x800` and `390x844`) and `design.themes`
       (`light`, and `dark` when the UI has a dark mode). `egon render` needs the project's
       Playwright with its Chromium; doctor's line `design` says whether it is there.
     - `sessions.compact_window`: `1M`, so a session is not compacted on its way; a summary
       loses what failed and what the review has seen. `400k` costs less in a long session,
       at that price. `auto` follows Claude Code's own default, which changed without notice
       in 2.1.334.
     - `test_env`: `none`, or a list of the stages in the order `local`, `remote`
       (ADR-004 §2.2). `local`: an instance of the worktree that acceptance tests run against
       before the push. `remote`: the test system the project's CI/CD deploys a pull request
       to, after the push. A project may have one of them or both.
     - With `remote`:
       - `deploy_environment`: the GitHub environment the deploy job references (default
         `test`), and `deploy_url`, required: the origins its test systems may have, `https`
         only, `*` for characters within one label (`https://pr-*.test.example.com`). egon runs
         `uat` against no other URL.
       - Show `${CLAUDE_PLUGIN_ROOT}/templates/deploy-test.yml`, the skeleton of the deploy job,
         and say what its comments say: the person puts it into the project's workflow and
         fills in the deploy (egon never writes `.github/`); the token of that environment
         reaches the test system only, never production; no filter by paths.
       - `uat_secrets`: names of the accounts `uat` logs in with, of a test system with test
         data only. They are stored twice: in GitHub's secrets for the deploy and the seed, and
         by the person with `egon secret uat <NAME>` (autonomous: `egon host secret uat
         <NAME>`); only the remote `uat` gets them.
       - The GitHub App needs Deployments: read: on the app's page, Permissions & events,
         Repository permissions, then accept it in the installation. `egon doctor` checks it.
     - With `local`, propose the commands from the project:
       - `up`: what starts the instance in the foreground on `$EGON_PORT`, under the name
         `$EGON_INSTANCE`. With a compose file `docker compose -p "$EGON_INSTANCE" up --build`,
         its entry point mapped to loopback, `127.0.0.1:${EGON_PORT}:<port>`: Docker publishes
         a port without a host address on every interface. Without Docker, the dev server's
         script with that port.
       - `uat`: the acceptance tests against `$EGON_ENV_URL`, headless (Playwright, …).
       - `down`: with compose `docker compose -p "$EGON_INSTANCE" down -v --remove-orphans`.
         It runs after every cycle and wherever an instance may be left, so it must do no
         harm when nothing is up.

       Say that `up` builds what it runs into the image, without a bind mount of the
       worktree; that the local seed is small and comes from the worktree (ADR-004 §2.8);
       that no registry login is used locally. When `up` uses Docker, set `instance` with
       what one instance needs (`cpus`, `memory`, `disk`; ask, and propose the defaults 1,
       `1GiB`, `10GiB` for a web app, more with a database): autonomous, `egon host install`
       gives the project a Docker daemon of its own in egon's VM only then, and sizes the VM
       from it (ADR-010 §2.12). Without Docker, leave it out.
     - Settings egon does not build yet (`paths.builds`, `paths.reviews`): say so, and keep
       the default.

     - **No profile yet:** write it from the template with the chosen values, the template's
       comments kept, so the file explains itself later.
     - **A profile exists:** show its values group by group. Then, apart from them, name every
       setting of the template it does not set: the default applies there, and a setting a
       newer egon added shows up this way. Ask what the person wants to change, and change only
       those lines; everything else stays as it is, comments and order included.

     Then check it with `${CLAUDE_PLUGIN_ROOT}/bin/egon validate .claude/egon.md` until it
     reports no problem. It is agent configuration: leave it in the working tree and tell the
     person to commit it through a pull request. Never commit or push it.
   - **Areas in a monorepo** (ADR-003 2.3): when you create the profile, ask whether the
     repository is a monorepo, several apps or modules in one repository. If yes, look at its
     structure (the folders under `apps/`, `packages/`, `services/` and the like, or the
     workspaces its build tool names) and propose the areas: kebab-case names, one per module,
     plus one for FRs across modules (`shared`). The person confirms or changes the list; it
     goes into `areas` of the profile. FRs then lie in `<features>/<status>/<area>/`. For FRs
     that lie directly in `<features>/draft/` or `<features>/ready/`, propose an area each and,
     after a yes, move them with `git mv` in the working tree, for the same pull request as
     the profile. Leave `done/` and `blocked/` as they are: they keep the area an FR had.
     When the profile has `areas` already, modules may have changed since: compare the list
     with the repository's modules and with the areas in use in `draft/` and `ready/`, and
     propose what changed. A new module is a new entry; a renamed one also moves its folders in
     `draft/` and `ready/`; a removed one leaves `done/` and `blocked/` alone. The same rules as
     for the profile apply: working tree only, the person commits through a pull request.
     Check the result with `${CLAUDE_PLUGIN_ROOT}/bin/egon validate .claude/egon.md` and, for a
     moved FR, `${CLAUDE_PLUGIN_ROOT}/bin/egon validate <its path>`.
   - **FR folders,** when doctor reports `fr folders`: git keeps no empty folder, so `ready/`
     would vanish from every checkout once egon moved its last FR, and nobody could put an FR
     into it. After a yes, create the empty `.gitkeep` files doctor names (`draft/` and
     `ready/`, and their area folders) in the working tree, for the same pull request as the
     profile or one of their own. A new area gets its two as well. Likewise when doctor reports
     `specs` with a missing `.gitkeep`: the folder of the specs (`paths.specs`) and, with
     `areas`, each area's folder in it, so the specs have their place before the first FR.
   - **CODEOWNERS:** when doctor reports `codeowners`, propose the lines for the agent
     configuration in `.github/CODEOWNERS` of the working tree, with the owner the person
     names, for the same pull request as the profile:
     ```
     .claude/ @owner
     CLAUDE.md @owner
     AGENTS.md @owner
     .mcp.json @owner
     ```
   - **Rules for the base,** when the profile says `merge: auto`, `auto-unprotected` or
     `auto-unprotected-codeowners` and doctor reports `base protection`, and the base can be
     protected: never change them yourself. Show the commands the person runs in their
     own terminal, with owner, repository and the name of the required check filled in: a
     ruleset on the default branch (pull request, 0 approvals, code owner review, approvals
     dismissed by a new push, the check, strict, squash only), a bypass for the repository's
     admins in the mode "pull requests only", none for the app (ADR-006 2.2). Without the
     dismissal, egon's own pushes (a conflict resolution) would slip changes past an approval,
     and doctor reports an error. Tell the person what it costs: every move of the base after
     an approval dismisses it (egon merges the base in), so a code owner approves again; egon
     asks them and says so:
     ```
     gh api -X PATCH repos/<owner>/<repo> -F allow_merge_commit=false -F allow_rebase_merge=false -F allow_squash_merge=true
     gh api -X POST repos/<owner>/<repo>/rulesets --input - <<'JSON'
     {"name":"egon","target":"branch","enforcement":"active","conditions":{"ref_name":{"include":["~DEFAULT_BRANCH"],"exclude":[]}},"bypass_actors":[{"actor_id":5,"actor_type":"RepositoryRole","bypass_mode":"pull_request"}],"rules":[{"type":"deletion"},{"type":"non_fast_forward"},{"type":"pull_request","parameters":{"required_approving_review_count":0,"dismiss_stale_reviews_on_push":true,"require_code_owner_review":true,"require_last_push_approval":false,"required_review_thread_resolution":false,"allowed_merge_methods":["squash"]}},{"type":"required_status_checks","parameters":{"strict_required_status_checks_policy":true,"required_status_checks":[{"context":"<check>"}]}}]}
     JSON
     ```
     With code owner review on, a pull request that changes the agent configuration needs a
     code owner's approval; the owner's own changes go in through the bypass.
   - **GitHub App,** when the profile says `identity: app` (ADR-006 2.4): one app per account
     or organization, one private key per machine; `identity: user` needs no app. Ask first
     whether the person has an app that belongs to the account or organization that owns this
     repository, from another repository or another Mac. An app of another account does not
     count, not even the person's own: GitHub installs a private app only on the account that
     owns it, and egon registers its apps private (an enterprise's app may be installed on its
     organizations). When the app the person names (or the one doctor reports) belongs to
     another account, say so and take "No app yet"; never advise to make an app public for
     this, since anyone could then install it and its key would reach their repositories:
     - **No app yet:** the form URL from doctor's `fix` for `github app` is filled in (name,
       private, no webhook, the permissions) and lies under the organization when an
       organization owns the repository (so the app belongs to the organization, not to a
       person), else under the person's account. Open it with `open` after a yes. Then a block
       "Your turn" in your browser, four steps: create the app with "Create GitHub App" at the
       bottom of the form, and note the App ID the app's page shows; give it egon's logo on that
       page under "Display information": "Upload a logo...", the file
       `${CLAUDE_PLUGIN_ROOT}/assets/app-icon.png` (write out the full path; after a yes,
       `open -R` on it shows it in Finder, to drag it onto the page), "Set new avatar", then
       `#0c0816` under "Badge background color" (the field shows only after the upload and saves
       itself); make this Mac's key under
       "Credentials", then "Key pairs", "New key" (a `.pem` file downloads); install the app on
       this repository only: "Install App", "Install" next to the account, "Only select
       repositories", this repository under "Select repositories", "Install".
     - **An app already:** a block "Your turn" in your browser, two steps: make this Mac's key
       under Settings, "Developer settings", "GitHub Apps", "Edit" next to the app (for an
       organization's app, the organization's settings), then "Credentials", "Key pairs", "New
       key" (a `.pem` file downloads), and note the App ID the app's page shows; install it here
       too, if it is not: Settings, "Applications", "Installed GitHub Apps", "Configure" next
       to the app (for an organization's app, the organization's settings, "GitHub Apps"); under
       "Repository access", "Only select repositories", add this repository under "Select
       repositories", "Save". If doctor then says the app "belongs to" another account, it was
       the wrong app: take "No app yet" with the form doctor names.

     Then write `app_id: "<App ID>"` and `app_key: keychain` into `.claude/egon.local.md` (after
     a yes), and give a block "Your turn" in their own terminal with
     `egon app-key import <path of the .pem>` (usually in `~/Downloads`). It stores the key in
     the Keychain, proves it against GitHub, names the app and asks whether to delete the file.
     Never open, read or copy the key file yourself. Afterwards doctor shows the key's
     fingerprint (`SHA256:…`); the person compares it on the app's page under "Credentials",
     "Key pairs", and deletes keys no machine uses.
   - **Telegram,** when the person wants questions and notices on the phone (ADR-008), and
     always for the autonomous way: one bot per repository and machine, because Telegram lets
     only one process poll a bot. An autonomous project takes the bot of this checkout; while
     its daemon runs, nobody runs `egon run` in this checkout (doctor warns). What the bot sends
     leaves the machine: notices name the FR, the PR and the Mac, a start also the FR's title;
     questions carry their text, options and context.

     **First ask who answers** (`AskUserQuestion`), before the bot is made: only the person, in
     a private chat with the bot, or several people, in a private group of theirs (ADR-008
     §2.2). In a group everyone in it reads the questions; several people may answer, by
     button, and talk a question over first, and exactly one answer counts.

     **The bot,** either way. A block "Your turn" in Telegram: make the bot with @BotFather,
     `/newbot`, a name and a username ending in `bot` (no name of a confidential project: bot
     names are public); BotFather answers with the token. The bot's real guard is the Telegram
     accounts of those who may answer: their user IDs are what counts, so two-step verification
     there is worth it. Then the person stores the token in their own terminal with
     `egon secret telegram-token` (step 3): it checks the token with Telegram, names the bot and
     ends with its own block, which names both ways.

     **Alone.** The person sends the bot `/start` (`https://t.me/<the bot's username>`). Then
     run `${CLAUDE_PLUGIN_ROOT}/bin/egon telegram link`: it names the bot and who sent
     `/start`, with name and user ID. Show both and ask the person to confirm that the name
     is theirs; only then write, after a yes, into `.claude/egon.local.md`:
     ```
     channels:
       telegram:
         user_id: "<the confirmed ID>"
         bot: <the bot's username>
     ```
     Answers count only from this user in a private chat.

     **Several people.** A block "Your turn" in Telegram:
     - Make a private group (never a public one: everyone in it reads the questions).
     - If the bot is kept out of groups (`egon secret` and `egon telegram link` say so):
       `/setjoingroups`, the bot, "Enable". Telegram cannot add it otherwise, and says nothing
       about it (live, 2026-12-09).
     - Add the bot to it as a member, never as an administrator, and leave its privacy mode on.
     - Each person who may answer sends `/start@<the bot's username>` there once.

     `egon telegram link` then names the group with its chat ID, and each person with name and
     user ID. Ask the person to confirm who may answer, and the short name for each, which goes
     into the PR. Then write, after a yes (without `user_id`, which is not allowed next to
     `chat_id`):
     ```
     channels:
       telegram:
         chat_id: "<the group's chat ID>"
         people:
           <name>: "<the confirmed ID>"
         bot: <the bot's username>
     ```
     In the group, an answer is a button: an option, or "Own answer…" for one in a person's own
     words. Exactly one counts. People can talk a question over there, and the bot does not read
     along. `/open` shows the open question again. doctor checks that the bot reads no talk,
     that the group is not public, and how many members read against how many may answer.

     **Last, either way,** once the settings are written: keep the bot out of other groups,
     which egon takes nothing from, with `/setjoingroups`, the bot, "Disable" (doctor names it).
     Only now: a bot kept out of groups cannot be added to one, and a bot in a group stays
     there (live, 2026-12-09).

     **From the private chat to a group** later, only when the person asks: follow "Several
     people" with the same bot, and replace `user_id` by `chat_id` and `people`.
3. These steps are the person's own, in their own terminal, because they need a login or a
   hidden prompt (in Claude Code, `!` is not interactive, and a hidden prompt there stores an
   empty value). Give each as a block "Your turn" in their own terminal, in this checkout,
   as shown above, and wait until the person says they are done:
   - `gh auth login`, when doctor says gh is not logged in: it asks a few questions; GitHub.com,
     HTTPS, and the browser for the login are the usual answers.
   - The Claude token: `claude setup-token`, then `egon secret claude-token`. The second asks
     once and hidden for the token, checks its form, stores it, and notes
     `claude_token: keychain` and `claude_token_created` in `.claude/egon.local.md` itself;
     nothing for you to write. Only where it cannot change the file safely does it end with the
     two lines in a block; then write them after a yes.
   - With Telegram, the bot token from @BotFather: `egon secret telegram-token`. It stores the
     token for this repository and checks it with Telegram.
4. **The project's goal,** once per repository: read the project's `CLAUDE.md` for the document
   it names for the goal (mission, vision), else look for `docs/mission-vision.md`. `/egon:new`
   and the build sessions read it, so that an FR fits where the project is going and not only
   itself. When there is none, offer to write it with the person (`AskUserQuestion`; a no is
   fine, and then it is only named among what is left, not asked again): a few questions, one at a time, each with your proposal from the README and the code:
   what the project is for and for whom, what it gives them, where it should stand in a year,
   what it is not. After a yes, write `docs/mission-vision.md` in the working tree, for a pull
   request of the person's. `CLAUDE.md` is theirs to change: when it does not name the
   document, give the line to add in a block "Your turn" in their editor, for example
   `Where this project is going: docs/mission-vision.md. Read it before planning a change.`,
   and, when the project keeps its architecture decisions elsewhere than `docs/architecture/`,
   a line that names their folder.
5. **The specs,** once per repository, with `paths.specs` on: when the project has code and no
   specs yet, or specs that are not complete (doctor's line `specs` counts them), offer
   `/egon:specs` (`AskUserQuestion`; a no is fine, and then it is only named among what is left,
   not asked again). It writes the specs of what the system does today with the person, one
   capability or area at a time, each a pull request a person merges (ADR-011 §2.6); recommend
   it most where the project has requirements written before egon. On a yes, say to start it in
   a fresh conversation with the strongest model, since it runs long; do not start it here.
   Likewise **the design system,** with `paths.design` on and no `<paths.design>/system/` yet:
   offer `/egon:design` (ADR-007 §2.2), which makes it with the person, in a fresh conversation.
6. Run doctor again until it reports no error. Then offer
   `${CLAUDE_PLUGIN_ROOT}/bin/egon notify-test` (with Telegram it sends a real message), and, at a cost of a few tokens,
   `${CLAUDE_PLUGIN_ROOT}/bin/egon doctor --live`. For the autonomous way, continue below.
7. End by naming what is left (warnings the person chose to keep) and how to start:
   `/egon:run` shows it.

## The autonomous way

Everything here that needs root is the person's, in their own terminal: you never run `sudo`
and no `egon host` command but `egon host list` (ADR-010 §2.2). The shortcut `egon` runs
`egon host install`, `absent`, `stop`, `start`, `do` and `secret` through sudo by itself, with Homebrew's `node`
first; sudo asks for the person's password. It needs the current shortcut: where doctor names an
older copy, `egon update` renews it, or you copy it after a yes (step 1 above). `install` ends
with its block "Your turn": give its steps to the person as they are, in your block, which names
this checkout as the folder.

1. Go through the findings of area `autonomous` of `egon doctor --autonomous --json` with the
   others, one by one:
   - **Errors** are what `install` refuses without. Another person's home that others can read
     or enter is theirs: the person asks them and runs `sudo chmod o-rx <home>` in their own
     terminal. Without Homebrew, the person installs it from https://brew.sh.
   - **Warnings that `install --yes` sees to itself:** the person's own open home, which it
     closes (other users of this Mac, and services that serve from it such as `~/Sites`, no
     longer read it), and `node` or `claude` missing from Homebrew, which it gets as Homebrew's
     owner. The daemon and both users take them from Homebrew, never from a person's home; the
     person's own `node` and `claude` stay as their PATH and version manager set them. Say so
     and leave them to `install`; run the `fix` yourself only when the person wants it now,
     after a yes.
   - The app, Telegram, the Claude token and the pin: as in the steps above.
2. When no error is left in `autonomous` and the repository is no autonomous project yet, give
   the person these steps for their own terminal, one at a time, and wait after each.
   When doctor says the project is set up but its daemon is not loaded, start at the second.
   1. `egon host install`: it lists what it would make (two hidden users,
      `/var/egon/<project>/`, a sudo rule, a LaunchDaemon, and what it sees to itself) and changes
      nothing. Go through the list with the person; a refusal there names its fix. A refused
      project name (more than 20 characters, or taken by an account egon did not make) is fixed
      with `--name <project>` on this and the following `install` commands: lower case letters,
      digits and `-`.
   2. `egon host install --yes`: it makes all of it and ends with its block "Your turn": one
      command per secret that pipes it from the Keychain into `egon host secret <name>`, and
      `install --yes` again. The person runs the three secret commands; the values go from the Keychain through
      stdin into files only the project's core user reads, and never show.
   3. `egon host install --yes` again: it runs `egon doctor` as the core user and loads the daemon
      only when that passes. When it lists errors instead, go through them with the person.
3. Check with `${CLAUDE_PLUGIN_ROOT}/bin/egon host list` and
   `${CLAUDE_PLUGIN_ROOT}/bin/egon doctor --autonomous --json`: the project runs, its daemon
   is loaded. The core's doctor, which `install` ran before loading it, has checked the bot with
   the core's token.
4. End by saying how it continues: FRs written in this checkout reach the daemon through GitHub,
   once they are on the base in `ready/`; the questions and notices come over Telegram; nobody
   runs `egon run` in this checkout while the daemon runs. In their own terminal,
   `egon host do status` shows the run, `egon host do watch` follows its sessions (Ctrl-C ends
   it), `egon host do resume` lifts a halt, the daemon installs a raised pin itself once the
   pin PR is merged (`egon host do update` does it by hand), a job every night keeps Claude
   Code, `git` and `node` current as the owner of Homebrew and reports over Telegram, while a new
   major of `node` waits for them and `egon host list` shows the last night,
   `egon host stop` stops it (it stays stopped after a restart too) and `egon host start` starts
   it again, and `egon host absent` takes the project away again. Each acts on this project
   alone; the other projects of the Mac run on.

## Never

- Type, read back or show a token, a password or a private key; never put one into a command
  line, and never open a key file.
- Log in for the person, approve or merge anything, push, create GitHub repositories, apps or
  secrets, or change branch protection.
- Run `sudo`, or any `egon host` command but `egon host list`; change another person's home.
- Change `.claude/settings.json`, `.claude/settings.local.json`, `CLAUDE.md`, `AGENTS.md` or
  `.mcp.json`, or enable a plugin in the user scope (it would override every pin).
- Run `egon run` yourself.

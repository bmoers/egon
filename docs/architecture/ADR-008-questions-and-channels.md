# ADR-008: Questions and channels

**Status:** Accepted; changed on 2026-12-09 (Boris): `telegram` in a group of several people
(§2.2); on 2026-12-14 (Boris): the core asks about red CI it cannot explain or fix (§2.1); on
2026-12-15 (Boris): a notice of a red base names the base branch, and a run that only waits
says what it waits for (§2.2); on 2026-12-16 (Boris): the event `waiting` (§2.3); on 2026-12-24:
a question ends when a person merges or closes the FR's pull request (§2.1; FR 0049), and the
core asks about a red `uat` on the test system with the fix rounds used up (§2.1; FR 0038); on
2026-12-25: the core asks about findings of the review with the fix rounds used up (§2.1; FR 0046)\
**Date:** 2026-12-01\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon\
**Origin:** decisions by Boris of 2026-11-30 and 2026-12-01; `notify_command` from
`claude-fr-workflow` 0.7

## 1. Context

- Under ADR-002, sessions run headless as `claude -p` child processes of the core. A session
  can no longer ask the human directly.
- Boris (2026-11-30): A session with a question must reach him and get his answer, over a
  messenger; not just put the FR into `blocked/`.
- Boris (2026-12-01): As an alternative to messengers, a small local dashboard with
  desktop notifications. The messaging component must be replaceable.
- Claude Code comes with "Channels" (docs, 2026-11-30): only Telegram, Discord and iMessage,
  as a research preview, messages only while the session is open; whether a session can ask
  freely there is not documented.
- Documented: `claude -p --output-format json` returns a `session_id`;
  `claude -p --resume <id> "<text>"` continues the session with full context; plugins,
  settings and permissions must be passed again on every call. `--json-schema`
  returns a validated result in `structured_output`.
- The predecessor learned: a stop nobody sees stalls the factory.

## 2. Decision

### 2.1 The core is the mail carrier

Sessions never talk to a messenger themselves. Every session ends with a status per
`--json-schema`:

| Status     | Content                                             | The core …                   |
| ---------- | --------------------------------------------------- | ---------------------------- |
| `done`     | result (for `review`: result file, title, evidence) | goes on                      |
| `question` | question, context, optional answer options          | asks over the channels (2.2) |
| `stop`     | number of the stop condition (ADR-005), evidence    | carries out the stop         |

If `structured_output` is missing, that is `Failed`.

**Flow of a question:**

1. The core sends the question with FR, stage and options to all channels (`ask`). Status
   Waiting for Input; the queue halts (ADR-002).
2. The first valid answer counts. An answer is valid only from a registered sender ID of the
   channel; the other channels show "already answered".
3. The core continues **the same session**: `claude -p --resume <id>` with the answer as a
   marked quote, with all flags passed again (ADR-002).
4. Question and answer go into the PR description and into `## Implementation notes`.
5. If the question stays unanswered until `limits.answer_hours` (default 24): stop condition 11,
   the FR goes to `blocked/` with the open question.
6. If the FR has an open pull request and a person merges or closes it while the question is
   open, the question ends without an answer, whoever asked it, and the deadline no longer
   counts (FR 0049). While it waits, the core looks at the pull request each time the channels
   gave no answer; a look GitHub does not answer changes nothing, and the deadline ends the wait
   only after a look that found the pull request open. Every channel is told that the question is
   closed, as it is told of an answer another channel took: by GitHub, and whether
   the pull request was merged or closed. The run state keeps when and why it ended. No session is
   resumed, and nothing is granted or blocked: the run goes on as after every merged pull request
   (the check after the merge, `finish`) or closed one (the notice with the person's two ways,
   ADR-005 §2.2). A run that starts later sees it before it waits and ends the question the same
   way.

`run` waits in the process for the answer and then goes on working. The open question is in
the run state with its time: a new `run` keeps waiting instead of asking again, and the deadline
counts from the first question (Boris, 2026-12-01).

**An answer clarifies; it does not change a requirement.** If a changed test or acceptance
requirement were needed, the session reports stop condition 2; the human changes the FR.

Waiting costs no quota: the session has ended, only the core waits.

**The core asks too, about red CI** (Boris, 2026-12-14). When a check is red and egon can
neither explain nor fix it (ADR-004 §2.7), the core puts it to a person instead of deciding
alone: a question with the checks, the commit, the run's link and fixed options (re-run, one
more fix round, block). It goes the same way as a session's, with the same deadline and stop 11.
The answer resumes no session: the core does what it says, a reply in words being a hint for
one more fix round. The log's lines go into a comment on the PR, not into the question (2.2).

It asks the same way about a red `uat` on the test system when the fix rounds are used up
(ADR-004 §2.7; FR 0038): with the URL, the commit, the number of rounds and the PR, and the
options run `uat` again, one more fix round, block. The output's lines are in the comment with
the result.

And it asks about findings of the review when the fix rounds are used up (ADR-004 §2.7; FR 0046):
with how many there are, the number of rounds, the commit and the PR, and the options one more fix
round, block. The core opens the PR for it, or brings it up to date, before it asks: the findings
are in the review's comment there, and nothing of them goes over a channel (2.2). No answer
accepts them; a person who does merges the PR.

The PR is always open while the core asks, so a person may also settle it there: merging or
closing the PR ends the question (step 6), and what follows is what follows a merged or a closed
PR.

### 2.2 Channels: one interface, replaceable adapters

The core knows two tasks:

| Task     | The core passes                                | Back                         |
| -------- | ---------------------------------------------- | ---------------------------- |
| `notify` | an event (2.3)                                 | nothing                      |
| `ask`    | a question with FR, context, options, deadline | an answer with its sender ID |

A channel is an adapter that fulfills both. Which ones run is set in
`.claude/egon.local.md` under `channels`; there may be several. A notice goes to
all, and so does a question; the first valid answer counts.

| Adapter    | What                                                                                                                                                                                                                                                                                                     | Sender                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `local`    | small page on `127.0.0.1`, served by the core: queue, stage and status per FR, the FR's file on GitHub, fix rounds, PR, metrics, the session that runs now (model, effort, last action), whether the run watches, open questions with an answer field; desktop notifications through macOS (`osascript`) | the local macOS user                                                       |
| `telegram` | bot with a token; question as a message, answer by long polling, without a public URL                                                                                                                                                                                                                    | registered Telegram user ID                                                |
| `command`  | own script: event or question as JSON on stdin; for `ask`, the answer as JSON on stdout; exit code 0 answer, 2 deadline passed, otherwise error                                                                                                                                                          | what the script reports as sender, checked against the list in the profile |

`command` is not built: the local settings accept the key, egon sends nothing over it, and
`egon doctor` counts it as no channel and warns wherever it is set.

Slack, Google Chat, Signal or others come in as a `command` adapter, without touching the
core.

**Trust depends on the channel.** Telegram brings an identity that a session cannot
forge. With the channel `local`, a session runs under the same macOS user and could
call the page itself; a session talked into it could thus answer its own question. That is the
same residual gap (H1) as in ADR-002 2.5. Hence:

| Operation mode | Fitting channel | Why                                                             |
| -------------- | --------------- | --------------------------------------------------------------- |
| attended       | `local`         | the human sits at the computer; no setup; residual gap accepted |
| autonomous     | `telegram`      | the human is not at the Mac mini; the sender cannot be forged   |

The `local` page binds only to `127.0.0.1`, checks the Host header and requires a
random token per run in the URL. It cannot be reached from elsewhere; that is what
Telegram is for.

Implementation (Boris, 2026-12-01):

- **Port:** free per run (port 0); fixed only with `channels.local.port` in
  `egon.local.md`. So two repositories never collide.
- **Key:** a random token per run, only in a URL that `run` shows in the terminal
  (at the start and again with every question) and opens once in the browser through
  `osascript` on **stdin** (`open location`). The page exchanges it for a cookie (`HttpOnly`,
  `SameSite=Strict`, a name with the port, because cookies are not separated by port, `Max-Age`
  instead of the browser session's lifetime, valid only against the secret in the memory of
  the running `run`) and redirects to `/`. After that, GET and POST require the cookie, POST
  also `Origin`: the page itself or `null`, because under `no-referrer` browsers send
  `Origin: null` with a form (found in the first live run). Because `SameSite` treats all
  ports of `127.0.0.1` as one site, every answer also requires a random form key per run from
  the page itself; another local page has the cookie and `Origin: null`, but not this key
  (security review). Without the cookie, `/` answers 403 with the hint
  to open the link from the terminal. The token is never in the run state, in a log or event,
  in a notification or in process arguments (`ps` shows them).
- **Notification:** `channels.local.notify: auto | terminal-notifier | terminal |
  osascript | off`, default `auto`; with `auto`, first `terminal-notifier` if installed
  (absolute path, resolved at the start), then OSC 9 if `TERM_PROGRAM` is `ghostty`,
  `iTerm.app` or `WezTerm`, otherwise `osascript`. BEL always. `terminal-notifier` gets
  fixed arguments without a shell: `-title`, `-message` (text from the core's catalog and an
  FR ID, never text from a session), `-group egon-<repo>` (the new notice replaces the
  old one), `-open http://127.0.0.1:<port>/` without the token. `egon notify-test` tries the
  path out; `doctor` shows which one is active.
- **Language:** the page and the terminal in English, with the notices' lines and next steps
  they show; desktop notifications and Telegram (notices and questions) in the person's language
  (`language` in `egon.local.md`, otherwise the profile's), from an `en`/`de` catalog (Boris,
  2026-12-03, built by FR 0005): they reach the person away from the terminal and must be
  understood at once, while on the page and in the terminal a German frame around English
  details read badly. Technical details and texts from sessions stay as they are.
- **Headers:** `Content-Security-Policy: default-src 'self'` (plus `form-action 'self'`,
  `frame-ancestors 'none'`), `Referrer-Policy: no-referrer`, `Cache-Control: no-store`; no
  external resources, no inline code; the page's small script (tab title with the number
  of open questions) is in a file of its own. Everything from sessions and FRs is escaped.
- **Answer:** counts only for an open question and only once; the sender is the local
  macOS user.
- The page lives only while `run` runs; with watching (ADR-002 §2.3) that is as long as the run
  waits for the next thing to do. It reloads when the run state changes (2026-12-02).

Implementation of `telegram` (Boris, 2026-12-01):

- **One bot per repository and machine.** `getUpdates` allows only one poller per token; two
  runs from two repositories with the same bot knock each other off (409). A 409 becomes a
  clear notice; the run goes on. No webhook: `doctor` checks `getMe` (does the token
  belong to the bot in `bot`?) and that `getWebhookInfo` has no URL.
- **Token** in the Keychain (service `egon-telegram-token`, account `<owner>/<repo>`), stored
  there by the person themselves with `egon secret telegram-token`, which checks it with
  `getMe` first. It is in every API URL (`/bot<token>/…`): never in arguments,
  logs, run state or error texts; the HTTP wrapper blacks it out of every text before passing
  it on, and the adapter does so once more.
- **Sender:** only `from.id` equal to `user_id` in the private chat counts, also for
  button clicks (`callback_query`). Everything else is discarded without a reply.
- **Mapping:** an answer counts for exactly one question: a button with the question ID
  (`q:<8 Hex>:<Index>`, from FR, session and time, the same in every run) or a reply to
  the question's message. Its `message_id` is in the question in the run state, so that a
  new run can map it; if it is missing because sending failed, the core asks again. A
  loose message gets a hint back and is not mapped; `/start` gets nothing.
- **Offset:** a single counter; whoever confirms update n confirms all before it. It moves
  at most to just before the first answer the core has not yet taken over (`accepted`,
  after the entry in the run state). Until then, `getUpdates` delivers seen updates again;
  the channel skips them by their `update_id`. If a run breaks off in between, the
  next run gets the answer again (Telegram keeps unconfirmed updates for 24 hours).
- **An answer taken is said back** (2026-12-04): a button's own confirmation
  (`answerCallbackQuery`) shows only for a moment, and the buttons stayed, so an answer looked
  lost. Once the core has the answer in the run state, the bot replies to the question with what
  it took and that the FR goes on, and takes the buttons off; a reply by text gets no other
  message before. The terminal, and with it an autonomous project's `run.log`, prints
  `[answered] FR <id>: <answer> (<channel>)`.
- **What goes out leaves the machine:** notices only from the catalog, with FR ID and
  PR link, and the Mac's name; for `started` also the FR's title (one line, no control
  characters, at most 120 characters) and its file on GitHub (2.3); for a reservation of
  another instance that looks left behind (ADR-013 §2.7) also that instance's name, a short name
  by a fixed pattern and mostly a GitHub login, and the time it was reserved (Boris, 2026-12-19,
  FR 0029): without the name the message does not say whom to ask. Only a name in the form of a
  GitHub login goes out: an instance's name may have dots, and Telegram makes a link of a name
  that reads as a domain, with a preview, also in plain text; such a name is left out (security
  review of FR 0029). At most ten reservations per message. Error and stop details stay
  local (`egon status`). Questions with text, options and context, shortened. Never a diff, logs
  or command output. No `parse_mode`: plain text.
- **A red base names its branch** (Boris, 2026-12-15). When `verify` is red on the base
  (ADR-004 §2.4 no. 1), the notice says so with the base branch's name from the profile
  (letters, digits and `._/-` only, as the profile checks it), and that no FR starts until
  `verify` passes there: first that egon runs it again by itself, and once every try is used
  (ADR-004 §2.4 no. 1, 2026-12-16), how many there were and that only a new commit runs it
  again. The commit and how `verify` ended stay local. Before, the
  notice was the one of a failed run: live in a client project, "Der Lauf ist Failed" reached
  the person while the run was watching, after a test had timed out on a Mac under load and CI
  was green for the same commit.
- **A run that only waits says what it waits for** (Boris, 2026-12-15). Five more notices went
  out as the one of a failed run while the run took no FR and looked again by itself, or ended
  without a failure. Each has a sentence of its own, with what is the case, until when no FR
  starts, and where the details lie:
  - the base pins another release than the one that runs: the base branch and both release
    tags;
  - the daemon could not install the pinned release itself: both release tags, never the
    error;
  - a local env file is missing, cannot be read or has a name the profile does not allow:
    never the file's name;
  - a local env file is not in `.gitignore`: never the file's name;
  - FRs are Failed and wait for `egon resume`: their IDs, never the reason.

  With the red base, these are an event of their own, `waiting` (§2.3; Boris, 2026-12-16): the
  local page and the desktop notification call them "Waiting", not "Failed".
- **Long polling** through `core/wrap/http.ts`, only `api.telegram.org`, 25 seconds per request.
  Network errors with a pause of 5 seconds, doubled up to 5 minutes, without ending the run.
  If a channel has long polling, the core polls all channels at once, without a pause of its
  own: with a pause of `pollSeconds`, a button press reached the core up to 30 seconds late,
  and `answerCallbackQuery` failed with "query is too old" (run with the target models,
  2026-12-01). If the confirmation fails anyway, the channel sends "Antwort erhalten" as a
  normal message.
- **Setup:** `/egon:setup` guides through it. The person creates the bot with BotFather,
  stores the token in the Keychain and sends the bot `/start`; `egon telegram link` shows
  name and ID for confirmation, without confirming updates. `egon notify-test` sends
  a real message.

**`telegram` in a group** (Boris, 2026-12-09): several people answer, and they can talk a
question over in the same chat before one of them answers.

- **Settings:** `channels.telegram.chat_id` names the group, and `people` names who may answer,
  each by a name of the person's choice and their user ID. Without `chat_id`, the channel stays
  the private chat with `user_id`, as above.

  ```yaml
  channels:
    telegram:
      bot: example_egon_bot
      chat_id: "-1001234567890"
      people:
        boris: "123456789"
        anna: "987654321"
  ```

- **Everything goes to the group only:** questions, notices, and what was taken. Nothing goes
  to a private chat as well.
- **The bot does not read along.** The bot keeps Telegram's privacy mode and is never an
  administrator of the group. In a group, Telegram then delivers only commands addressed to the
  bot, replies to its own messages, and button presses (Bot API FAQ, "What messages will my bot
  get?"). The people's talk stays theirs; egon never reads it, and it never reaches a session.
  `doctor` checks this with `getMe` (`can_read_all_group_messages` false) and
  `getChatMember` (the bot is no administrator).
- **An answer is a button, never a reply.** In a group, people reply to the question while
  they talk it over, so a reply no longer counts as an answer.
  - The question has one button per option, plus a button for an answer in their own words.
  - That button sends a prompt to the person who pressed it: it names them, and Telegram opens
    a reply to the prompt for them alone (`force_reply` with `selective`). Their reply to that
    prompt is the answer. A reply to it from anyone else counts for nothing.
- **Exactly one answer counts,** the first valid one, as everywhere (§2.1). It comes from one of
  `people`, in this group, by a button of the open question or a reply to its prompt.
  - After it, the bot says in the group what it took and from whom, by the name in `people`,
    and takes the buttons off every copy of the question.
  - A later press or reply gets "already answered by <name>". The PR description and
    `## Implementation notes` name who answered.
- **Whoever is not in `people`:** a button press gets a short message only that person sees
  (`answerCallbackQuery`): "Only registered people can answer." A reply to a prompt counts for
  nothing. A message on behalf of the group (an anonymous administrator, `sender_chat` set)
  never counts.
- **`/open`** shows each open question again at the end of the chat, with its buttons; after a
  long talk, the question has scrolled away. Anyone in the group may ask, since everyone there
  sees the questions anyway. The bot registers the command for the group (`setMyCommands`), so
  Telegram offers it as `/open@<bot>`. The core reads the chat while it waits for an answer, so
  `/open` gets its answer then; an older `/open` is skipped, and with nothing open there is
  nothing to show.
- **Who sees what:** every member of the group sees questions and notices: the FR's text,
  options and context, shortened, and PR links (as above, never a diff, a log or command
  output). Who may answer and who may read are two circles. The group is the person's to keep
  small.
  - `doctor` refuses a public group (`getChat` with a `username`).
  - It names how many members the group has against how many may answer
    (`getChatMemberCount`).
- **Setup:** add the bot to the group and send `/start@<bot>` there, each person who may answer
  once. `egon telegram link` then shows the group with its chat ID, and each person with their
  name and user ID, for the settings. Afterwards, `/setjoingroups` in BotFather keeps others
  from adding the bot to their groups; doctor's warning about `can_join_groups` then applies
  only without `chat_id`.
- **A group that becomes a supergroup gets a new chat ID.** Telegram then refuses messages to
  the old one, with `migrate_to_chat_id`. The core changes no settings: the run and `doctor`
  name the new ID and the line to change.
- **Checked live on 2026-12-09** (sandbox, one person): a button press reaches a bot in
  privacy mode, and `/setjoingroups` leaves the bot in a group it is in already. A bot kept out
  of groups cannot be added to one: the setup allows it first. **Not checked live yet:**
  `force_reply` with `selective` with a second person in the group.

### 2.3 Events and notices

| Event              | When                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `question`         | a session asks, or the core about red CI, a red remote `uat` or findings (through `ask`, not `notify`)                       |
| `started`          | the run reserved an FR and begins on it, once per FR; with its title and its file on GitHub                                  |
| `stopped`          | stop condition carried out                                                                                                   |
| `waiting_approval` | a PR waits for a person: for an approval (a code owner's review) or for the merge (below); with `## Owner checklist`, if any |
| `waiting`          | the run takes no FR and waits: a red base, a pin, a local env file, FRs on `Failed` (§2.2); never a failure                  |
| `failed`           | `Failed` per ADR-005 2.3                                                                                                     |
| `merged`           | an FR is merged; with what `## Owner checklist` names for after the merge, if anything                                       |
| `halted`           | halt of the queue after stop condition 9; after red checks, with the commands that re-run them                               |
| `report`           | output of the project's `report`                                                                                             |

Every notice carries FR, event, repository, one line on how to go on (answer in the channel,
link to the PR, `egon resume`), and the path to the report or the blocking reason.

**An approval or a merge** (FR 0053): a notice `waiting_approval` names, as data and in its words,
what the pull request needs from the person. The kind stays one; the terminal prints a wait for a
merge as `[waiting_merge]`.

- **`approval`:** a pending review is all that keeps egon from merging. After the approval egon
  merges by itself.
- **`merge`:** egon would not merge even with the approval (ADR-006 §2.1): `merge: manual`, an
  owner checklist, a base without the protection `merge` asks for or one that keeps approvals
  after a push, agent configuration or a code owner's path on a base without protection. With a
  review pending too, the next step says to approve and then merge.
- A blocking PR follows the same rule; one the gate refuses, or that is behind the base, needs
  the merge. While its gate only waits for checks or for GitHub, it needs nobody: the run looks
  again, at most `limits.ci_minutes` long, then sends `failed`.
- The run state keeps what is needed while the PR waits; a wait recorded without it is shown as
  one for an approval. An FR blocked while it waits drops what its own PR needed; its blocking PR
  gets its own once a run has looked at it.

**What is said again** (FR 0034): every `notify_repeat` minutes, while the state lasts, the core
repeats three things: the reminder of an open question, `waiting_approval` and `halted`.

- **Only a run that lives on can say something again.** For an approval or a merge that is a
  watching run, attended or autonomous; for a halt an autonomous one, since a halt ends an
  attended run. A run that ended (`--once`, `watch: false`, a halt) repeats nothing; the next
  `egon run` says the state once.
- **A repeat of `waiting_approval` or `halted` names since when:** the time this run first said
  it, in its line and as data (`since`), also in the run's events. It goes to every channel; the
  local page shows it in the place of the notice it repeats. Another reason to wait is a new
  notice, and the minutes count from it.
- **A stop is said once.** While its blocking PR waits for a person, that is said again as
  `waiting_approval`; an FR in `blocked/` is not said again.
- **`info` is never repeated**, a reservation left behind among them (ADR-013 §2.7), nor are
  `started`, `merged`, `waiting`, `updated` and `tools`. The daily reminder of an unexpected end
  in an autonomous run (`failed`) has a rule of its own.

**`started` and the Mac's name** (Boris, 2026-12-10): until then, the first sign of an FR was its
pull request, after the build and the review. Now the run says when it has reserved an FR: on
Telegram with the FR's title, the Mac's name and the FR's file on GitHub, on the desktop with the
title, on the page and the terminal with `egon watch <id>`. Once per FR, never repeated, not for
a fix round or a later run that goes on with it. A notice that points to details on the machine
names the Mac (`Details on Mac-mini: egon host do status`): with several Macs, the person knows
where to look. The name is the host name without `.local`.

**In autonomous mode, at least one channel is required:** `egon doctor` fails without one,
`egon run` does not start.

### 2.4 Order

Phase 1: first `local`, then `telegram` (Boris, 2026-12-01). `command` is not built; it comes
with the first project that needs another messenger.

## 3. Alternatives

- **Claude Code's channels:** research preview, only Telegram, Discord and iMessage,
  messages only while the session is open; free questions not documented. Deferred;
  an adapter on top of it is possible once it is stable.
- **The session chats itself:** it could not check the sender reliably, and the
  messenger would become a way in for foreign instructions. Rejected.
- **Only `blocked/` instead of a question:** safe, but every small ambiguity costs a
  detour through the FR. Stays as the fallback after the deadline.
- **Slack first:** Boris's app quota is used up. **Google Chat first:**
  receiving needs a Chat app with Pub/Sub in a GCP project.

## 4. Consequences

- `notify_command` from the predecessor is absorbed into the `command` adapter.
- The channel `local` is also the informative progress display the team asked for
  (ADR-001); it writes nothing back except answers.
- Telegram needs a bot of its own per repository and machine (one poller per token): the
  token in the Keychain, the human's user ID in `.claude/egon.local.md`; `/egon:setup`
  guides through it. In a group, the group's chat ID and the user IDs of everyone who may
  answer; everyone in the group reads the questions.

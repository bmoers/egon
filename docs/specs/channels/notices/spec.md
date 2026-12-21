# Notices to the person

## Purpose

A notice is what a run tells the person who owns the work: an FR was started, stopped, merged,
waits for an approval, is `Failed`, the queue is halted, the run waits for something. Notices
make sure that no stop stays unseen, at the computer and away from it, and that each one says
how to go on.

The run sends every notice to every channel of the checkout: the terminal of `egon run`, the
local page with its desktop notification, and Telegram. Each channel says it in its own way:
the terminal and the page with every detail, in English; the desktop notification and Telegram
in the person's language, and only with what may show outside the terminal or leave the machine.
Questions of a session and their answers go over the same channels, but are not part of this
capability.

## Requirements

### Requirement: A notice has a kind, a line and a next step

Every notice has a kind, one line that says what happened, and one line that says how to go on:
answering in a channel, a command such as `egon resume <id>`, or that nothing is to do. It names
its FR where it is about one. It may carry a path to a report or a reason, more text (an owner
checklist, the end of a command's output), and a link. A notice about an FR that has a pull
request carries the pull request's link, also where the sender gave none; the notice of a start
carries the FR's file on GitHub instead.

| Kind               | When                                                                           |
| ------------------ | ------------------------------------------------------------------------------ |
| `started`          | the run reserved an FR and begins on it, once per FR                           |
| `stopped`          | a stop condition was carried out and the FR is blocked                         |
| `waiting_approval` | an FR waits for a person's approval or merge                                   |
| `waiting`          | the run takes no FR and waits for something it names; nothing failed           |
| `failed`           | an FR is `Failed`, or the run ended in a way nobody expected                   |
| `merged`           | an FR is merged                                                                |
| `halted`           | the queue is halted                                                            |
| `question`         | a question is still open: the reminder, not the question itself                |
| `info`             | how things stand: nothing to take, an FR reserved elsewhere, a lock taken over |
| `updated`          | egon installed the release the base pins and runs it from now on               |
| `tools`            | news of the tools on an autonomous Mac                                         |

#### Scenario: A stop

- **WHEN** a stop condition blocks FR 0004 and its blocking pull request is open
- **THEN** the notice is of the kind `stopped`, names FR 0004, says what happened and what a
  person has to do

#### Scenario: The pull request goes along

- **WHEN** a notice about an FR with a pull request is sent without a link
- **THEN** every channel gets it with the link to that pull request

### Requirement: Every channel gets every notice, and a channel that fails stops nothing

The channels are the terminal, always, the local page where `channels.local` is set, and
Telegram where `channels.telegram` is set. A notice goes to each of them, one after the other.
A channel that fails does not keep the notice from the others and does not end the run: the
failure is recorded in the run's events with the channel's name and its error. A notice a
channel failed to send is not sent to it again.

#### Scenario: Telegram cannot be reached

- **WHEN** a notice goes out and Telegram refuses it
- **THEN** the terminal and the local page have the notice
- **AND** the run's events have an entry `channel-failed` that names `telegram`, and the run
  goes on

### Requirement: Every notice is recorded

Each notice is written to the run's events of the checkout with its time, kind, FR, line, next
step and link, before any channel gets it. This record is what the local page of a later run
shows of earlier runs.

#### Scenario: A merged FR

- **WHEN** the run says that FR 0001 is merged, with a next step and the pull request's link
- **THEN** the newest entry of the run's events is a notice of the kind `merged` for FR 0001
  with that line, next step and link

### Requirement: The terminal prints every notice in full, in English

The terminal of `egon run` prints every notice: `[<kind>] FR <id>: <line>`, below it
`next: <next step>`, then `see: <path>` where the notice has a path, then the notice's further
text where it has some. The labels, the line and the next step are English, whatever `language`
says. The terminal takes no answer.

#### Scenario: A person with German as their language

- **WHEN** the local settings say `language: de` and an FR waits for approval
- **THEN** the terminal prints `[waiting_approval] FR <id>:` with an English line and an English
  `next:` below it

### Requirement: The local page lists every notice, in English

The local page lists every notice of the run with its kind, FR, line, next step, link and time,
in English. How the list is ordered and folded is the local page's own capability.

#### Scenario: A notice on the page

- **WHEN** the run says that FR 0004 needs approval
- **THEN** the page's notices have "Needs approval", FR 0004, the line and the next step

### Requirement: A desktop notification says the kind and the FR, in the person's language

With `channels.local`, the terminal bell rings and a desktop notification shows for a notice of
the kinds `started`, `stopped`, `failed`, `waiting`, `halted`, `waiting_approval` and `merged`,
and when a question is asked. Its text is the kind and the FR's ID, from egon's own texts in the
person's language; for a start also the FR's title. It never holds a notice's line, text of a
session or an error. The other kinds (`info`, `updated`, `tools`, the reminder of a question)
show no desktop notification. The person's language is `language` in the local settings, else
the profile's, else English.

#### Scenario: Merged, for a person with German

- **WHEN** FR 0004 is merged and the person's language is German
- **THEN** the notification says "FR 0004: gemergt"

#### Scenario: A start

- **WHEN** the run begins on FR 0004 "Dark mode"
- **THEN** the notification says "FR 0004 started: Dark mode"

#### Scenario: An info

- **WHEN** the run says that there is nothing to take
- **THEN** no desktop notification shows, and the bell does not ring

### Requirement: The way of a desktop notification is chosen once, and a failing one stops nothing

`channels.local.notify` sets the way: `auto` (the default), `terminal-notifier`, `terminal`,
`osascript` or `off`. With `auto` it is terminal-notifier where it is installed, else the
terminal's own notification in a terminal that shows one, else macOS's notification through
`osascript`. Through terminal-notifier, a new notification of a repository replaces its earlier
one, and a click opens the local page, without the run's key. With `auto`, a terminal-notifier
that fails hands over to `osascript` for the rest of the run. A notification that cannot be
shown does not end the run: the terminal says once that notifications are failing, why, that
the page and the terminal still show everything, and names `egon notify-test`. With `off` only
the bell rings.

#### Scenario: terminal-notifier is refused by macOS

- **WHEN** the way is `auto`, terminal-notifier is installed and macOS refuses it
- **THEN** this notification and the following ones go through `osascript`

#### Scenario: A set way fails

- **WHEN** `channels.local.notify` is `terminal-notifier` and it fails twice
- **THEN** the terminal says once that notifications are failing, and the run goes on

### Requirement: egon notify-test tries the ways out

`egon notify-test` sends one test notification the way a run would and says which way it took;
with `channels.telegram` it also sends one test message to the registered person or group. It
ends with a failure when the notification or the message could not be sent, and says what to
change: another way for the desktop, or, where Telegram refuses the bot, to unblock it or send
it `/start`.

#### Scenario: Everything works

- **WHEN** a person runs `egon notify-test` with both channels set
- **THEN** a notification shows, a message arrives in Telegram, and the output names both ways

#### Scenario: The bot is blocked

- **WHEN** Telegram refuses the test message because the person blocked the bot
- **THEN** the command ends with a failure and says to unblock the bot or send it `/start`

### Requirement: What Telegram sends is egon's own text

A Telegram message for a notice is built from egon's own texts in the person's language and
from fields of the notice that may leave the machine: the FR's ID, the pull request's link, the
Mac's name, and what the requirements below name for single kinds. It never has the notice's
line, its next step, its path or its further text: no error, no stop reason, no file name, no
diff, no log, no output of a command. The link stands on a line of its own. A message that
points to details on the machine names the Mac, by its host name without `.local`, and the
command that shows them: `egon status`, or `egon host do status` where the project runs
autonomously.

#### Scenario: A Failed FR

- **WHEN** FR 0003 is `Failed` with a line that names a path, and it has a pull request
- **THEN** the message says that FR 0003 is Failed and where the details are, with the pull
  request's link below
- **AND** nothing of the line is in it

#### Scenario: Autonomous

- **WHEN** the project runs autonomously
- **THEN** the message names `egon host do status` for the details

### Requirement: Telegram sends a message for the kinds a person acts on or waits for

| Kind               | The message says                                                                       |
| ------------------ | -------------------------------------------------------------------------------------- |
| `started`          | that egon works on the FR, on which Mac, and the FR's title; the FR's file as the link |
| `stopped`          | that the FR stopped, and where the details are                                         |
| `waiting_approval` | that the FR waits for approval                                                         |
| `failed`           | that the FR, or the run, is Failed, and where the details are                          |
| `merged`           | that the FR is merged                                                                  |
| `halted`           | that the queue is halted, and where the details are                                    |
| `question`         | that the question about the FR is still open                                           |
| `waiting`          | what the run waits for, until when no FR starts, and where the details are             |
| `updated`          | that egon follows the pin and which release runs from now on                           |
| `tools`            | which tools were updated, what failed, what waits for a person; nothing without news   |
| `info`             | nothing, but for the two cases below                                                   |

A notice of the kind `info` goes to Telegram in two cases only: a pull request of an FR was
closed without a merge (the pull request's number, the FR, the Mac, and the two commands that
rebuild or block the FR), and reservations left behind. A reminder of a failure that still
lasts adds since when it is unchanged. The title of a started FR is one line of the FR's front
matter.

#### Scenario: Nothing to take

- **WHEN** the run says, as an `info`, that there is nothing to take
- **THEN** Telegram sends nothing

#### Scenario: A start

- **WHEN** the run begins on FR 0004 "Dark mode" on a Mac named `studio`
- **THEN** the message says that egon is working on FR 0004 on `studio`, with the title, and
  the link to the FR's file on GitHub below

#### Scenario: A closed pull request

- **WHEN** pull request #12 of FR 0004 was closed without a merge
- **THEN** the message names #12, FR 0004, the Mac, and `egon resume 0004 --rebuild` and
  `egon resume 0004 --block`

### Requirement: A run that only waits says what it waits for

A notice of the kind `waiting` is not a failure: the local page and the desktop notification
call it "Waiting", and Telegram's message says what is the case and until when no FR starts.
It holds only what may leave the machine.

| The run waits because                                             | Telegram names                                   |
| ----------------------------------------------------------------- | ------------------------------------------------ |
| `verify` is red on the base                                       | the base branch; whether egon tries again itself |
| the base pins another release than the one that runs              | the base branch and both release tags            |
| the pinned release could not be installed                         | both release tags, never the error               |
| a local env file is missing, unreadable or has a name not allowed | that it is so, never the file's name             |
| a local env file is not ignored by git                            | that it is so, never the file's name             |
| the agent's wrapper on the Mac is older than this release needs   | that it is so                                    |
| FRs are `Failed` and wait for `egon resume`                       | their IDs, never the reason                      |

For a red base the message says one of three things: that egon runs `verify` again by itself;
that the next `egon run` tries again; or, once every try is used, how many tries there were and
that only a new commit on the base runs `verify` again. The commit and how `verify` ended stay
on the machine.

#### Scenario: A red base, tries left

- **WHEN** `verify` is red on `main` and the run will try again
- **THEN** the message says that verify is red on `main`, that egon runs it again by itself and
  starts no FR until it passes there
- **AND** it does not say that the run failed

#### Scenario: Failed FRs

- **WHEN** FRs 0003 and 0005 are `Failed` and the run takes nothing
- **THEN** the message names FR 0003 and 0005 and that no FR starts until they are resumed

### Requirement: The notice of a reservation left behind carries the reservations

The notice a run sends about reservations of other instances that look left behind is of the
kind `info` and carries each such reservation as data: the FR's ID, the instance's name and the
reservation's date. The terminal and the local page show its line and next step, with every
name as it is.

#### Scenario: One reservation

- **WHEN** `fr/0015` was reserved by `mona` 30 hours ago, is not merged and has no open pull
  request, and a run looks at the queue
- **THEN** its notice carries FR 0015, `mona` and that date

### Requirement: Telegram names a reservation left behind

For a notice that carries reservations left behind, Telegram sends one message of egon's own
text: each FR with its instance and the date and time of its reservation, that it was reserved
more than 24 hours ago and has no open pull request, the two ways on (on the machine that holds
it, `egon resume <id> --rebuild` or `egon implement cancel <id>`; where that machine is gone,
deleting the branch `fr/<id>` on GitHub), and where the details are: the Mac's name and
`egon status`, or `egon host do status` where the project runs autonomously. With one
reservation the commands name its ID; with several they say `<id>`. Nothing of the notice's own
line or next step is in the message. An instance's name is sent only in the form of a GitHub
login (letters, digits, `-`, `_`); any other name, such as one with a dot, is replaced by the
words that the name is not shown, so that Telegram makes no link of it. The message lists ten
reservations at most and says how many more there are. A notice with an empty list sends
nothing.

#### Scenario: Attended, in English

- **WHEN** the notice carries FR 0015, reserved by `mona`, and the person's language is English
- **THEN** the message names FR 0015, `mona`, the date, `egon resume 0015 --rebuild`,
  `egon implement cancel 0015`, the branch `fr/0015`, the Mac and `egon status`

#### Scenario: Autonomous

- **WHEN** the project runs autonomously
- **THEN** the command for the details is `egon host do status`

#### Scenario: In German

- **WHEN** the person's language is German
- **THEN** the message is the German text with the same parts

#### Scenario: Two reservations

- **WHEN** two reservations are left behind
- **THEN** one message names both, and its commands say `<id>`

#### Scenario: A name that reads as a domain

- **WHEN** the instance's name is `gh-reauth.app`
- **THEN** the message does not have the name and says that it is not shown
- **AND** a name such as `mona_corp` is sent as it is

#### Scenario: Many

- **WHEN** sixty reservations are left behind at once
- **THEN** the message names ten and says "and 50 more"

#### Scenario: The other notices about reservations

- **WHEN** a run says that FR 0015 is built elsewhere, or that FR 0016 waits for it
- **THEN** Telegram sends nothing

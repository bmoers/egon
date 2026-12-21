---
id: "0037"
title: channels.command counts as no channel until its adapter exists, and doctor says so
origin: owner
depends_on: []
touches:
  - core/doctor.ts
  - test/doctor.test.ts
  - docs/architecture/ADR-008-questions-and-channels.md
  - docs/whats-next.md
new_dependencies: []
build: { model: sonnet, effort: medium }
ready_by: bmoers
---

## Goal

A project whose local settings name only `channels.command` no longer passes `egon doctor` as one
that reaches a person: doctor treats the key as no channel, and warns wherever it is set that egon
does not send over it yet.

## Context

- ADR-008 §2.2 (`docs/architecture/ADR-008-questions-and-channels.md`) lists three adapters:
  `local`, `telegram` and `command` (an own script, the event or question as JSON on stdin).
  §2.4 says `command` comes "with the first project that needs another messenger". It was never
  built: `core/channels.ts` names its adapters in its first lines as console, local and telegram,
  and `docs/whats-next.md` says "no adapter for the `command` channel".
- The local settings accept the key: `core/local.ts:154` reads `channels` with the allowed keys
  `local`, `telegram` and `command`, and keeps the raw map as `settings.channels`. Nothing parses
  the value of `command`.
- The only code that reads `channels.command` is doctor. `core/doctor.ts:588` reports the error
  "autonomous operation needs at least one channel besides the terminal" only when the settings
  have no local page, no `channels.telegram` and no `channels.command`. So autonomous settings
  with `channels.command` alone get no error, although no notice and no question leaves the
  machine. `core/doctor.ts:591` then warns "only the terminal", since that check already looks
  at the local page and Telegram alone.
- `egon run` builds its channels from the local page and Telegram only (`core/commands/run.ts`,
  `settings.localChannel` and `settings.telegram`); `settings.channels` is read nowhere else.
- `egon host install` does not count the key: `core/host/install.ts:361` asks for
  `channels.telegram` with a `user_id` or a `chat_id` (ADR-010 §2.6), and the settings it writes
  for the core name Telegram only. It needs no change.
- `templates/egon.local.md` and `skills/setup/SKILL.md` do not mention `channels.command`.
- The rule this serves: a stop nobody sees is a stalled factory; every stop must reach the person
  over a channel (ADR-008; the spec `channels/notices`, its purpose).
- The spec `maintenance/doctor`, requirement "The channels to the person are checked", describes
  the check; `test/doctor.test.ts` has its tests ("autonomous needs a channel besides the
  terminal, …").

## Scope

- `core/doctor.ts`: the check of the channels no longer takes `channels.command` as a channel,
  and adds a warning in the area `channels` where the local settings set the key.
- `test/doctor.test.ts`: the tests for both.
- ADR-008 §2.2 and §2.4, and the line on ADR-008 in `docs/whats-next.md`: `command` is not built.

## Out of scope

- The `command` adapter itself (ADR-008 §2.2): a later FR, with the first project that needs
  another messenger.
- Refusing `channels.command` in the local settings: existing settings that name it keep
  loading (`core/local.ts` stays as it is, its comment included).
- `egon host install`: it asks for Telegram already.
- Whether the local page alone is enough for autonomous operation in doctor's eyes.

## Requirements

### R1: The channels to the person are checked

Spec: maintenance/doctor, changed

Doctor checks how a question or a stop reaches the person. Only the terminal is a warning
attended, and an error in autonomous operation, which needs a channel besides it. A channel
`command` in the local settings counts as none: egon has no adapter for it yet, and doctor warns
wherever the settings name it that egon does not send over it, with the channels that work as the
way on. For Telegram it checks that the token belongs to a bot, that someone's answers count,
that the bot has no webhook, and in a group that the bot is a plain member with privacy mode on
and the group is not public; each of these is an error. It warns where an autonomous project of
the same repository on the same Mac polls the same bot. For notifications on the Mac it reads
what macOS allows the notifier and warns where nothing would show, with the steps that make macOS
ask.

#### R1.1: Autonomous without a channel

- **WHEN** the operation is autonomous and the local settings name no channel
- **THEN** doctor reports an error

#### R1.2: Autonomous with the command channel alone

- **WHEN** the operation is autonomous and the local settings name `channels.command` and neither
  the local page nor Telegram
- **THEN** doctor reports the same error in `channels` as without any channel
- **AND** a warning in `channels` says that egon does not send over `channels.command` yet

#### R1.3: The command channel beside one that works

- **WHEN** the local settings name `channels.local` and `channels.command`
- **THEN** the local settings load without an error, and doctor reports a warning in `channels`
  that egon does not send over `channels.command` yet, whose fix names `channels.local` and
  `channels.telegram`
- **AND** no error in `channels`

#### R1.4: No command channel

- **WHEN** the local settings name `channels.local` and no `channels.command`
- **THEN** no check in `channels` mentions `channels.command`

#### R1.5: A webhook

- **WHEN** the Telegram bot has a webhook
- **THEN** doctor reports an error and says to delete it

#### R1.6: macOS never asked

- **WHEN** macOS has never asked for the notifier's permission
- **THEN** doctor warns that nothing shows, with the commands that make macOS ask

### R2: ADR-008 and What's next say that command is not built

Spec: none

ADR-008 §2.2 says, at the table of adapters, that `command` is not built: the local settings
accept the key, egon sends nothing over it, and doctor counts it as no channel and warns. §2.4
keeps when it comes. The line on ADR-008 in the table of ADRs in `docs/whats-next.md` marks
`command` as not built. No command tests this; the review decides it by reading both documents
against R1.

## Stop conditions

- None beyond the general ones.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 10
fix_rounds: 0
tokens: 1063189
cost_usd: 0.68
session_seconds: 418
stopped: 0
```

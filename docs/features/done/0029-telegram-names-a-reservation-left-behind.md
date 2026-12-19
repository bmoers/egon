---
id: "0029"
title: Telegram names a reservation left behind, and each reservation is named once
origin: owner
depends_on: []
touches:
  - core/
  - test/
  - docs/architecture/
  - README.md
  - CLAUDE.md
  - docs/whats-next.md
new_dependencies: []
---

## Goal

The people who can free a reservation left behind hear of it where they are, also from an
autonomous Mac, and hear of each one once.

## Context

- FR 0028 (ADR-013 §2.7): a reservation of another instance that is older than 24 hours, not
  merged and without an open pull request is named once by a run, as a notice of the kind
  `info`, warned about by `egon doctor` and marked in `egon status`.
- Telegram never sends a notice's line (ADR-008 §2.2, "What goes out leaves the machine"): only
  text of the catalog, with the FR's ID, the PR's link and the Mac's name. Of the kind `info` it
  sends one case, a PR closed without a merge, which has its own field on the notice
  (`closedPr`, `core/telegram.ts`). So the notice of FR 0028 reaches the terminal and the local
  page, and on an autonomous Mac nobody.
- "Once by a run" is kept in the run's memory (`namedLeft`, `core/run.ts`). An autonomous run
  starts again at least every night (ADR-010 §2.10), and each start would say it again.
- The run keeps what it saw of origin in `elsewhere.json`, with `left` for such a reservation.

## Scope

- A field on the notice for the reservations left behind, and Telegram's text for it.
- Each reservation named once, across starts of the run.
- ADR-008 and ADR-013 §2.7, What's next.

## Out of scope

- The other notices of the kind `info` (an FR built elsewhere, an FR that waits for one): they
  say how things stand, not that a person has to act, and stay on the machine.
- A reminder after a time.
- The local page: it shows the notice as it does today, and no mark on the FR's card.

## Approach

- The notice gets a field `left`, the reservations as the run has them (ID, instance, date),
  as `closedPr` and `tools` are fields. Telegram builds its text from that field and the
  catalog alone.
- The instance's name and the day of the reservation leave the machine with it (Boris,
  2026-12-19). The name is a short name by a fixed pattern (ADR-013 §2.1), mostly a GitHub
  login; without it the message does not say whom to ask.
- Once per reservation: the run starts with what `elsewhere.json` has as `left`, by ID and
  date. A reservation of the same FR with another date is another one.

## Requirements

### R1: The notice carries the reservations

The notice of a reservation left behind has a field with each such reservation: the FR's ID, the
instance's name and the reservation's date.

#### R1.1: One reservation

- **WHEN** `fr/0015` was reserved by `mona` 30 hours ago, is not merged and has no open pull
  request, and a run looks at the queue
- **THEN** its notice has the field with FR 0015, `mona` and that date

### R2: Telegram's message

For a notice with that field Telegram sends one message of its catalog: each FR with the
instance and the date, that it has no open pull request, the two ways on (on the machine that
holds it, `egon resume <id> --rebuild` or `egon implement cancel <id>`; where that machine is
gone, deleting `fr/<id>` on GitHub), and where the details are (the Mac's name and the command
that shows them). Nothing of the notice's own line is in it. No other notice of the kind `info`
sends more than today.

#### R2.1: Attended, in English

- **WHEN** the notice of R1.1 goes to Telegram, attended, with the English catalog
- **THEN** the message names FR 0015, `mona`, the date, both ways on, the Mac and `egon status`

#### R2.2: Autonomous

- **WHEN** the project runs autonomously
- **THEN** the command for the details is `egon host do status`

#### R2.3: In German

- **WHEN** the catalog is German
- **THEN** the message is the German text with the same parts

#### R2.4: Two reservations

- **WHEN** two reservations are left behind
- **THEN** one message names both

#### R2.6: A name that reads as a domain

- **WHEN** the instance's name has a dot, such as `gh-reauth.app`
- **THEN** the message does not have it and says that the name is not shown; a name in the form
  of a GitHub login is sent as it is

#### R2.7: Many

- **WHEN** sixty reservations are left behind at once
- **THEN** the message names ten and says how many more there are

#### R2.5: The other notices

- **WHEN** a run says that FR 0015 is built elsewhere, or that FR 0016 waits for it
- **THEN** Telegram sends nothing

### R3: Each reservation is named once

A run that starts again does not name a reservation again that an earlier run of this checkout
named: not in the terminal, not on the page, not over Telegram. `egon status` and `egon doctor`
show it as long as it is there. A reservation of the same FR with another date is named.

#### R3.1: The run starts again

- **WHEN** the run of R1.1 has ended and a new run looks at the same branch
- **THEN** it sends no notice of a reservation left behind

#### R3.2: Still shown

- **WHEN** the situation of R3.1
- **THEN** `egon status` lists FR 0015 with "left behind"

#### R3.3: Another reservation of the same FR

- **WHEN** `fr/0015` is gone and reserved again, and that reservation is left behind later
- **THEN** it is named

### R4: The documents

ADR-008 §2.2 says what leaves the machine with this message: the instance's name and the
reservation's date. ADR-013 §2.7 says that a reservation is named once, across starts of the
run, and over which channels. The README and What's next say it. The review decides this by
reading them against R1 to R3.

### R5: Checks

`node --test 'test/*.test.ts'`, the type check and `claude plugin validate .` pass.

## Stop conditions

- The message could only be built from the notice's line or from text that is not the
  catalog's: stop and name it (ADR-008 §2.2).

## Owner checklist

- Before the release, in the sandbox with its Telegram bot: a branch `fr/<id>` pushed by hand
  whose reservation commit is dated 30 hours back. `egon run --once` sends the message; a
  second run sends none; the branch is deleted after.

## Review record

- Built in conversation with Boris on 2026-12-19, after FR 0028 left the notice of a
  reservation left behind on the machine: Telegram sends no notice of the kind `info`. The name
  goes out with it (Boris: "mit Namen"). "Once per reservation" across starts was added to the
  draft, since an autonomous run starts again every night; Boris: "So bauen".
- No review session ran: egon's own repository has no profile.
- `/code-review high` on the working tree, 2026-12-19: two small findings, both fixed. A failed
  send over Telegram still marks the reservation as named; the comment and ADR-013 said
  "after the notice went out", and now say that a channel that fails is not asked again, as
  with every notice. ADR-004 had the wrong dates for the measured pushes.
- `/security-review` by a subagent that had not seen the build (the first attempt ended at a
  model limit; the second ran on Opus): one finding, fixed. An instance's name may have dots,
  and Telegram makes a link of a name that reads as a domain, with a preview, also in plain
  text: someone who can push a reservation could have put a link into the person's chat from
  their own bot. Only a name in the form of a GitHub login is sent now (R2.6). From below its
  bar: about fifty reservations at once went over Telegram's limit, the send failed and all
  counted as named; the message names ten at most (R2.7).
- Known and left: a send that fails is not repeated. Someone who can push can cause about one
  message per look by making reservations anew.

## Implementation notes

- **Field** (R1): `Notice.left` in `core/channels.ts`, the reservations as `ElsewhereFr`.
- **Telegram** (R2): `core/telegram.ts` sends `tg.leftBehind` for an `info` with `left`, and
  nothing for an empty list; `tgLeft` in `core/i18n.ts` keeps a name only in the form of
  `GITHUB_LOGIN` and lists ten at most.
- **Once** (R3): `ElsewhereFr.told` in `elsewhere.json`; `core/run.ts` starts with the told
  reservations by FR and date (`toldLeft`), forgets one whose branch is gone, and marks the new
  ones after the notice was handed to the channels.
- **Beside the FR:** the decision not to run the CI beside the review, with the measurement, in
  ADR-004 §2.4 (Boris, 2026-12-19).
- **Tests:** `test/overlap.test.ts` (R1, R3) and `test/telegram.test.ts` (R2).
- **Not run live** (Boris: without the live check): the message in a Telegram chat. The
  sandbox with a bot pins a release before ADR-013, whose daemon would have taken a probe
  branch for an FR of its own without run state.

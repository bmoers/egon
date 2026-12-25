---
id: "0053"
title: a pull request that waits says whether it needs an approval or a merge
origin: owner
depends_on: ["0034"]
touches:
  - core/
  - test/
  - README.md
  - docs/architecture/ADR-008-questions-and-channels.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: medium }
ready_by: bmoers
---

## Goal

A person whose pull request waits reads what egon needs from them: an approval, after which egon
merges by itself, or the merge, which egon leaves to them. No text offers an approval where only
the merge takes the FR on.

## Context

- What led to this: on 2026-12-24 an FR with an owner checklist waited. The terminal said
  `[waiting_approval]` and "egon is watching and continues after the approval or the merge". The
  owner merged and then asked whether that had been a mistake and an approval was meant. It was
  not: an approval alone would have changed nothing.
- Why it would not (`core/steps/merge.ts`, `selfMergeRefusal`): with `merge: manual`, an owner
  checklist, a base without the protection the profile's `merge` asks for, agent configuration or
  a code owner's path on an unprotected base, or a base that keeps approvals after a push, egon
  never merges by itself, approved or not. `core/run.ts` (step 12, `outcome.waitingApproval`)
  says `afterApprovalOrMerge` for all of these.
- An approval is enough in one case: the merge gate answers `wait_approval`
  (`core/steps/gate.ts`), because a review is pending. The gate comes before `selfMergeRefusal`,
  so an FR with both a pending review and an owner checklist hears only of the approval today,
  and of the merge at the look after it.
- `driveBlock` in `core/run.ts` says `afterMerge` for a blocking pull request in every case, also
  where an approval is enough.
- The texts, English and German, are in `core/i18n.ts`: the page's status and kind
  ("Waiting for approval", "Needs approval"), the desktop notification, Telegram ("is waiting for
  approval."), `afterApprovalOrMerge`, `afterApproval`, `conversationAfterApproval`,
  `afterMerge`. `core/commands/status.ts` says "approve or merge the PR, then egon run".
- FR 0034 repeats notices of the kind `waiting_approval` and changes the same table of the spec;
  this FR builds on it. Its rules go by the kind, which therefore stays as it is.
- ADR-006 §2.1 decides who merges. This FR changes no decision, only what is said.
- It serves `docs/mission-vision.md`: a step by a person has to be short and plain.

## Scope

- The notice of a wait and the FR's run state say what is needed: an approval or a merge.
- The words of the terminal, the local page, the desktop notification, Telegram, `egon status`,
  `egon watch <id>` and `egon implement finish` follow it, in English and German.
- The same for a blocking pull request.

## Out of scope

- Who merges, the merge gate and `selfMergeRefusal`: unchanged.
- Telling "before the merge" from "after the merge" in an owner checklist.
- The name of the kind `waiting_approval` in the run's events and of the status in the run
  state, and the term Waiting for Approval in the ADRs and in the other specs.
- What a run does while it works or waits for CI: FR 0054.

## Approach

- What is needed is data beside the kind and the status, `approval` or `merge`, decided in one
  place from the gate's verdict and `selfMergeRefusal`. No channel derives it from a text.
- No new kind and no new status: FR 0034, the page's folding, the button "Look again now" and the
  run states of earlier releases go by those that exist.

## Requirements

### R1: A wait for a person names what it needs

Spec: channels/notices, added

A notice of the kind `waiting_approval` carries, as data, what the pull request needs: `merge`
where egon would not merge it by itself even when it is approved, else `approval`. The FR's run
state keeps the same while it waits. A blocking pull request follows the same rule.

Its next step says exactly that. For `approval`: that egon goes on after the approval. For
`merge`: that a person merges, and that egon goes on after the merge; it does not say that an
approval is enough. Where a review is pending and egon would not merge by itself, the need is
`merge`, and the next step says to approve and then merge. Each next step has the pull request's
link and says whether the run watches, whether `egon run` has to be started again, or, for an
FR built in conversation, that `egon implement finish <id>` comes next.

The page, the desktop notification and Telegram name a needed merge a merge and a needed
approval an approval, each in the language it speaks. A wait recorded by an earlier release,
without this data, is shown in the words for an approval.

#### R1.1: An owner checklist

- **WHEN** the FR has an owner checklist, no review is pending and a watching run reaches the
  merge
- **THEN** the notice carries `merge`, and its next step says that egon continues after the merge
  and does not contain the word "approval"

#### R1.2: merge: manual

- **WHEN** the profile says `merge: manual` and `egon run --once` reaches the merge
- **THEN** the notice carries `merge`, and its next step says to start `egon run` again after the
  merge

#### R1.3: A code owner's review

- **WHEN** a code owner's review is pending and egon would merge the pull request by itself once
  it is approved
- **THEN** the notice carries `approval`, and its next step says that egon continues after the
  approval

#### R1.4: Both

- **WHEN** a code owner's review is pending and the FR has an owner checklist
- **THEN** the notice carries `merge`, and its next step says to approve and then merge

#### R1.5: A blocking pull request

- **WHEN** a blocking pull request waits for a code owner's review only, and another one waits
  with `merge: manual`
- **THEN** the first notice carries `approval` and the second `merge`

#### R1.6: The page and the desktop

- **WHEN** FR 0004 waits for a merge
- **THEN** the page's notice says "Needs merge", the FR's card says "Waiting for merge" and has
  the button "Look again now" where a card waiting for approval has it, and the desktop
  notification names a merge, in German for a person with German

#### R1.7: An earlier release

- **WHEN** the run state of an FR on `waiting_approval` does not say what is needed
- **THEN** the page shows its card with "Waiting for approval", and no command fails

### R2: The terminal prints every notice in full, in English

Spec: channels/notices, changed

The terminal of `egon run` prints every notice: `[<kind>] FR <id>: <line>`, below it
`next: <next step>`, then `see: <path>` where the notice has a path, then the notice's further
text where it has some. A notice of the kind `waiting_approval` that needs a merge is printed as
`[waiting_merge]`. The labels, the line and the next step are English, whatever `language` says.
The terminal takes no answer.

#### R2.1: A person with German as their language

- **WHEN** the local settings say `language: de` and an FR waits for approval
- **THEN** the terminal prints `[waiting_approval] FR <id>:` with an English line and an English
  `next:` below it

#### R2.2: A merge

- **WHEN** an FR waits for a person's merge
- **THEN** the terminal prints `[waiting_merge] FR <id>:` with the reason

### R3: Telegram sends a message for the kinds a person acts on or waits for

Spec: channels/notices, changed

| Kind               | The message says                                                                       |
| ------------------ | -------------------------------------------------------------------------------------- |
| `started`          | that egon works on the FR, on which Mac, and the FR's title; the FR's file as the link |
| `stopped`          | that the FR stopped, and where the details are                                         |
| `waiting_approval` | that the FR waits for an approval, or that it waits for a person's merge               |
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
rebuild or block the FR), and reservations left behind. A repeat of a state that waits for a
person, and a reminder of a failure that still lasts, is the message of its kind and adds, in
egon's own words, since when it is unchanged: a time, nothing of the notice's line. The title of
a started FR is one line of the FR's front matter.

#### R3.1: Nothing to take

- **WHEN** the run says, as an `info`, that there is nothing to take
- **THEN** Telegram sends nothing

#### R3.2: A start

- **WHEN** the run begins on FR 0004 "Dark mode" on a Mac named `studio`
- **THEN** the message says that egon is working on FR 0004 on `studio`, with the title, and
  the link to the FR's file on GitHub below

#### R3.3: A closed pull request

- **WHEN** pull request #12 of FR 0004 was closed without a merge
- **THEN** the message names #12, FR 0004, the Mac, and `egon resume 0004 --rebuild` and
  `egon resume 0004 --block`

#### R3.4: A repeat of an approval

- **WHEN** a repeat of the kind `waiting_approval` that needs an approval goes out for FR 0004,
  first said at 09:00 UTC, with a line that names a file, and the FR has a pull request
- **THEN** the message says that FR 0004 is waiting for approval and that this is unchanged
  since 09:00 UTC, with the pull request's link on a line of its own
- **AND** nothing of the line is in it

#### R3.5: A repeat of a halt, in German

- **WHEN** a repeat of the kind `halted` goes out and the person's language is German
- **THEN** the message is the German text of a halt with where the details are, and the German
  words for unchanged since that time

#### R3.6: A merge

- **WHEN** FR 0004 waits for a person's merge
- **THEN** the message says that it is waiting for a merge, with the pull request's link below,
  and does not name an approval, in English and in German

### R4: The commands say what is needed

Spec: channels/notices, added

`egon status` says for an FR that waits which of the two it needs, and that `egon run` goes on
after it. `egon watch <id>` of an FR that waits, and `egon implement finish <id>` that ends
there, say the same with the pull request's link.

#### R4.1: status

- **WHEN** one FR waits for a merge and another for an approval
- **THEN** `egon status` says for the first to merge the pull request, and for the second to
  approve it

#### R4.2: watch

- **WHEN** a person runs `egon watch 0004` while FR 0004 waits for a merge
- **THEN** it ends with a line that names FR 0004, the merge and the pull request's link

### R5: The documents

Spec: none

ADR-008 §2.3 says at `waiting_approval` that the notice names an approval or a merge, and when
which. The README, where it describes a pull request that waits, says when egon merges after an
approval and when a person merges. What's next records the change. The review decides this by
reading them against R1 to R4.

## Stop conditions

- What is needed cannot be told without changing a verdict of the merge gate or who merges: stop
  and name the case.

## Owner checklist

None.

## Blocked

Stop condition 2: a requirement or scenario of the FR would have to change (a test or acceptance requirement in the earlier form).

Evidence:

> R3 of this FR would have to change: merged as it is, it deletes from docs/specs/channels/notices/spec.md what FR 0048 added there and what the code still does.
>
> How it came about: R3 is `Spec: channels/notices, changed`, so finalize replaces the whole requirement "Telegram sends a message for the kinds a person acts on or waits for", scenarios included. FR 0053 went to ready/ in ee536f6 (#138, 2026-12-24 12:41). FR 0048 changed the same requirement later, in 340773f (#148, 2026-12-24 21:08). The text of R3 is the one from before FR 0048.
>
> What the diff of the spec removes against the merge base 7b02744:
> 1. In the row `tools`: "what a busy night left".
> 2. The last sentence of the paragraph: "For a night that upgraded nothing because a project stayed busy, the message of the kind `tools` names the tools the night left as they were and the minutes the job waited, and says whether this project was busy, another project on this Mac, or both; it names no other project."
> 3. The scenario "A night that waited" (R3.6 of FR 0048).
>
> The code still does all of it: core/i18n.ts lines 809 and 1037 (`news.waited`, `busyEn`, `busyDe`), and test/telegram.test.ts tests it ("R3.6: a night that waited goes out in the person's language ..."). After the merge no spec would describe it.
>
> Why no fix round can solve it: the core writes the spec word for word from the FR, from the base's spec each time (ADR-011 §2.5), so a session's change to the spec is overwritten, and a session may not change the FR's requirements. FR 0048 names this same case for the same requirement as a stop: "another FR changed it since, and R3 or R5 would undo that. Stop and name the difference."
>
> The rest of the review: scenarios R1.1 to R1.7, R2.2, R3.4, R3.6, R4.1 and R4.2 have their tests in test/waits.test.ts and test/telegram.test.ts, R2.1 too. No weakening hit, no new dependency, no security finding, no secret. /code-review (high) reported the spec loss above and one more finding, which I confirmed and which a fix round could solve:
> - core/state.ts:500 (level fix): `updateFrState` keeps `needs` when the status goes from `waiting_approval` directly to `blocked`. That happens when `block()` runs outside a run, with `egon resume <id> --block` after the person closed the pull request, or with `egon block <id>`. The need of the closed pull request is then read as the blocking one's. I ran the same state change that block() makes on a state with `needs: merge`: `waitStep` gave "merge the blocking pull request (…/pull/8); egon run goes on after it". But `egon resume --block` says that egon run merges that pull request after its checks, and an owner checklist never holds back a blocking pull request. `egon status` and `egon watch` say the wrong thing until the next run has looked. No test covers it.

To continue:

> A person brings R3 of FR 0053 up to the requirement as it is on main since FR 0048, then moves the FR back to ready/:
> 1. Row `tools`: "which tools were updated, what failed, what waits for a person, what a busy night left; nothing without news".
> 2. At the end of the paragraph after the table, the sentence of FR 0048 that begins "For a night that upgraded nothing because a project stayed busy".
> 3. The scenario "A night that waited" of FR 0048 (its R3.6), with a free number, for example R3.7. Its test exists already in test/telegram.test.ts, so the FR can say so in its Context.
> Only the row `waiting_approval`, R3.4 and the scenario "A merge" should then differ from main. R2 needs no change: it takes nothing from the spec.
>
> For the next build: the work of this one is on the kept local branch fr/0053-blocked-<n>. It also needs the fix for core/state.ts:500, with a test: drop `needs` when the FR becomes `blocked`, for example in the update block() makes in core/steps/block.ts, so that only the run's look at the blocking pull request sets it.

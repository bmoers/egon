---
id: "0055"
title: egon watch and the page show a session's steps in plain words instead of raw commands
origin: owner
depends_on: []
touches:
  - core/
  - skills/
  - test/
  - README.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: medium }
ready_by: bmoers
---

## Goal

A person who follows a session, in the terminal with `egon watch` or on the local page, reads what
each step is for, in a short English sentence. They need not read shell commands to know what egon
is doing. Who wants the commands still gets them.

## Context

- What led to this: on 2026-12-24 the owner followed a build session and saw lines such as
  `→ Bash: /Users/…/bin/egon exec verify 2>&1 | grep -vE "^✔" | tail -40` and a Python script cut
  in its middle. Nobody can picture anything under that.
- Where the lines come from: `describeEvent` and `toolInput` in `core/session-log.ts`, from the
  session's log. `egon watch` prints them (`core/commands/watch.ts`), and the page shows the last
  eight (`lastSteps`, `core/local-channel.ts`, `core/dashboard.ts`). `oneLine` cuts every line at
  160 characters, the session's own sentences too.
- Claude Code's Bash tool takes a `description` beside the `command`. `toolInput` takes the
  command first, so a description never shows; `test/session-log.test.ts` holds that today.
- Showing it is not enough: in the session logs of this checkout, 57 of 293 Bash calls had a
  description (counted on 2026-12-24). The skills `pick`, `build` and `review` do not ask for one.
- What sessions run most, from the same logs: reading (`git show`, `git diff`, `git grep`, `cat`,
  `sed -n`, `grep`), egon's own commands (`brief`, `exec verify`, `exec setup`, `scope`,
  `weakening`) and `git commit`.
- A description is the session's own word and proves nothing. The core's checks never read it, and
  the log keeps the whole command.
- The log's text comes from a model and from tools: `oneLine` strips control characters before it
  reaches a terminal or the page. That stays.
- FR 0054 (`ready/`) shows what the run does where no session runs. This FR is about the steps
  inside a session.

## Scope

- The words for a tool call, in one place, for `egon watch` and the page.
- The skills `pick`, `build` and `review` ask for a description of every command.
- `egon watch --raw`.

## Out of scope

- The session's log itself, and what the core reads from it (marks of subagents, usage, reviews).
- A model that puts steps into words: no further session and no call for it.
- The steps in another language than English.
- Hiding steps, or grouping several into one.
- A switch on the page for raw commands.

## Approach

- The words come from what the call carries: its description, else a small fixed list of commands
  egon knows, else the command itself. The list names only what it recognises for certain; it is no
  parser of shell scripts.
- Nothing decides on these words.

## New specs

### channels/session-steps

While a session works, a person can follow it step by step, in a terminal with `egon watch` or on
the local page. This capability is how a step reads: what the session says and what it does, in
words that a person understands who does not read shell commands.

It is for whoever wants to see that the work goes in the right direction. The steps are what the
session says of itself, no evidence: what counts is checked by egon and by the review.

## Requirements

### R1: A step says what it is for

Spec: channels/session-steps, added

`egon watch` and the local page show each tool call of a session as one step in English words. The
first of these that applies gives them:

1. For a command: the description the session gave with it.
2. For a command without one: egon's own words for each part it recognises, in the order they run.
   It recognises egon's `brief`, `exec` with `setup`, `verify` or `uat`, `scope`, `weakening` and
   `validate`, and `git commit`, whose words hold the commit's subject where it is given with `-m`.
3. For a command of which it recognises nothing: `Run: ` and the command.
4. For other tools: words for reading, writing and editing a file with its path, for a search with
   its pattern, for a skill with its name, and for a subagent with its description; for any other
   tool its name and its input as today.

A description that is empty or only white space counts as none. A path inside the worktree of the
session's FR is shown from the worktree's root. A step from a tool call is one line of at most 160
characters without control characters; a longer one ends with `…`.

#### R1.1: A description

- **WHEN** a session runs `npm test` with the description "Run the tests of the parser"
- **THEN** the step reads `→ Run the tests of the parser`, and `npm test` is not in it

#### R1.2: A command of egon's without a description

- **WHEN** a session runs `/path/to/bin/egon exec verify 2>&1 | tail -40` without a description
- **THEN** the step says that all checks of the project run and names `verify`, and has neither the
  path nor `tail`

#### R1.3: Two of them

- **WHEN** a session runs `egon scope 0044; egon weakening 0044` without a description
- **THEN** one step names both checks, the scope first

#### R1.4: A commit

- **WHEN** a session runs `git add a.ts && git commit -q -m "feat(run): say more"` without a
  description
- **THEN** the step says that it commits and names `feat(run): say more`

#### R1.5: An unknown command

- **WHEN** a session runs `uptime` without a description
- **THEN** the step reads `→ Run: uptime`

#### R1.6: A name inside a text

- **WHEN** a session runs `grep -rn "egon exec verify" docs` without a description
- **THEN** the step does not say that the checks run

#### R1.7: A file

- **WHEN** a session edits `src/a.ts` in its worktree, named by its absolute path
- **THEN** the step says that it edits `src/a.ts`

#### R1.8: Control characters

- **WHEN** a description holds an escape sequence and a line break
- **THEN** the step is one line without either

### R2: A session's own sentences are not cut short

Spec: channels/session-steps, added

A text of the session is shown up to 600 characters, as one paragraph without control characters.
A longer one is cut between two words and ends with `…`. `egon watch` wraps it between words to the
terminal's width, at most 100, and further lines are indented like the first; without a terminal
it is one line.

#### R2.1: A text of 300 characters

- **WHEN** a session writes a text of 300 characters
- **THEN** `egon watch` and the page show all of it

#### R2.2: A narrow terminal

- **WHEN** `egon watch` shows that text on a terminal of 72 columns
- **THEN** no line is longer than 72 characters and no word is broken

### R3: The raw commands on request

Spec: channels/session-steps, added

`egon watch --raw`, with or without an ID, shows for each tool call the tool's name and its input
as egon did before this change: the command and not the description, a file's path as it was given.
Everything else is the same as without `--raw`.

#### R3.1: raw

- **WHEN** a person runs `egon watch 0001 --raw` and the session runs `npm test` with a description
- **THEN** the line reads `→ Bash: npm test`

### R4: The card shows the running session and its last steps

Spec: channels/local-page, changed

While a session of an FR runs, its card names the session's kind, its model and effort where
the FR's profile can be read, since when it runs, and the command that follows it in a terminal,
`egon watch <id>`. Below, it shows the session's last steps as preformatted text: the last 8
steps `egon watch` prints, in the same words, oldest first. A step is a text of the session, a
tool call, a tool result that reported an error, or the session's start or end. Thinking, tool
results without an error and the output of commands add no step. Only the last 64 KiB of the
session's log are read. A session without a step shows no block.

#### R4.1: Twelve steps

- **WHEN** the running session's log has 12 texts and tool calls
- **THEN** the card shows the last 8, the newest last

#### R4.2: A tool result

- **WHEN** the log has a thinking block, a tool result and a tool result with an error
- **THEN** only the error adds a step

#### R4.3: A long log

- **WHEN** the log has 200 KiB
- **THEN** the steps are those of its end

#### R4.4: No session

- **WHEN** no session of the FR runs
- **THEN** the card has no session lines and no block of steps

#### R4.5: A description

- **WHEN** the session's last command has the description "Run the tests of the parser"
- **THEN** the card shows these words and not the command

### R5: The sessions describe their commands

Spec: none

The skills `pick`, `build` and `review` each say: give every Bash command a `description`, one
short English sentence that says what the step is for, understandable without knowing the command
or the code, with no path and no flag; never a secret or a value from the environment. One command
for one purpose where that costs nothing. A test checks that each of the three skills asks for the
`description`; the review decides the wording by reading them.

### R6: The documents

Spec: none

The README says at `egon watch` that steps read in plain words, and names `--raw`. What's next
records the change. The review decides this by reading them.

## Stop conditions

- Recognising a command would take more than the fixed list, a parser of shell scripts or a new
  dependency: stop and name the case.

## Owner checklist

None.

## Implementation notes

```metrics
duration_minutes: 41
fix_rounds: 1
tokens: 7339379
cost_usd: 8.05
session_seconds: 1807
stopped: 0
```

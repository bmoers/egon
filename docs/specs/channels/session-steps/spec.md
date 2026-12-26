# Session steps

> Started by FR 0055. Run /egon:specs to complete this spec with what was there before.

## Purpose

While a session works, a person can follow it step by step, in a terminal with `egon watch` or on
the local page. This capability is how a step reads: what the session says and what it does, in
words that a person understands who does not read shell commands.

It is for whoever wants to see that the work goes in the right direction. The steps are what the
session says of itself, no evidence: what counts is checked by egon and by the review.

## Requirements

### Requirement: A step says what it is for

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

#### Scenario: A description

- **WHEN** a session runs `npm test` with the description "Run the tests of the parser"
- **THEN** the step reads `→ Run the tests of the parser`, and `npm test` is not in it

#### Scenario: A command of egon's without a description

- **WHEN** a session runs `/path/to/bin/egon exec verify 2>&1 | tail -40` without a description
- **THEN** the step says that all checks of the project run and names `verify`, and has neither the
  path nor `tail`

#### Scenario: Two of them

- **WHEN** a session runs `egon scope 0044; egon weakening 0044` without a description
- **THEN** one step names both checks, the scope first

#### Scenario: A commit

- **WHEN** a session runs `git add a.ts && git commit -q -m "feat(run): say more"` without a
  description
- **THEN** the step says that it commits and names `feat(run): say more`

#### Scenario: An unknown command

- **WHEN** a session runs `uptime` without a description
- **THEN** the step reads `→ Run: uptime`

#### Scenario: A name inside a text

- **WHEN** a session runs `grep -rn "egon exec verify" docs` without a description
- **THEN** the step does not say that the checks run

#### Scenario: A file

- **WHEN** a session edits `src/a.ts` in its worktree, named by its absolute path
- **THEN** the step says that it edits `src/a.ts`

#### Scenario: Control characters

- **WHEN** a description holds an escape sequence and a line break
- **THEN** the step is one line without either

### Requirement: A session's own sentences are not cut short

A text of the session is shown up to 600 characters, as one paragraph without control characters.
A longer one is cut between two words and ends with `…`. `egon watch` wraps it between words to the
terminal's width, at most 100, and further lines are indented like the first; without a terminal
it is one line.

#### Scenario: A text of 300 characters

- **WHEN** a session writes a text of 300 characters
- **THEN** `egon watch` and the page show all of it

#### Scenario: A narrow terminal

- **WHEN** `egon watch` shows that text on a terminal of 72 columns
- **THEN** no line is longer than 72 characters and no word is broken

### Requirement: The raw commands on request

`egon watch --raw`, with or without an ID, shows for each tool call the tool's name and its input
as egon did before this change: the command and not the description, a file's path as it was given.
Everything else is the same as without `--raw`.

#### Scenario: raw

- **WHEN** a person runs `egon watch 0001 --raw` and the session runs `npm test` with a description
- **THEN** the line reads `→ Bash: npm test`

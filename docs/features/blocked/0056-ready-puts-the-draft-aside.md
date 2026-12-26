---
id: "0056"
title: egon ready takes the draft out of the checkout at once and keeps it safe until the merge
origin: owner
depends_on: []
touches:
  - core/
  - skills/ready/SKILL.md
  - test/
  - README.md
  - docs/architecture/ADR-003-feature-request-and-storage.md
  - docs/whats-next.md
new_dependencies: []
build: { model: opus, effort: high }
ready_by: bmoers
---

## Goal

After `egon ready` a person's checkout is clean: the draft they wrote no longer lies in `draft/`
while its pull request is open. Nothing is lost by that: egon keeps the whole draft outside the
working files until the pull request is merged, and brings it back when it is closed without a
merge or when the person asks for it.

## Context

- What led to this: after every `egon ready` the draft stays as an untracked file, with a message
  that it stays until the merge and must not be changed. The owner found that confusing each time
  and decided on 2026-12-24 that egon puts it aside instead, and that ADR-003 changes for it.
- Why it stays today (`docs/architecture/ADR-003-feature-request-and-storage.md`, "From an idea to
  `ready/`"; `core/steps/ready.ts`, the comment before `kept`): it is the only copy while the pull
  request is open. The pull request does not carry all of it: `## Review record` and `## Blocked`
  stay behind. Deleting it would lose them when the pull request is closed.
- What exists: `core/drafts.ts` remembers each proposed file in `moved-drafts.json` in egon's state
  directory (its path, its hash, the target and the blob the pull request puts there), knows by
  `landed` whether the base has had exactly that text, and removes an unchanged draft then
  (`settleMovedDrafts`, called by `egon sync`, `egon run`, `egon ready`, `egon specs`,
  `egon design` and `egon doctor --fix`). `egon sync` and `egon doctor` name what waits.
- `egon sync` knows only what git fetches; it does not ask GitHub's API today. A closed pull
  request whose branch still exists looks like an open one to git.
- `nextId` (`core/steps/ready.ts`) counts the IDs on the base, in the checkout and on branches of
  origin. A draft put aside whose branch is deleted would be in none of them.
- `egon implement start <id>` (`core/steps/implement.ts`) finds a draft in the checkout, also while
  its ready pull request is open.
- The state directory lies in the repository's `.git`, so git never shows or cleans what is in it.

## Scope

- `egon ready` puts a draft aside that only the checkout has.
- `egon sync`, `egon ready` and `egon doctor --fix` settle it: forgotten after the merge, back in
  `draft/` when the pull request is closed. `egon ready --back <id>` brings it back at any time.
- `egon id`, `egon implement start`, `egon doctor`, the skill `ready`, ADR-003, the README.

## Out of scope

- Files git has a committed version of: a blocked FR or a draft of the base edited where it lies,
  specs, files of the design. They stay in the checkout until the merge, as today; so do new
  screens of an FR with `design: true`.
- A draft built in conversation with `egon implement`: as today.
- A draft an earlier release left in the checkout: it is settled as today.
- Closing a pull request, or changing one that is open.

## Approach

- Put aside, never deleted: the copy is written and read back before the file in `draft/` goes, and
  only after the pull request is open.
- When egon cannot tell whether a pull request was merged or closed, the copy stays where it is,
  and egon says where that is.

## New specs

### project/drafts

A person writes a feature request as a draft in their checkout, and a pull request brings it into
the queue. This capability is what becomes of the draft on that way: when it leaves the checkout,
where it is kept meanwhile, and how it comes back. It is for the person who writes feature
requests: their checkout stays clean, and no text of theirs is lost, whatever becomes of the pull
request.

## Requirements

### R1: A proposed draft leaves the checkout at once

Spec: project/drafts, added

When `egon ready` has opened the pull request, it takes each draft of it that this checkout's
commit does not have out of `draft/` and keeps it whole, byte for byte, in egon's state directory
of the checkout. The checkout then has no trace of it in `git status`. The output says nothing of
drafts put aside; it names the pull request, the FRs, and that a person merges it.

A draft that changed since `egon ready` read it, or that cannot be kept, stays in `draft/`, and
egon says so. Where no pull request is opened, nothing moves.

#### R1.1: Two drafts

- **WHEN** a person runs `egon ready 0004 0005` for two drafts that only the checkout has
- **THEN** the pull request is open, neither file is in `draft/`, `git status` is clean, and egon's
  state directory holds both byte for byte, their `## Review record` included

#### R1.2: Refused

- **WHEN** one of two drafts would not pass in `ready/`
- **THEN** both files are in `draft/` as before

#### R1.3: It cannot be kept

- **WHEN** the copy cannot be written
- **THEN** the draft stays in `draft/`, egon says so, and the pull request stays open

#### R1.4: Called again

- **WHEN** a person runs `egon ready 0004` while its pull request is open and its draft is aside
- **THEN** egon names the open pull request and changes nothing

### R2: The draft comes back when its pull request is closed

Spec: project/drafts, added

`egon sync`, `egon ready` and `egon doctor --fix` look at each draft put aside:

- The base has had exactly the text its pull request carried: egon forgets the copy, without a
  word. `egon run` does this too.
- The pull request was closed without a merge: egon puts the draft back at its path in `draft/`,
  byte for byte, and says so with the pull request's number.
- The pull request was merged with another text: the copy stays, and egon says where it lies.
- The pull request is open: nothing happens.

GitHub is asked only where a draft is aside and the base does not have its text. When GitHub cannot
be asked, the copy stays, and the command says so and goes on. A file that already lies at the
draft's path is never overwritten: egon says that both exist and where the copy is.

#### R2.1: Merged

- **WHEN** the pull request of FR 0004 is merged and a person runs `egon sync`
- **THEN** the copy is gone, no file is in `draft/`, and no line names the draft

#### R2.2: Closed

- **WHEN** the pull request is closed without a merge, with its branch deleted or not, and a person
  runs `egon sync`
- **THEN** the draft is back in `draft/` byte for byte, and one line says so

#### R2.3: Something lies there

- **WHEN** the pull request is closed and another file lies at the draft's path
- **THEN** that file is unchanged, the copy is still there, and egon names both

#### R2.4: Changed on GitHub

- **WHEN** a person changed the FR's text in the pull request and merged it
- **THEN** nothing is put into `draft/`, the copy is still there, and `egon sync` names its path

#### R2.5: GitHub cannot be reached

- **WHEN** a draft is aside, the base does not have its text and GitHub's API gives no answer
- **THEN** `egon sync` still follows the base, ends with exit 0, and says that the draft stays aside

### R3: A person gets a draft back on request

Spec: project/drafts, added

`egon ready --back <id>` puts the draft of that FR back into `draft/`, byte for byte, and says so.
While its pull request is open it names that pull request, and says that a change is not in it: to
propose the changed draft, close it and run `egon ready <id>` again. It changes nothing on GitHub.
From then on the draft is an ordinary file of the checkout; while it is unchanged, egon removes it
once the base has its text, and does not put it aside before. Without a draft put aside for that
ID, or with a file at its path, the command is refused and names why.

#### R3.1: With an open pull request

- **WHEN** a person runs `egon ready --back 0004` while its pull request is open
- **THEN** the draft is in `draft/` byte for byte, the output has the pull request's link and says
  to close it first, and the pull request is unchanged

#### R3.2: Nothing aside

- **WHEN** a person runs `egon ready --back 0009` and no such draft is aside
- **THEN** the command is refused and says so

### R4: A draft put aside still counts

Spec: project/drafts, added

`egon id` never gives an ID that a draft put aside has. `egon implement start <id>` for such an FR
is refused while it is not on the base in a folder it can be built from, and names the open pull
request and `egon ready --back <id>`.

#### R4.1: The next ID

- **WHEN** the draft of FR 0056 is aside, its branch is deleted on GitHub, and 0055 is the highest
  ID elsewhere
- **THEN** `egon id` prints `0057`

#### R4.2: In conversation

- **WHEN** a person runs `egon implement start 0056` in that state
- **THEN** it is refused, reserves nothing, and names `egon ready --back 0056`

### R5: egon sync puts back what egon's merged pull requests proposed from this checkout

Spec: maintenance/pin-and-sync, changed

Files that egon proposed from this checkout in a pull request and that stay in it until the merge
(a blocked FR edited where it lies, a spec, files of the design, a draft a person had egon put
back) would then keep `git pull` from bringing the merged version. Once the base has them, `egon
sync` puts each unchanged file back to what this checkout's commit has: a file the commit does not
have is removed, any other goes back to its committed version. It says so in a line per file, and
in one line for all files of the design. A file the person changed since stays as it is. A draft
that `egon ready` put aside is settled by the rules of `project/drafts`.

#### R5.1: A merged design

- **WHEN** egon proposed seven files of the design from this checkout and their pull request is
  merged
- **THEN** `egon sync` says it put back this checkout's committed version of 7 file(s) of the
  design, and the checkout then holds the merged files with nothing left to commit

#### R5.2: Changed since

- **WHEN** a person changed a proposed spec after egon proposed it, and the earlier version is
  merged
- **THEN** `egon sync` leaves the file, and says one file changed here and that `egon doctor`
  names it

### R6: egon sync says what still waits

Spec: maintenance/pin-and-sync, changed

At its end `egon sync` says, each in one line and only where there is something: how many files
of this checkout wait in pull requests egon opened and stay until those are merged; how many were
proposed in pull requests whose branch is gone, which `egon doctor` names with what to do; and
how many changed here since egon proposed them, which are the person's. A draft put aside whose
pull request is open is not among them: nothing of it is in the checkout, and nothing is to do.

#### R6.1: A pull request not merged yet

- **WHEN** egon proposed a spec from this checkout and its pull request is open
- **THEN** `egon sync` says one file waits in a pull request egon opened, and leaves it

#### R6.2: A draft put aside

- **WHEN** the only pull request that waits is that of a draft put aside
- **THEN** `egon sync` says nothing of it

### R7: The documents

Spec: none

ADR-003 §2.3 says instead of "The draft … stays in the checkout until the merge" what R1 to R3 say,
with the date 2026-12-24, and that the edit of a file git has stays as it was; it says that
`egon id` counts drafts put aside. The skill `ready` no longer tells the person that a draft stays,
and names `egon ready --back <id>` for a change of mind. The README says it in a sentence where it
describes `/egon:ready`, What's next records the change, and the comments in `core/drafts.ts` and
`core/steps/ready.ts` match. `egon doctor` names a copy whose pull request was merged with another
text. The review decides this by reading them.

## Stop conditions

- A draft could be in neither place at any moment, also when egon is ended in between: stop and
  name the moment.

## Owner checklist

None.

## Blocked

Stop condition 7: the fix loop is exhausted.

Evidence:

> After 2 fix round(s):
> code-review, core/steps/implement.ts:62: egon implement start silently builds the old text of a blocked FR whose corrected draft is aside. handOverText looks for a draft put aside only when it finds no source at all, and the file in blocked/ on the base counts as one. Reproduced: FR 0004 in blocked/ on the base, moved to draft/ and corrected, egon ready 0004 (the draft goes aside); handOverText then returns blocked/0004-… without the correction, and no refusal. R4 refuses such an FR while it is not on the base in a folder it can be built from, and ADR-012 §2.2 allows one in blocked/ only after a person changed it. Before this change start took the corrected draft from draft/. Look for the draft put aside also when the checkout has no text of its own and the base has the FR only in blocked/, and refuse the same way; add a test.
> code-review, core/drafts.ts:177 (brought): A draft brought back with --back stays in draft/ for good after its pull request was merged as proposed, if the FR was edited in ready/ before this checkout settled. Reproduced: egon ready 0004, --back 0004, squash merge of exactly egon's text, then a commit that hands ready_by to another login; egon sync says the file waits in an open pull request, and once the branch is gone egon doctor says main does not have it as proposed. Both are wrong, and R3 says egon removes the unchanged draft once the base has its text. For a copy put aside, asideStandings settles the same case through the pull request's merge commit; a record in moved-drafts.json keeps no pull request number, so nothing does. Settle it the same way, or in another way git can tell; add a test.
> code-review, core/steps/ready.ts, namePulls (called from moveToReady): egon ready can tell the person to merge a pull request without saying that a draft in the checkout differs from it. Reproduced: egon ready 0004 0005, --back 0005, edit 0005, egon ready 0004 0005 prints only "the PR for FRs 0004, 0005 is open: …; merge it, and egon run takes the FRs". Because 0004 is still aside, namePulls returns before the check whose line says that a file is not what the open pull request carries. The edited text is not lost, but the person is led to merge the old one. Run that check for the named FRs that are not aside before returning; add a test.

To continue:

> A person looks at the findings and changes the FR or the code.

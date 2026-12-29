# Drafts

> Started by FR 0056. Run /egon:specs to complete this spec with what was there before.

## Purpose

A person writes a feature request as a draft in their checkout, and a pull request brings it into
the queue. This capability is what becomes of the draft on that way: when it leaves the checkout,
where it is kept meanwhile, and how it comes back. It is for the person who writes feature
requests: their checkout stays clean, and no text of theirs is lost, whatever becomes of the pull
request.

## Requirements

### Requirement: A proposed draft leaves the checkout at once

When `egon ready` has opened the pull request, it takes each draft of it that this checkout's
commit does not have out of `draft/` and keeps it whole, byte for byte, in egon's state directory
of the checkout. The checkout then has no trace of it in `git status`. The output says nothing of
drafts put aside; it names the pull request, the FRs, and that a person merges it.

A draft that changed since `egon ready` read it, or that cannot be kept, stays in `draft/`, and
egon says so. Where no pull request is opened, nothing moves.

#### Scenario: Two drafts

- **WHEN** a person runs `egon ready 0004 0005` for two drafts that only the checkout has
- **THEN** the pull request is open, neither file is in `draft/`, `git status` is clean, and egon's
  state directory holds both byte for byte, their `## Review record` included

#### Scenario: Refused

- **WHEN** one of two drafts would not pass in `ready/`
- **THEN** both files are in `draft/` as before

#### Scenario: It cannot be kept

- **WHEN** the copy cannot be written
- **THEN** the draft stays in `draft/`, egon says so, and the pull request stays open

#### Scenario: Called again

- **WHEN** a person runs `egon ready 0004` while its pull request is open and its draft is aside
- **THEN** egon names the open pull request and changes nothing

### Requirement: The draft comes back when its pull request is closed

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

#### Scenario: Merged

- **WHEN** the pull request of FR 0004 is merged and a person runs `egon sync`
- **THEN** the copy is gone, no file is in `draft/`, and no line names the draft

#### Scenario: Closed

- **WHEN** the pull request is closed without a merge, with its branch deleted or not, and a person
  runs `egon sync`
- **THEN** the draft is back in `draft/` byte for byte, and one line says so

#### Scenario: Something lies there

- **WHEN** the pull request is closed and another file lies at the draft's path
- **THEN** that file is unchanged, the copy is still there, and egon names both

#### Scenario: Changed on GitHub

- **WHEN** a person changed the FR's text in the pull request and merged it
- **THEN** nothing is put into `draft/`, the copy is still there, and `egon sync` names its path

#### Scenario: GitHub cannot be reached

- **WHEN** a draft is aside, the base does not have its text and GitHub's API gives no answer
- **THEN** `egon sync` still follows the base, ends with exit 0, and says that the draft stays aside

### Requirement: A person gets a draft back on request

`egon ready --back <id>` puts the draft of that FR back into `draft/`, byte for byte, and says so.
While its pull request is open it names that pull request, and says that a change is not in it: to
propose the changed draft, close it and run `egon ready <id>` again. It changes nothing on GitHub.
From then on the draft is an ordinary file of the checkout; while it is unchanged, egon removes it
once its pull request was merged with the text egon proposed, also where the FR was changed on the
base after that merge, and does not put it aside before. Without a draft put aside for that ID, or
with a file at its path, the command is refused and names why.

When `egon ready` names an open pull request instead of opening one, it also names each of the
FRs it was called with whose file in `draft/` is not what that pull request carries, and says that
the change is not in it. This holds for each FR by itself, whether or not another FR of the same
pull request is aside.

#### Scenario: With an open pull request

- **WHEN** a person runs `egon ready --back 0004` while its pull request is open
- **THEN** the draft is in `draft/` byte for byte, the output has the pull request's link and says
  to close it first, and the pull request is unchanged

#### Scenario: Nothing aside

- **WHEN** a person runs `egon ready --back 0009` and no such draft is aside
- **THEN** the command is refused and says so

#### Scenario: Changed on the base after the merge

- **WHEN** a person brought the draft of FR 0004 back and left it unchanged, its pull request was
  merged by squash with exactly the text egon proposed, a later commit on the base changed the FR
  in `ready/`, and the person runs `egon sync`
- **THEN** the draft is gone from `draft/`, and neither `egon sync` nor `egon doctor` says that it
  waits or that the base does not have it, with the pull request's branch deleted or not

#### Scenario: One aside, one brought back and changed

- **WHEN** the pull request for FR 0004 and FR 0005 is open, the draft of 0004 is aside, a person
  brought that of 0005 back and changed it, and runs `egon ready 0004 0005`
- **THEN** egon names the open pull request, says that the file of FR 0005 is not what it carries,
  and changes nothing

### Requirement: A draft put aside still counts

`egon id` never gives an ID that a draft put aside has. `egon implement start <id>` for such an FR
is refused while it is not on the base in a folder it can be built from, and names the open pull
request and `egon ready --back <id>`. It is refused in the same way while the base has the FR only
in `blocked/` and this checkout has no changed text of it: a build never starts from the text that
the draft put aside corrects.

#### Scenario: The next ID

- **WHEN** the draft of FR 0056 is aside, its branch is deleted on GitHub, and 0055 is the highest
  ID elsewhere
- **THEN** `egon id` prints `0057`

#### Scenario: In conversation

- **WHEN** a person runs `egon implement start 0056` in that state
- **THEN** it is refused, reserves nothing, and names `egon ready --back 0056`

#### Scenario: A corrected FR that was blocked

- **WHEN** the base has FR 0004 in `blocked/`, a person moved it to `draft/` in the checkout,
  corrected it and ran `egon ready 0004`, and runs `egon implement start 0004` while that pull
  request is open
- **THEN** it is refused, reserves nothing, and names the open pull request and
  `egon ready --back 0004`

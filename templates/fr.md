---
id: "NNNN"
title: <what the FR delivers, in one line>
origin: owner
depends_on: []
touches:
  - <a folder/ or a file the change may touch>
new_dependencies: []
# build: { model: opus, effort: high }   # the build session's model and effort; /egon:new asks for both; without it, sessions.build of the profile
---

## Goal

<What is true afterwards, and for whom. One or two sentences a reader can check.>

## Context

<Why now, what exists already that this builds on, and where it lives. Facts with their source
(a file, an ADR, a page); no instruction to the build session that the requirements do not
carry. Name with their paths the part of the project's goal this FR serves, the ADRs it keeps
to and the FRs it builds on or must not undo: the build session reads them for the whole
picture.>

## Scope

- <What belongs in: the parts of the change, each one a reviewer can find in the diff.>

## Out of scope

- <What does not belong in, and where it goes instead (a later FR, a person's task).>

## Approach

<Optional: delete the section when there is nothing to say. The approach this FR was written
for, and what it rules out with why. It binds: the build session keeps to it, and the review
checks the diff against it. A decision beyond this FR is an ADR, not an approach.>

## Requirements

### R1: <a name for one behaviour, unique in this FR>

Spec: none

<The line above says what this requirement does to the specs of what the system does today:
'Spec: <capability>, new' for a capability that has no spec yet, 'added', 'changed' or 'removed'
for a requirement of one that has, or 'Spec: none' for what is no behaviour of the system.
A spec the FR starts ('new', or 'added' where there is none yet) gets its purpose from a
section '## New specs' before '## Requirements': '### <capability>', and below it what the capability
is for and for whom, about the capability and not about this change.
A statement about the result that someone who was not in the conversation can decide true or
false from the FR and the result alone. A requirement no command can test has no scenarios and
says here how the review decides it.>

#### R1.1: <a name for one case>

- **WHEN** <the situation or the input>
- **THEN** <the result one can observe; the build session writes this test first>

## Stop conditions

- <Where the build session asks instead of guessing, beyond the general stop conditions; or
  "None beyond the general ones.">

## Owner checklist

<What a person does by hand before or after the merge, each with "Before the merge:" or "After
the merge:"; or "None.". With a checklist, a person merges the FR, with merge: auto too.>

## Review record

<Decisions of the conversation worth keeping: alternatives weighed, defaults accepted, what was
split off. egon ready removes this section; in ready/ the FR alone is the measure.>

# Unexpected end

> Started by FR 0058. Run /egon:specs to complete this spec with what was there before.

## Purpose

A run can meet an error none of its steps expected: a file it cannot read, a command of git that
fails, a state nobody foresaw. This capability is what happens then, for the person who owns the
work: they hear it, the run state keeps it, a run that is started again by itself does not
repeat it without end, and an FR the error keeps coming back on waits for them.

## Requirements

### Requirement: The same unexpected end three times makes its FR Failed

A run that ends with an unexpected error while it works on an FR counts how often in a row it
ended so: with the same message on the same FR, and without a run in between that got as far as
waiting for work or ended in another way. At the third such end the FR is made Failed with that
message, a notice of the kind `failed` for the FR goes out whatever was said before, and its
next step names `egon resume <id>`, for an autonomous project `egon host do resume <id>`. The
next start then waits for the person as for every Failed FR, and an autonomous run stays alive
while it waits. After `egon resume <id>` the count starts at zero. An unexpected end without an
FR is not counted. This holds attended and autonomous.

#### Scenario: The third end

- **WHEN** an autonomous run ends for the third time in a row with the same unexpected error
  while it works on FR 0001
- **THEN** the run state of FR 0001 says `failed` with that error as its message
- **AND** a notice of the kind `failed` for FR 0001 is sent whose next step names
  `egon host do resume 0001`

#### Scenario: The start after it

- **WHEN** the run is started again after R4.1
- **THEN** it does not reach the step that failed, sends the notice `waiting` for the Failed FR
  0001, and does not end by itself

#### Scenario: The first and the second end

- **WHEN** a run ends for the first or the second time with an unexpected error on FR 0001
- **THEN** FR 0001 is not Failed, and the next start works on it again

#### Scenario: Another error in between

- **WHEN** a run ends twice with one unexpected error on FR 0001 and then once with another
- **THEN** FR 0001 is not Failed

#### Scenario: After a resume

- **WHEN** FR 0001 was made Failed by R4.1, a person ran `egon resume 0001`, and the next run
  ends with the same unexpected error on FR 0001
- **THEN** FR 0001 is not Failed: this end counts as the first

#### Scenario: No FR

- **WHEN** a run ends three times in a row with the same unexpected error while it works on no
  FR
- **THEN** no FR is made Failed, and the fourth start runs as the first did

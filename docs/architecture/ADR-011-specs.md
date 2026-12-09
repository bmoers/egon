# ADR-011: Specs: what the system does today

**Status:** Accepted (Boris, 2026-12-08); built in three steps: §2.2 without the line `Spec:`,
§2.3, §2.4 and §2.7 first; then §2.1, the line `Spec:`, §2.5 and §2.8, with `new`, the index and
the rule for naming a capability; then §2.6 and §2.9, with `egon specs` (Boris, 2026-12-08).
Changed on 2026-12-09 (Boris): a new spec's purpose comes from the FR's `## New specs` (§2.2),
or is OpenSpec's placeholder, never the FR's goal (§2.5)\
**Date:** 2026-12-08\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon, every project\
**Origin:** a comparison with OpenSpec after a developer who works with it read egon.works
(2026-12-08); a client project with over a hundred FRs written before egon

## 1. Context

- An FR describes a change. What the system does today is in no one place: it is spread over
  the code, its tests and every FR in `done/`. Whoever wants to know it (a product owner,
  someone new to the team) reads all of them, and so does `/egon:new` before it writes an FR
  (ADR-003 §2.3).
- OpenSpec (its documentation, `Fission-AI/OpenSpec`, read 2026-12-08) keeps both apart.
  `openspec/specs/<capability>/spec.md` says how the system behaves now, as requirements with
  scenarios (`### Requirement:`, `#### Scenario:` with **WHEN** and **THEN**). A change in
  `openspec/changes/<name>/` carries `proposal.md`, an optional `design.md`, `tasks.md` and
  delta specs (requirements added, modified, removed); archiving merges the deltas into the
  specs and moves the change to `changes/archive/`. A developer applies a change with an agent
  in a chat.
- An FR has two lists that say much the same, `## Acceptance requirements` (1..N) and
  `## Test requirements` (T1..Tn), and its last acceptance requirement is the same in every FR:
  the PR description maps every requirement to its evidence.
- The decisions of the conversation are in `## Review record`, which `egon ready` removes: the
  approach an FR was written for is gone once it is in `ready/`. Decisions for the whole
  project are ADRs.
- egon leaves the how to the build session on purpose: it reads the code before it decides,
  and the tests it writes first are the measure (ADR-004).
- Projects that come to egon late have their requirements elsewhere: a client project has over
  a hundred FRs written before egon, in a format of their own, that together describe the
  whole system.

## 2. Decision

### 2.1 Specs in the repository

- One file per capability, `docs/specs/<capability>/spec.md`: what the capability is for and
  what it does, as requirements with scenarios. `paths.specs` in the profile, default
  `docs/specs`, `off` for a project without specs. A capability is named in kebab-case; with
  `areas` (ADR-003 §2.3) the first level is the area, `<specs>/<area>/<capability>/spec.md`.
- Layout and format are OpenSpec's, so a project that keeps OpenSpec's specs sets
  `paths.specs: openspec/specs` (2.8).
- The folder of the specs keeps an empty `.gitkeep`, and with `areas` each area's folder in it,
  as the folders for FRs do (ADR-003 §2.1; Boris, 2026-12-08): it is there before the first FR
  writes a spec. `/egon:setup` creates them; `egon doctor` names one that is missing.
- **Naming a capability** (Boris, 2026-12-08, after OpenSpec's guidance): for a lasting
  behaviour of the system (`user-auth`), not for the work of one FR (`add-login-endpoint`); a
  boundary that can take related requirements as the system grows, never a catch-all; specs
  that belong together group in a folder by domain (`identity/user-auth`), as the project
  already does. Before a new capability, `/egon:new` names the closest existing ones from the
  index and takes one where it fits: the specs must not fragment, since people read them.
- **The index** `<specs>/README.md` lists every capability with the first paragraph of its
  purpose (a purpose still the placeholder of 2.5 as not written yet), those in a folder under
  its name, and marks a spec that is not complete yet. The
  core writes it in `finalize` whenever an FR changes a spec, and with `egon specs` (2.6), from
  the specs themselves; a
  person changes the specs, never the index. It is where a person starts reading, and where
  `/egon:new` looks before it names a capability.
- A spec says what the system does, for someone who does not read the code: no file names, no
  functions, no how. The how is in the code and the ADRs.
- Headings and keywords stay English, because the core reads them (`## Purpose`,
  `## Requirements`, `### Requirement:`, `#### Scenario:`, `WHEN`, `THEN`, `AND`); the text is
  in `language` (ADR-003). A requirement's name is unique within its capability.

```markdown
# Rate limiting

## Purpose

What the capability is for, in a few sentences.

## Requirements

### Requirement: Limit per client

The API refuses more than 100 requests per minute from one client.

#### Scenario: Over the limit

- **WHEN** a client sends its 101st request within one minute
- **THEN** the API answers 429 with `Retry-After`
```

### 2.2 The FR's requirements take the form of the spec

`## Requirements` replaces `## Acceptance requirements` and `## Test requirements`:

```markdown
## Requirements

### R1: Limit per client

Spec: rate-limiting, added

The API refuses more than 100 requests per minute from one client.

#### R1.1: Over the limit

- **WHEN** a client sends its 101st request within one minute
- **THEN** the API answers 429 with `Retry-After`
```

- Requirements are numbered `R1`..`Rn`, their scenarios `R<n>.<m>`. Tests, the PR's evidence
  and the review refer to these numbers.
- The line `Spec:` names the capability, as its path below `paths.specs`, and what the FR does
  to the requirement:
  - `new`: the capability has no spec and no behaviour yet; the core starts its spec,
    complete. Every requirement of a new capability in the FR says `new`.
  - `added`: the capability gains it; it has none of that name yet. A capability without a
    spec whose behaviour exists already takes `added`, and its spec starts with the line of
    2.6.
  - `changed`: it replaces the requirement of that name, scenarios included.
  - `removed`: it deletes the requirement of that name; the text says why, and scenarios, if
    any, show that the behaviour is gone.
  - `none` instead of a capability: a requirement that is no behaviour of the system (the
    wording of a page, a CI job, a document); it lands in no spec.
  - With `paths.specs: off` there is no `Spec:` line; while it is on, every requirement of
    an FR still to be built has one. With `areas`, a capability's first segment is an area.
- **`## New specs`**, optional, before `## Requirements`: the purpose of each spec the FR
  starts, a capability it names `new`, or `added` where there is no spec yet (Boris,
  2026-12-09). The core writes it into the spec word for word (2.5):

  ```markdown
  ## New specs

  ### text/word-count

  Counting the words of a text, for anyone who shows or limits how long a text is.
  ```

  A purpose is about the capability, not about the FR's change: the FR's goal is the change's,
  and one FR can start several specs. It is prose, without headings. OpenSpec does the same
  since its change #1431: a delta spec that introduces a capability may open with a
  `## Purpose`, which `openspec archive` takes instead of its placeholder.
- **Every scenario is a test** the build session writes first, in the commit of type `test`
  (ADR-004 §2.4); scenarios take the place of T1..Tn. A requirement whose result no command can
  test has no scenarios and says in its text how the review decides it.
- The mapping of every requirement and scenario to its evidence in the PR description is
  egon's rule (ADR-004), no longer a requirement in each FR.
- `egon validate` checks the numbers, the `Spec:` line and the names, and for FRs in `draft/`
  and `ready/` checks them against the specs on `origin/<base>` together with what the FRs in
  `depends_on` add, as it does `touches` (ADR-003): `added` only for a name the capability does
  not have, `changed` and `removed` only for one it has, `new` only for a capability without
  a spec. It refuses a `touches` entry that covers a spec the FR's lines `Spec:` name: the core
  writes that one. A capability in `## New specs` needs a line `Spec:` that says `new` or
  `added` for it, and no spec on the base or from `depends_on`: a spec that exists keeps its
  purpose. A spec the FR starts without one is no problem: the core writes the placeholder.

### 2.3 `## Approach`

An optional section after `## Out of scope`: the approach the FR was written for, and what it
rules out with why. It binds: the build session keeps to it, and the review checks the diff
against it; a deviation is a finding `fix` (ADR-004 §2.6). Unlike `## Review record`, it stays
from `ready/` on.

- What holds beyond this FR belongs in an ADR. An approach against an accepted ADR is not
  settled by an FR; `/egon:new` says so, as it does today.
- The section is not called "Design": `design` is the front matter of UI work (ADR-007).

### 2.4 No tasks

An FR has no task list. The build session reads the code before it decides how; a plan written
before is a guess, and a binding step that proves wrong would stop the FR (stop condition 2). An
FR that needs an order is several FRs with `depends_on`. Whoever wants to see the plan reads it
in the PR description: the build session reports it in its structured output, and the core puts
it there. It binds no one.

### 2.5 The spec follows the FR

- **The core** applies the FR's requirements to the specs in `finalize`, in the commit that
  moves the FR to `done/` (ADR-004 §2.4): `added` appends the requirement with its scenarios,
  `changed` replaces it, `removed` deletes it. The text is taken as it stands in the FR, without
  the numbers and the `Spec:` line; nothing is reworded, so a test can check it. A capability
  without a spec gets a new file whose purpose is the one the FR gives in `## New specs`, or
  else OpenSpec's placeholder with the FR in place of the change:
  `TBD - created by FR 0042. Update Purpose after merge.` A spec that exists keeps its purpose,
  whatever the FR gives. A spec that loses its last requirement is removed. Then the index
  (2.1).
- **Not the FR's goal** (Boris, 2026-12-09): at first, a new spec's purpose was the FR's goal. In the first live run in the sandbox (2026-12-08), one FR started two specs, and both,
  and the index, carried one sentence about both. A purpose that opens with `TBD` or `TODO` is
  not written yet, as OpenSpec reads it (`openspec validate` warns about it): the index says so,
  `egon doctor` counts such specs, and `/egon:specs` writes the purpose with the person.
- Always from the specs of the base, never from the branch: a second `finalize`, after a fix
  round or a catch-up, writes the same specs and applies nothing twice. It computes them before
  it changes anything, so a requirement that no longer fits stops the FR (condition 2) with
  the worktree as it was.
- No model takes part in it, so there is no setting for a model or an effort. What a spec
  says is decided where its requirements are written, in `/egon:new` with a person, and the
  build and review sessions hold them against the code.
- The review runs on that commit and sees code, tests and the spec's change together.
- The build session changes a spec only where `touches` names it, for example in an FR that
  corrects a spec's wording; another spec is outside `touches` (stop condition 6). The specs
  the FR's lines `Spec:` name and the index are the core's: the scope check allows them, and
  whatever a session wrote there, `finalize` writes them anew, so its change is gone.
- `docs/specs/` is not under CODEOWNERS by default (Boris, 2026-12-08): every FR's pull
  request changes a spec, so a code owner there would make every FR wait for a person,
  `merge: auto` included. A project that wants a person to look at every change of a spec adds
  the path to its CODEOWNERS, and egon waits for the approval as for any guarded path
  (ADR-006). egon has no setting of its own for it.
- When the FR catches up with a base whose specs changed (ADR-004 §2.7), the core applies the
  requirements again on the new base instead of resolving a conflict in the spec. A conflict
  only in the specs it writes it settles itself, with the base's side, and needs no session;
  in a conflict round with other files, the session takes the base's side of them. If the
  requirement a `changed` or `removed` names is gone by then, the FR stops with condition 2.
  A clean review carries over a catch-up that changed only FR files and specs.
- `egon doctor` names a spec on the base the core cannot read; an FR that names it stops in
  `finalize` until a person corrects it.

### 2.6 Specs for a project that has none

- In a project without specs, a capability's spec starts with the first FR that names it and
  holds only what FRs added since. The core says so in a quote below the title of a spec it
  starts, `> Started by FR 0042. Run /egon:specs to complete this spec with what was there
  before.`, until a person confirms the spec complete and removes the line. A quote, because
  it calls on the reader and is no statement about the system (Boris, 2026-12-08, after the
  first live run: the plain line of v0.23.0 read as if it described `/egon:specs`); the core
  still reads that plain line.
- **`/egon:specs`**, which `/egon:setup` offers, writes the specs with a person, attended, like
  `/egon:new`:
  - It proposes the capabilities from the project's structure and documents, and works
    through them one capability or area at a time.
  - Its sources, in this order: the requirement documents the project already has (FRs
    written before egon, in any format, the later over the earlier), the ADRs and the docs,
    then the code and its tests, which say what is built. Where the earlier requirements are,
    it asks the person each time; no setting keeps it (Boris, 2026-12-08).
  - It writes only what the code does today. A requirement nothing builds yet is no spec; it
    names it to the person as a candidate for an FR.
  - Where the sources disagree (an old FR says one thing, the code does another, a later FR
    changed it), it asks the person, one question at a time with its recommendation, and never
    decides itself.
  - Each capability or area is a pull request a person merges, never egon (as with
    `egon ready`). A project with a hundred FRs gets several small pull requests, so that
    someone can still review them.
  - **`egon specs <capability or area>`** opens it (Boris, 2026-12-08): the specs below that
    folder that differ from the base, checked as the core reads specs, and the index. It removes
    no spec, and refuses a spec whose version in the checkout's commit is not the base's (an FR
    may have changed it since). It names the FRs on the base whose lines `Spec:` would no longer
    fit the new specs, without refusing: the person decides which goes first, and an FR that
    comes second catches up or stops with condition 2 (2.5). The specs stay in the checkout
    until the pull request is merged; then egon puts back the committed version, so that
    `git pull` brings the merged one, as it removes a draft `egon ready` moved (ADR-003 §2.3).
    Git refuses to overwrite a local change, even one equal to what it brings. Run again while
    the pull request is open, it brings it up to date on its own branch, never with a force
    push: the base merged in, the later changes of the checkout, the index written anew. Two
    pull requests that change the index, of specs or of FRs, conflict there once the first is
    merged, and the index is the core's to write; a conflict in a spec is the person's.
  - It writes nothing but specs: no FR, no code.
  - It recommends the person's strongest model at the start, since every later FR is written
    against the specs; the person's session decides.
- Specs generated from the code alone, without a person, are not offered: they would describe
  the code's bugs as intended, and nobody would have checked them.

### 2.7 Transition

- FRs in the earlier form (`## Acceptance requirements`, `## Test requirements`) stay valid:
  `egon validate` takes both forms, egon builds them as before, and they change no spec.
  `/egon:new` writes the new form from the release that brings it.
- `done/` stays byte for byte as it is (ADR-003).

### 2.8 OpenSpec

- egon writes specs in OpenSpec's layout and format; with `paths.specs: openspec/specs` a
  project keeps OpenSpec's specs as its own.
- egon does not read `openspec/changes/`: the FR is the change. A change there and an FR for
  it would be the same change twice.
- Not checked: whether `openspec validate` accepts the specs egon writes.

### 2.9 The specs come first when reading

`/egon:new` and the build session learn what the system does from the specs first (Boris,
2026-12-08). Where a capability's spec is complete (no line "Started by FR …"), they read it
instead of every FR in `done/` that built the capability: it is shorter and holds nothing a
later FR replaced. The FRs in `done/` stay open to them where the why of something matters;
nothing forbids reading them.

### 2.10 ADR, spec and FR: which holds what

| Document | Answers                                                  | Outdated when                     | Changed by                                   |
| -------- | -------------------------------------------------------- | --------------------------------- | -------------------------------------------- |
| ADR      | why the system is built this way, and what was ruled out | a new decision replaces it        | a person                                     |
| Spec     | what the system does today, without the how or the why   | the code does something else      | the core from an FR, a person, `/egon:specs` |
| FR       | what changes now, and how to tell it is done             | never: once merged, it is history | a person up to `ready/`, then only the core  |

- **Rule of thumb:** text that can contradict the code is spec; text that only a new decision
  can make outdated is ADR.
- A decision not built yet is an ADR, never a spec: a spec describes only what is built. Once
  the FRs that build a decision are merged, its behaviour is in the specs, and the ADR keeps
  the why. This ADR is an example: what it decides lands in egon's own specs with the FRs that
  build it.

## 3. Alternatives

- **No specs, the FRs in `done/` as the record:** the state so far; whoever wants to know what
  the system does reads every FR.
- **The build session writes the spec in its own words:** the spec would drift from the FR, and
  the review would judge wording. The core's copy of the FR's requirements is checked by a
  test.
- **A session or a pull request of its own after the merge updates the specs:** a second pull
  request per FR, and the spec trails the code.
- **Tasks in the FR, like OpenSpec's `tasks.md`:** 2.4.
- **A section `## Design`:** the name is ADR-007's.
- **Specs generated from the code when egon is installed, without a person:** 2.6.
- **OpenSpec's changes as a second FR format:** egon would follow a format it does not own,
  against its maintenance budget; not now.

## 4. Consequences

- ADR-003: `docs/specs/` in the storage table, `paths.specs` in the profile; the FR's sections
  with `## Requirements` instead of acceptance and test requirements and with `## Approach`;
  the template; `egon validate` for both forms; a template for a spec (`templates/spec.md`).
- ADR-004: tests first from the scenarios; the evidence per requirement and scenario as
  egon's rule; `finalize` applies the requirements to the specs; the review checks the
  approach; the build session's plan in the PR description.
- ADR-005: stop condition 2 also when a requirement a `changed` or `removed` names is gone from
  the base.
- Skills: `new` reads the specs first, writes requirements with scenarios and the `Spec:` line,
  proposes the capability from the specs and asks for the approach; `build` reads the specs
  first, writes the scenarios as tests and keeps to the approach; `review` checks both; `setup`
  offers `/egon:specs`; `specs` is new.
- Core: `validate`, `finalize`, the scope check of specs, `doctor` for specs the core cannot
  read and for specs not complete yet, `egon specs`.

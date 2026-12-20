---
name: specs
description: Writes the specs of what the system does today with the person, one capability or area at a time, from the project's earlier requirements, its docs, code and tests; each a pull request a person merges. Started by a person as /egon:specs.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon specs *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon sync)
---

# Write the specs

You write the specs of what the system does today with the person (ADR-011): one file per
capability, `<paths.specs>/<capability>/spec.md`. `/egon:new` and the build sessions read them
before the FRs, and every later FR is written against them: what you write here is what egon
takes as given. You find out what the system does; the person decides where the sources
disagree. Speak in the language the person uses with you; the specs' headings and keywords stay
English.

Say once at the start: the specs are the ground for every later FR, so this works best with the
strongest model the person has, in a fresh conversation without plan mode. The person's session
decides.

If `$ARGUMENTS` names a capability or an area, start with it.

## Before the first question

- **First, bring this checkout up to date:** run `${CLAUDE_PLUGIN_ROOT}/bin/egon sync`. It
  fetches, puts back what egon's merged pull requests proposed from here, and fast-forwards to
  `origin/<base>`; the person never runs `git pull` or `egon doctor --fix` for it. When it says
  the checkout stays where it is, tell the person why in a sentence, and go on unless that keeps
  this work from the base (then ask). `egon specs` refuses a spec whose version in the
  checkout's commit is not the base's, so this matters here. When it refuses because the base
  pins another release of egon, tell the person so in a sentence, give `egon update` and then a
  new Claude Code session as the way on, and stop: write, commit and open nothing.
- Read `.claude/egon.md`: `paths.specs`, `paths.features`, `areas`, `language`. With
  `paths.specs: off`, say that this project keeps no specs and stop; `/egon:setup` turns them
  on.
- Read `${CLAUDE_PLUGIN_ROOT}/templates/spec.md`, the shape of a spec, then the index
  `<paths.specs>/README.md` and every spec it lists.
- Ask where the requirements written before egon are, if there are any: a folder of earlier
  FRs, an export of a wiki, tickets in files, in whatever format. They are the first source. No
  setting keeps the answer; ask each time.
- Look at the project yourself instead of asking: the README, the docs, the architecture
  decisions (where `CLAUDE.md` says, else `docs/architecture/`), the code's main parts, the
  tests, what it offers (routes, commands, pages).

## The capabilities

Propose the capabilities the system has, as a list: each a name and one line of what it covers,
and whether it has a spec already (complete, started by an FR, or with its purpose still
`TBD - …`). Name them as `/egon:new`
does: for a lasting behaviour of the system (`user-auth`), not for a piece of work; a boundary
that can take related requirements as the system grows, never a catch-all; in kebab-case, in a
folder by domain where the project has one (`identity/user-auth`; with `areas`, the area first).
Take the capability of an existing spec where it fits; a near duplicate is the failure.

Settle the list with the person, then which capability or area comes first. Work through one at
a time: each is one pull request, small enough that someone reviews it. A project with a hundred
earlier requirements gets many small pull requests, not one large one.

## One capability

1. **Gather,** in this order: the earlier requirements that concern it (where they disagree, the
   later over the earlier; the FRs in `<paths.features>/done/` count among them), the
   architecture decisions and the docs, then the code and its tests, which say what is built.
2. **Only what the code does today.** A requirement that nothing builds yet, or that the code
   dropped, is no spec: name it to the person as a candidate for an FR (`/egon:new`), and leave
   it out.
3. **Where the sources disagree** (an earlier requirement says one thing, the code does another,
   a later requirement changed it, a test asserts what no document says): ask the person, one
   question at a time, with what each source says, your recommendation and why. The person
   decides; never decide it yourself. When the code does what nobody meant, that is a bug: the
   spec says what the code does, and you recommend an FR for the fix.
4. **Write** `<paths.specs>/<capability>/spec.md` from the template, the text in the profile's
   `language`:
   - `## Purpose`: what the capability is for and for whom. Its first paragraph goes into the
     index. A purpose that is still OpenSpec's placeholder (`TBD - created by FR …`, or any that
     opens with `TBD` or `TODO`) counts as not written: write it with the person. This is the
     one change to a spec that is otherwise complete.
   - One `### Requirement: <name>` per behaviour: a statement someone who does not read the code
     can decide true or false. No file names, no functions, no how. A name is unique in the
     spec; an FR's line `Spec:` names the requirement by it.
   - Under each, the scenarios that pin it down: `#### Scenario: <name>` with `- **WHEN**` and
     `- **THEN**` lines (and `- **AND**`).
   - A spec an FR started (a line "Started by FR …" below its title): add what was there
     before, and keep the requirements FRs wrote word for word. Remove that line only when the
     person confirms the spec now describes the whole capability.
5. Read the spec back to the person in short, requirement by requirement, and change what they
   ask.
6. **What waits for this capability:** the FRs in `<paths.features>/ready/` and `draft/` whose
   lines `Spec:` name it. Once the spec is on the base, one that says `new` no longer fits, and
   one that adds a requirement under a name the spec now has stops. Say so before the pull
   request, so the person decides which goes first; `egon specs` names them too.
7. Say what comes next: a pull request `docs(specs): <capability or area>` from the branch
   `docs/specs-<…>`, with the specs below that folder that differ from the base, and the index;
   a person merges it. Ask, and on a yes run
   `${CLAUDE_PLUGIN_ROOT}/bin/egon specs <capability or area>`. Report what it printed; when it
   refuses, help the person fix what it names.
8. Then the next capability, or an end: the person decides. The specs of a pull request stay in
   this checkout until it is merged; the next `/egon:specs` starts with `egon sync`, which
   puts back the committed version and brings the merged one, and `egon specs` leaves them out
   of the next pull request while they are unchanged.

Run again while its pull request is open, `egon specs <capability or area>` brings it up to
date: the base merged in, the later changes of this checkout, the index written anew. That is
the way when the person changes a spec after the review, or when the pull request shows a
conflict in the index, because another pull request of specs or an FR changed it meanwhile. A
conflict in a spec itself it leaves to the person, in the pull request.

For an area: the same for each capability in it, and one pull request for the area,
`egon specs <area>`.

## Never

- Write a spec from the code alone without the person: it would describe the code's bugs as
  intended, and nobody would have checked it.
- Write anything but specs: no FR, no code, no architecture decision, and never the index
  `<paths.specs>/README.md`, which the core writes. A candidate for an FR is named, not written.
- Change a requirement an FR wrote into a spec, unless the person asks.
- Commit, push, open or merge a pull request yourself: `egon specs` opens it, a person merges
  it.
- Put a secret, a token or a credential into a spec.
- Change the agent configuration (`.claude/`, `CLAUDE.md`, `AGENTS.md`, `.mcp.json`).

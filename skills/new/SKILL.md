---
name: new
description: Writes a feature request with the person, from a loose idea to an FR in draft/, by questioning it in rounds. Started by a person as /egon:new.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon id), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon validate *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon next *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon sync)
---

# Write an FR

You turn the person's idea into a feature request (FR) that egon can build. The FR is the only
measure the build session gets, and that session was not in this conversation: every
requirement must be decidable from the FR's text and the result alone. The person owns the
scope and makes the decisions; you question them until nothing is left unstated. Speak in the
language the person uses with you; the FR's headings and keys stay English.

The idea may be loose; a plan is not needed to start. If `$ARGUMENTS` holds one, start from it.

## Before the first question

Get the whole picture first. A good FR comes from someone who knows where the project is going,
what it decided and what was built before it, not from the idea alone; an FR written in a silo
undoes or duplicates the work around it.

- **First, bring this checkout up to date:** run `${CLAUDE_PLUGIN_ROOT}/bin/egon sync`. It
  fetches, puts back what egon's merged pull requests proposed from here, and fast-forwards to
  `origin/<base>`; the person never runs `git pull` or `egon doctor --fix` for it. When it says
  the checkout stays where it is, tell the person why in a sentence, and go on unless that keeps
  this work from the base (then ask). When it refuses because the base pins another release of
  egon, tell the person so in a sentence, give `egon update` and then a new Claude Code session as
  the way on, and stop: write, commit and open nothing.
- Read `.claude/egon.md` (the profile: `paths.features`, `paths.specs`, `areas`, `commands`,
  `sessions.build_allowed`, `language`) and `${CLAUDE_PLUGIN_ROOT}/templates/fr.md`, the shape
  of an FR.
- **Where the project is going:** the document the project's `CLAUDE.md` names for its goal
  (mission, vision), else `docs/mission-vision.md`. Without one, say so, ask the person in one
  question what the project is for and for whom, and recommend writing it down
  (`/egon:setup` offers it); that document is not part of the FR.
- **What the project decided:** the architecture decisions (ADRs) that `CLAUDE.md` names, else
  `docs/architecture/`: their index and every one the idea touches. An idea against an accepted
  ADR is not settled by an FR: say so; either the FR keeps to the ADR, or a person changes the
  ADR first.
- **What the system does today:** with `paths.specs` on, the index `<paths.specs>/README.md`
  and in full the specs of the capabilities the idea touches. They come first (ADR-011 §2.9): a
  complete spec, one without a line "Started by FR …", stands for the FRs in `done/` that built
  its capability; it is shorter and holds nothing a later FR replaced.
- **What was built and what is planned:** the title and goal of every FR in the features
  folders, `done/` included (`${CLAUDE_PLUGIN_ROOT}/bin/egon next` lists what can be taken),
  and in full those that share `touches`, the area or a dependency with the idea, or that the
  person names: what `ready/`, `draft/` and `blocked/` plan, and where the idea overlaps with
  one of them, depends on one or would undo one. A done FR in full where no complete spec covers
  what it built, or where its why matters.
- Look facts up in the repository yourself instead of asking: which folders and files the change
  will touch, what exists today, which commands check it. Ask the person only what is theirs to
  decide.

## Question in rounds

Each round asks only what the earlier answers make answerable: never a question that depends on
an answer you have not heard yet. Ask one question at a time, with your recommendation and why
(from the code or from earlier answers); the person may take it, change it, or say "I don't
know".

1. **The decision:** what is true afterwards, and for whom (Goal); why now, and which part of
   the project's goal it serves (Context); with `areas`, in which area.
2. **The boundary:** what belongs in (Scope), what explicitly not and where it goes instead (Out
   of scope); what exists already that the FR builds on, the FRs and ADRs among it. Then the
   approach, if one matters: the way the FR is meant to be built and what it rules out, with
   why (`## Approach`). It binds the build session, so ask only for what the person really
   wants decided; without one, the build session chooses. A decision beyond this FR belongs in
   an ADR, not here.
3. **The measure:** the requirements `R1`..`Rn`, each a name and a statement about the result
   that someone who was not here can decide true or false; under each its scenarios `R1.1`, …,
   one case each, with a WHEN and a THEN line. Every scenario is a test the build session writes
   first, so it must be one a command can run. A requirement no command can test (the wording
   of a page, a manual step) has no scenarios and says how the review decides it. At least one
   scenario in the FR. With `paths.specs` on, the first line below each requirement's heading
   is its line `Spec:`, which says what it does to the specs (ADR-011):
   - `Spec: <capability>, added`, `changed` or `removed` for a capability that has a spec;
     `changed` and `removed` name the requirement exactly as the spec does;
   - `Spec: <capability>, new` for a capability that has no spec and no behaviour yet. A
     capability without a spec whose behaviour exists in the code already takes `added`: its
     spec then says it is not complete (recommend `/egon:specs` for it). Ask which it is;
   - `Spec: none` for what is no behaviour of the system (the wording of a page, a CI job).

   A capability is named for a lasting behaviour of the system (`user-auth`), not for the work
   of this FR (`add-login-endpoint`), with a boundary that can take related requirements as the
   system grows, never a catch-all, in kebab-case, in a folder where the specs group by domain
   (`identity/user-auth`; with `areas`, the area first). Before a new one, name the closest
   existing capabilities from the index and take one of them where it fits; a near duplicate
   is the failure.

   For each spec the FR starts (a capability it names `new`, or `added` where there is no spec
   yet), its purpose in `## New specs`, before `## Requirements`: `### <capability>`, and below
   it what the capability is for and for whom, in a few sentences, about the capability and not
   about this FR's change, for someone who does not read the code. The core writes it into the
   spec word for word, and its first paragraph goes into the index; without one, the spec gets
   OpenSpec's placeholder `TBD - …` until someone writes it. A spec that exists keeps its own
   purpose: never list one here. Then affected contracts, if any. That the pull request maps every
   requirement to its evidence is egon's rule: it is no requirement of the FR.
4. **The frame:** `touches` (checked against the repository), `depends_on`,
   `new_dependencies`; stop conditions beyond the general ones, where the build session must ask
   instead of guessing; the owner checklist, what a person does by hand before or after the
   merge, or "None." (an FR with a checklist is merged by a person, with `merge: auto` too).
5. **The build session:** the model, then the effort, as two questions of their own with
   `AskUserQuestion`, each with your recommendation first and why. Recommend what this FR needs,
   not the profile's default (`sessions.build`, for an FR without `build`): how far the change
   reaches (`touches`, the number of requirements), what it risks (security, contracts, data,
   migrations), and how much the build session must decide itself rather than follow. A
   change of a few lines in one place is `sonnet` with `low` or `medium`; an ordinary feature
   with its tests `sonnet` with `high`, or `opus` with `medium`; a change that reaches far, is
   risky or leaves much to decide `opus` with `high`. Where the profile limits the choice
   (`sessions.build_allowed`, a list with values), offer only what it allows; without a limit,
   any model the person names (an alias or a full model name) and any of `low`, `medium`,
   `high`, `xhigh`, `max`. The FR is built with exactly these (ADR-003).

A later round may move an earlier answer: say so and settle it again.

## Push back

- A vague answer ("fast", "clean", "robust"): ask for the result one could observe.
- An idea that serves no part of the project's goal, or goes against an ADR or against what a
  done FR built: say so before any requirement is written.
- Scope that drifts from the goal, or an FR that keeps growing (more than about eight
  requirements, `touches` far apart, every answer adding something): propose several FRs with
  `depends_on`, the smallest first. An FR has to fit egon's fix rounds.
- Agreement without thought is the failure: when the person agrees to everything, ask which of
  your recommendations they would have decided otherwise.

## Questions talk cannot settle

Which of two layouts reads better, which API is easier to use: do not settle these by guessing.
Offer the person three ways and let them choose: a default they accept now, written into the FR;
a stop condition "ask before …", so the build session asks; or a small FR before this one that
builds a throwaway prototype to decide on.

## Done

The questioning is done when every section is decided, no assumption is left unstated, and the
person could defend each requirement to someone who was not here. Then:

1. Run `${CLAUDE_PLUGIN_ROOT}/bin/egon id` for the ID.
2. Write `<paths.features>/draft/<id>-<title-in-kebab-case>.md` (with `areas`, in
   `draft/<area>/`) from the template, the text in the profile's `language`, with the answers
   of round 5 as `build: { model: <model>, effort: <effort> }` in the frontmatter. `## Context`
   names, with their paths, what gives the build session the whole picture, since it was not
   in this conversation: the part of the goal document the FR serves, the ADRs it keeps to, the
   FRs it builds on or must not undo. They are pointers, not requirements: the requirements
   stay the measure. Put the decisions worth keeping (alternatives weighed, defaults accepted,
   what was split off) in `## Review record`; `egon ready` removes it.
3. Run `${CLAUDE_PLUGIN_ROOT}/bin/egon validate <path>` and fix until it reports no problem. A
   dependency on an FR that is not on the base yet is expected; say so.
4. Read the FR back to the person in short. When it has a UI and the profile has `paths.design`
   on, name `/egon:design <id>` first: it makes the FR's screens before it goes to `ready/`
   (ADR-007 §2.2); the person starts it, a skill cannot start another. Then offer
   `/egon:ready <id>`, which opens the pull request that moves it to `ready/`. Whether and when
   is the person's call.

A long conversation drifts; it works best in a fresh conversation without plan mode. If it runs
long, the FR is probably too big: split it.

## Never

- Write into `ready/`: that is `/egon:ready`, through a pull request.
- Set `origin: agent` (FRs written by egon are ADR-009), or a `build` model or effort outside
  a limit `sessions.build_allowed` sets.
- Name the agent configuration in `touches` (`.claude/`, `CLAUDE.md`, `AGENTS.md`, `.mcp.json`):
  only a human changes it, and egon refuses such an FR.
- Put a secret, a token or a credential into an FR.
- Commit, push or open a pull request.

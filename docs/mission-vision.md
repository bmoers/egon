# egon

## Mission & Vision

As of 2026-11-30. Sources: Boris's conversations with Claude on 2026-11-25 and 2026-11-30, a
discussion in the team (reported on 2026-11-30), the ADRs of an earlier project, the planning
and the first four FR drafts of the first client project, and the experience with
`claude-fr-workflow` up to 0.8. What is not decided yet is under "Open points".

---

## Our mission

**A well-thought-out feature request becomes verified, merged code, without a human having to
step in along the way.**

The human thinks it through with Claude in conversation, with access to the code, and writes
the result into the repo as a feature request (FR). From there, egon takes over: it builds,
tests on its own, has the work reviewed independently, merges, and reports only when a stop
condition applies.

---

## Our vision

A small team builds software at the speed at which it can make decisions, not at the speed at
which it can type code and click through pull requests.

People's work moves to the front and to the back: at the front, the conversation that settles
*what* gets built and how to tell that it is done; at the back, the view of `main` and the
releases. In between runs a factory whose rules anyone can read and which keeps to them because
they are enforced technically, not because a prompt asks for it.

---

## The problem

- **Agents write code, but someone has to lead them.** With `claude-fr-workflow` there were
  several handovers by hand per FR: start, implement, ship, merge. With several FRs, the human
  is the bottleneck.
- **GitHub as the control center was too heavy.** Issues, board fields and stage transitions in
  the GitHub Project were effort without return for a team of this size (the team,
  2026-11-30).
- **An agent that checks itself passes itself.** Without a fixed measure, the agent that writes
  the code also decides what counts as passed (the client project).
- **Autonomy without limits is dangerous.** An agent that can be persuaded is not a gate.

---

## What egon is

- A Claude Code plugin with a small TypeScript core. **The core drives, the model judges:**
  tested code runs the flow and the merge; Claude sessions choose the FR, write tests and code,
  and review.
- It takes FRs as files from `docs/features/ready/` (configurable per project), builds them in
  their own worktrees, tests them with the project's commands, has them reviewed by a fresh
  session and merges under the rules of `main`.
- When a session has a question, it reaches the human over a channel (local dashboard,
  Telegram, a custom script) and continues with the answer.
- It runs attended on a developer's machine or autonomously on a dedicated Mac mini.

## What egon is not

- **Not a planner.** A human decides in conversation what gets built. egon takes only what is
  in `ready/`. It writes FRs of its own only within the limits the project sets (ADR-009).
- **Not a project management tool.** No board, no issues. A dashboard may display, but it
  controls nothing.
- **Not a deployer.** Releases and delivery to prod are the job of the project's pipeline.
- **Not its own judge.** It does not decide what counts as passed, and it answers no question
  of its own sessions.
- **Not a multi-runtime system.** Claude Code only.

---

## Principles

1. **The FR is the only measure.** All test and acceptance requirements are in it. What is
   missing is a stop condition, not an invitation to interpret (the client project).
2. **Rules belong in code and in GitHub, not in prompts.** The model judges (which FR, which
   code, whether a finding holds); the core and the rules of `main` enforce. A session has no
   way of its own to GitHub.
3. **Tests first, and they do not get softer.** A separate commit with the tests before the
   code; any later weakening shows.
4. **Someone else does the checking.** The reviewer is a fresh session without the builder's
   conversation.
5. **Halt instead of guessing.** Better an FR in `blocked/` with a clear reason than a merge
   with a silent assumption.
6. **Boring wins.** Files instead of a database, folders instead of a board, native instead of
   containers, as long as that is enough. The smallest correct, secure, automatable way.
7. **Easy to start.** Attended needs nothing but your own login. What autonomy needs (Mac mini,
   GitHub App), egon helps to set up.

---

## For whom

| Who         | For what                                                                                                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------- |
| Boris       | the client project: a framework of his own, built with agent coding; there, egon is a precondition for the first code |
| any project | that has a profile, test commands and rules on `main`                                                                 |

---

## How we measure success

Measured, not estimated. Per FR in the `metrics` block of the Implementation notes, and in the
run state:

- Share of FRs merged without human intervention
- Stops per FR and their reasons: were they justified?
- Fix rounds per FR
- Duration per FR and per stage
- Tokens per FR
- Findings that only show up after the merge (failures on `main`, reverts)
- Frequency of human intervention

The client project's first four FRs are the trial run; afterwards, limits and stop conditions
get readjusted.

---

## Origin

- `claude-fr-workflow` (Boris, up to 0.8.0): FR document, worktree per FR, merge gate, fix
  loop, `notify_command`. The name no longer fits, because the issue and board integration goes
  away and egon becomes the center.
- Adapted from the ADRs of an earlier project: stages and statuses, the four roles, the
  principle of independent guardrails, the folder structure `docs/architecture`, `design`,
  `features`, `builds`, `reviews`.
- The client project (Boris): FR format, folders as status, stop conditions, tests first,
  scope gate through `touches`, FRs from the agent.

---

## Open points

- FRs from the agent (`origin: agent`): ADR-009, before phase 2.
- Docker image for Linux or cloud hosts: later, its own ADR.
- Second opinion in the review with another model: open (ADR-004).
- Whether the review looks at every viewport and theme of a screen, or a sample (ADR-007).

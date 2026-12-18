# ADR-001: Workflow with stages and statuses, file-based

**Status:** Accepted\
**Date:** 2026-11-30\
**Updated:** 2026-12-01, after the concept review;
2026-12-18, the reservation is a commit that names its instance (§2; ADR-013, FR 0024)\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon, every project that uses it\
**Origin:** adapted from the ADRs of an earlier project

## 1. Context

The ADR of the earlier project describes a pipeline with five stages and eight execution
statuses, kept in a GitHub Project. Since then the team has decided (2026-11-30):

- Feature requests (FR) are files in the repository, not GitHub issues.
- A GitHub Project is at most a view. Nobody drags cards by hand, and egon does not depend
  on it.
- Deploy means "is in `main`". Only the merge brings an FR there. When a state goes to prod
  is up to the project and its release pipeline, not egon.
- A human moves an FR from Plan to Build. That is the deliberate handover to egon.
- Review, PR, CI, test deployment and UAT belong to the stage Review.

The first client project already uses the same pattern (`fr/draft`, `ready`, `done`,
`blocked`).

## 2. Decision

The stages and statuses of the earlier project's ADR stay as terms. They are stored in two
places:

- **In the repository, versioned:** the folder the FR file is in. It holds what lasts beyond
  a session.
- **Local, not versioned:** egon's run state under `<git common dir>/egon/`. For folders,
  branches and PRs it is a log. For four values it is the only source: the fix round counter,
  the checked commit with its review result, `tests_commit`, the halt of the queue. If it is
  missing for a started FR (branch exists, FR in `ready/`), that is `Failed` and is reported.
  Nothing is reset to zero.

### 2.1 Folders and stages

| Folder                   | Stage and status                         | Who moves it                                                                                                                |
| ------------------------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `docs/features/draft/`   | Backlog, Plan                            | a human with Claude, in conversation                                                                                        |
| `docs/features/ready/`   | Plan / Complete = Build / Ready          | a human, this is the handover; egon only for its own FRs under ADR-009                                                      |
| (branch `fr/<id>`)       | Build, Review; Running, Waiting…, Failed | the core creates the branch through the API, at a commit that names its instance, and so reserves the FR (ADR-002, ADR-013) |
| `docs/features/done/`    | Deploy / Complete = in `main`            | the core, in the same PR as the code                                                                                        |
| `docs/features/blocked/` | Blocked = stop condition (ADR-005)       | the core, with a section `## Blocked` in the file, in a PR of its own                                                       |

The paths are defaults and can be set per project in the profile (ADR-003). The client
project sets `fr/`.

### 2.2 Flow

**Backlog → Plan → Build → Review → Deploy**

| Stage   | In egon                                                                                                                | Result                         |
| ------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Backlog | outside: ideas, requests                                                                                               | draft in `draft/`              |
| Plan    | outside: conversation with Claude, with access to the code                                                             | complete FR in `ready/`        |
| Build   | reservation, tests from the test requirements (own commit), code, the core's checks (ADR-004)                          | checked state in the worktree  |
| Review  | independent review session before the first push, then push, PR, CI, UAT, fix loop (ADR-004)                           | green PR with evidence         |
| Deploy  | merge gate, then merge by egon; GitHub refuses what does not meet the rules of `main` (ADR-006); check after the merge | FR in `done/`, state in `main` |

### 2.3 Transitions

| Event                                          | Transition                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------- |
| a human moves the FR to `ready/`               | Plan → Build / Ready                                                |
| the core reserves `fr/<id>`                    | Build / Running                                                     |
| the core's checks are green                    | Build → Review / Running                                            |
| review or CI with findings, fix rounds left    | Review → Build / Running (one fix round)                            |
| a session asks a question                      | current stage / Waiting for Input; question over channels (ADR-008) |
| the PR waits for a code owner's review         | current stage / Waiting for Approval                                |
| merge into `main`                              | Deploy / Complete, FR in `done/`; then `finish` (ADR-005)           |
| stop condition                                 | Blocked, FR in `blocked/`                                           |
| technical error, time limit, run state missing | current stage / Failed, reported                                    |

`Failed` and `Waiting…` are run state and never appear as folders. An FR with `Failed` stays
in `ready/`; its branch shows that it has been started.

## 3. Differences from the earlier project's ADR

| Topic             | earlier project                           | here                                                                        |
| ----------------- | ----------------------------------------- | --------------------------------------------------------------------------- |
| Leading system    | GitHub Project (fields `Stage`, `Status`) | folders in the repository plus local run state                              |
| Assignment        | GitHub issue                              | FR file                                                                     |
| Deploy / Complete | only after prod deployment and a check    | merge into `main`; prod is the project's matter                             |
| Closing the issue | after prod                                | not needed; `git mv` to `done/` in the PR                                   |
| Plan → Build      | orchestrator                              | a human                                                                     |
| `Blocked`         | unresolved dependency                     | stop condition; an FR with an open `depends_on` stays in `ready/` and waits |
| Runtimes          | Codex and Claude Code                     | only Claude Code                                                            |

## 4. Consequences

- A view of the state reads from folders, branches, PRs and the run state and writes nothing
  back. The channel `local` comes with such a view (ADR-008); a GitHub Project stays possible
  but is not needed.
- The merge is also the status change: no second step that can be forgotten.
- Who ships to prod and when is set in the project (the client project: a release job after
  every merge).

# Architecture Decision Records

Decisions about egon: how it takes feature requests from a repository, builds, checks and
merges them. What concerns only one project (for example when it ships to prod) lives in that
project's repository.

| ADR                                                 | Topic                                          | Status                                        |
| --------------------------------------------------- | ---------------------------------------------- | --------------------------------------------- |
| [ADR-001](ADR-001-file-based-workflow.md)           | Workflow with stages and statuses, file-based  | Accepted                                      |
| [ADR-002](ADR-002-local-orchestration.md)           | Orchestration: the core drives, sessions judge | Accepted                                      |
| [ADR-003](ADR-003-feature-request-and-storage.md)   | Feature request as a file, storage and profile | Accepted                                      |
| [ADR-004](ADR-004-autonomous-testing-and-review.md) | Autonomous testing and independent review      | Accepted                                      |
| [ADR-005](ADR-005-stop-conditions.md)               | Stop conditions, status and cleanup            | Accepted                                      |
| [ADR-006](ADR-006-merge-release-permissions.md)     | Merge, release and permissions                 | Accepted                                      |
| [ADR-007](ADR-007-design.md)                        | Design in egon                                 | Accepted, from phase 4                        |
| [ADR-008](ADR-008-questions-and-channels.md)        | Questions and channels                         | Accepted                                      |
| [ADR-010](ADR-010-autonomous-operation.md)          | Autonomous operation                           | Accepted; §2.12 open until a proof of concept |
| [ADR-011](ADR-011-specs.md)                         | Specs: what the system does today              | Accepted                                      |
| [ADR-012](ADR-012-building-in-conversation.md)      | Building an FR in conversation                 | Accepted                                      |
| [ADR-013](ADR-013-several-instances.md)             | Several instances of egon on one repository    | Accepted                                      |

ADR-001 and ADR-002 are adapted from the ADRs of an earlier project and fit them to the
decisions of 2026-11-30: files instead of issues, a board only as a view, deploy means
"in `main`", only Claude Code. On 2026-12-01 all ADRs were updated after the concept review
and, except ADR-007, accepted. ADR-007 was rewritten and accepted on 2026-12-10. On 2026-12-11
ADR-004 got the test stages `local` and `remote` in one project, and ADR-010 Docker for the agent
(§2.12), open until a proof of concept for a rootless daemon per project and a probe on the Mac
mini. An independent review of that draft the same day changed ADR-004 §2.2 and §2.8, ADR-007
§2.1 and ADR-010 §2.3 and §2.12; each says where.

New ADRs get the next free three-digit number, file name `ADR-NNN-short-title.md`, with
status, scope, context, decision and consequences. A superseded ADR keeps its number and
points to its successor.

Still to write: **ADR-009 FRs from the agent**, before phase 2; an ADR on the Docker image
when a Linux or cloud host comes up.

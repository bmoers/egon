# ADR-007: Design in egon

**Status:** Proposed; stays so until a project with UI comes up. Not part of phases 1 to 3
(Boris, 2026-12-01)\
**Date:** 2026-11-30\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon, every project with UI\
**Origin:** the designer role and the folder `docs/design`, adapted from the ADRs of an
earlier project; from the same project, Figma as the source of truth for the design, with the
Figma MCP in `.mcp.json`

## 1. Context

- Boris (2026-11-30): the designer role is defined now, not only once a project has UI. The
  design system lives in Claude Code; UI artifacts are created and discussed there, with Figma
  over MCP where possible.
- The earlier project keeps the design system rules (DS) in `docs/design`, with source and
  confirmation status.
- The Figma MCP works in both directions: it reads designs, variables and screenshots, and it
  writes screens from code or a description to Figma. It needs an OAuth login; that is easy
  interactively and not reliable in autonomous operation without a human.
- The FR is the only measure (ADR-004). UI needs a measure that egon can read without Figma.

## 2. Decision

### 2.1 The design system lives in the repo

| What                   | Where                                      | Content                                                                |
| ---------------------- | ------------------------------------------ | ---------------------------------------------------------------------- |
| Rules                  | `docs/design/DS-NNN-title.md`              | rule, source (Figma node, decision), status `proposed` or `confirmed`  |
| Tokens and components  | in the project's code (e.g. `packages/ui`) | colors, spacing, typography, components                                |
| References for screens | `docs/design/screens/<fr-id>/*.png`        | confirmed drafts as images, with the Figma link in the file name index |

Only confirmed rules and references count for egon. It does not know what exists only in
Figma.

### 2.2 Plan: design in conversation

Interactive, with a human, in Claude Code:

1. Claude reads existing designs and variables from Figma (MCP) or the DS in the repo.
2. New screens start as drafts: in Figma through the MCP, or as a preview in the project's
   code (a page with the DS components) that runs locally and is discussed as a screenshot.
3. What is confirmed goes into the repo: new or changed DS rules with status `confirmed`,
   reference screenshots to `docs/design/screens/<fr-id>/`.
4. The FR refers to them (front matter `design`, ADR-003) and describes in its acceptance
   requirements the states that are checked (empty, error, loading, mobile).

### 2.3 Build: the session `design`

Only for FRs with `design` in the front matter. It runs instead of `build`; an FR with
`design` has one session, not two. It has the same rules (tests first, ADR-004):

- It builds the UI only from the DS tokens and components. If a part is missing, it does not
  invent one: stop condition (ADR-005).
- It renders every state from the acceptance requirements with headless Playwright against the
  test environment and stores the screenshots in the run state.
- No Figma in autonomous operation. Attended, it may also write the screens to Figma, so the
  human can look at them there.

### 2.4 Review

For UI, the review session (ADR-004) also checks:

| Check                    | Against                                          | On deviation   |
| ------------------------ | ------------------------------------------------ | -------------- |
| Screens                  | references in `docs/design/screens/<fr-id>/`     | fix loop       |
| DS conformance           | confirmed DS rules                               | fix loop       |
| Part missing from the DS | —                                                | stop condition |
| Accessibility            | contrast, focus, labels (axe through Playwright) | fix loop       |

What can be checked deterministically belongs in the project's `verify`, not in the reviewer's
judgment: for example, a lint rule against fixed color values and spacing outside the tokens.

## 3. Alternatives

- **Figma as the only source, in egon too:** needs the OAuth login in autonomous operation and
  turns the measure into something that can change without a commit. Rejected.
- **Define design only once a project has UI:** Boris wants it now; the first client project
  gets UI in a later step.
- **The designer drafts new screens autonomously:** a draft needs a human's decision.
  Autonomously, only what is confirmed gets built.

## 4. Consequences

- ADR-003 gets the front matter field `design` (a list of DS rules and screen references).
- Projects with UI need `test_env: local` or `remote` (ADR-004), so that rendering is possible.
- A project that designs in Figma: the Figma file stays the source for drafts; confirmed
  screens move into the repo as references. That is an extra step in the conversation; in
  return, egon checks without Figma.
- Open: whether references as images are enough, or whether a visual comparison with tolerance
  (pixel diff) belongs in `verify`.

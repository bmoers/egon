---
name: ready
description: Moves an FR from draft/, or a blocked FR a person edited, to ready/ through a pull request, after a check. Started by a person as /egon:ready <id>.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon validate *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon ready *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon sync)
---

# Move an FR to ready/

egon builds only FRs in `ready/` on the base branch. This skill opens the pull request that puts
one there; a person merges it. Speak in the language the person uses with you.

**First, bring this checkout up to date:** run `${CLAUDE_PLUGIN_ROOT}/bin/egon sync`. It
fetches, puts back what egon's merged pull requests proposed from here, and fast-forwards to
`origin/<base>`; the person never runs `git pull` or `egon doctor --fix` for it. When it says
the checkout stays where it is, tell the person why in a sentence, and go on unless that keeps
this work from the base (then ask).

1. `$ARGUMENTS` is the FR's ID (four digits). Without one, list the drafts and the blocked FRs
   (the files in `<paths.features>/draft/` and `blocked/` of `.claude/egon.md`, with `areas` one
   folder deeper) and ask which.
2. Find the FR, in this checkout first, and show it in short: title, path, `depends_on`, the
   owner checklist. A blocked FR goes back only after a person changed what its `## Blocked`
   names; ask whether that is done.
3. Run `${CLAUDE_PLUGIN_ROOT}/bin/egon validate <path>`. Problems are the person's to fix (help
   them, on a yes). An FR named in `depends_on` must be on the base, in `draft/` at least:
   `egon ready` checks against the base and refuses it otherwise, so that one goes first.
4. Say what comes next: a pull request `docs(fr): <id> to ready` from the branch
   `docs/fr-<id>-ready` that moves the file to `ready/`, checked as it will lie there, without
   its `## Review record` and `## Blocked`; a person merges it; then `egon run` takes the FR once its
   dependencies are done. An FR with `design: true` takes `<paths.design>/screens/<id>/` and the
   changes to `<paths.design>/system/` into the same pull request, checked with the images and the
   manifest (ADR-007 §2.2); the person reviews the images there. Ask, and on a yes run `${CLAUDE_PLUGIN_ROOT}/bin/egon ready <id>`.
5. Report what it printed. When it says the draft or the edit stays in this checkout, say that
   `egon sync` puts it right once the pull request is merged, as long as the file is unchanged:
   it removes the draft, or puts back the committed version of a blocked FR edited where it lies.
   Leave the file as it is.

## Never

- Merge the pull request, or move the file to `ready/` by hand.
- Change the FR's text beyond what the person asks.

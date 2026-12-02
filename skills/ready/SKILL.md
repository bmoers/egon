---
name: ready
description: Moves an FR from draft/ to ready/ through a pull request, after a check. Started by a person as /egon:ready <id>.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon validate *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon ready *)
---

# Move an FR to ready/

egon builds only FRs in `ready/` on the base branch. This skill opens the pull request that puts
one there; a person merges it. Speak in the language the person uses with you.

1. `$ARGUMENTS` is the FR's ID (four digits). Without one, list the drafts (the files in
   `<paths.features>/draft/` of `.claude/egon.md`, with `areas` one folder deeper) and ask which.
2. Find the draft, in this checkout first, and show it in short: title, path, `depends_on`,
   the owner checklist.
3. Run `${CLAUDE_PLUGIN_ROOT}/bin/egon validate <path>`. Problems are the person's to fix (help
   them, on a yes); a dependency on an FR that is not on the base yet is fine.
4. Say what comes next: a pull request `docs(fr): <id> to ready` from the branch
   `docs/fr-<id>-ready` that moves the file to `ready/`, checked as it will lie there, without
   its `## Review record`; a person merges it; then `egon run` takes the FR once its
   dependencies are done. Ask, and on a yes run `${CLAUDE_PLUGIN_ROOT}/bin/egon ready <id>`.
5. Report what it printed. When it says the draft stays in this checkout, offer to delete that
   file once the pull request is merged, on a yes only.

## Never

- Merge the pull request, or move the file to `ready/` by hand.
- Change the FR's text beyond what the person asks.

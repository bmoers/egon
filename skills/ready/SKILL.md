---
name: ready
description: Moves FRs from draft/, or a blocked FR a person edited, to ready/ through one pull request, after a check. Started by a person as /egon:ready <id>..., or without an ID for every draft.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon validate *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon ready *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon sync)
---

# Move FRs to ready/

egon builds only FRs in `ready/` on the base branch. This skill opens the pull request that puts
one or several there; a person merges it. Speak in the language the person uses with you.

**First, bring this checkout up to date:** run `${CLAUDE_PLUGIN_ROOT}/bin/egon sync`. It
fetches, puts back what egon's merged pull requests proposed from here, and fast-forwards to
`origin/<base>`; the person never runs `git pull` or `egon doctor --fix` for it. When it says
the checkout stays where it is, tell the person why in a sentence, and go on unless that keeps
this work from the base (then ask). When it refuses because the base pins another release of
egon, tell the person so in a sentence, give `egon update` and then a new Claude Code session as
the way on, and stop: write, commit and open nothing.

1. `$ARGUMENTS` is one FR ID (four digits) or several. Without one, or with `all`, take every
   draft: the files in `<paths.features>/draft/` of `.claude/egon.md` (with `areas` one folder
   deeper), in this checkout and on the base. Blocked FRs (`blocked/`) only by their ID: each goes
   back only after a person changed what its `## Blocked` names. With no draft, list the blocked
   FRs and ask which.
2. Find each FR, in this checkout first, and show it in short: title, path, `depends_on`, the
   owner checklist; for several, one line each. For a blocked FR, ask whether its `## Blocked` is
   dealt with.
3. Run `${CLAUDE_PLUGIN_ROOT}/bin/egon validate <path>` for each. Problems are the person's to fix
   (help them, on a yes). With several, name the ones that fail with why, and propose the others;
   leave one out also when it depends on one that fails. An FR named in `depends_on` must be on the
   base, in `draft/` at least, or in the same pull request. `egon validate` checks one file against
   the base, so it names a dependency that is only a draft in this checkout as one no FR has; that
   is no reason to leave the FR out while the dependency goes along: `egon ready` checks the FRs
   together and names what is still wrong.
4. Say what comes next: one pull request `docs(fr): <id>, <id> to ready` that moves the files to
   `ready/`, checked as they will lie there, without their `## Review record` and `## Blocked`; for
   one FR from the branch `docs/fr-<id>-ready`, for several from `docs/frs-<first>-<last>-ready`.
   A person merges it; then `egon run` takes each FR once its dependencies are done.
   `egon ready` writes `ready_by: <your GitHub login>` into each FR: with more than one egon on
   the repository, yours builds them (never write that line yourself). They go
   together or not at all: if one would not pass, `egon ready` opens nothing. An FR with
   `design: true` takes `<paths.design>/screens/<id>/` and the changes to `<paths.design>/system/`
   into the same pull request, checked with the images and the manifest (ADR-007 §2.2); the person
   reviews the images there. Ask, and on a yes run `${CLAUDE_PLUGIN_ROOT}/bin/egon ready <id> <id> …`
   with every chosen ID.
5. Report what it printed. When it says a draft or an edit stays in this checkout, say that
   `egon sync` puts it right once the pull request is merged, as long as the file is unchanged:
   it removes the draft, or puts back the committed version of a blocked FR edited where it lies.
   Leave the files as they are. When it refuses an FR that is in an open pull request already,
   name that pull request and leave it to the person.

## Never

- Merge the pull request, or move a file to `ready/` by hand.
- Change the FR's text beyond what the person asks.

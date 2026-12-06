---
name: status
description: Shows where egon stands in this repository and how to continue. Started by a person as /egon:status.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon status *), Bash(${CLAUDE_PLUGIN_ROOT}/bin/egon next *)
---

# Status of egon

1. Run `${CLAUDE_PLUGIN_ROOT}/bin/egon status` and
   `${CLAUDE_PLUGIN_ROOT}/bin/egon next`.
2. Explain the result in the language the person uses with you, short: whether a run holds
   the lock, whether the queue is halted, every FR in progress with its stage, status, fix
   round and pull request, open questions, and which FRs can be taken next or wait on what.
3. Name the next step exactly as the output says it (answer on the local page,
   `egon resume <id>` after fixing a cause, approve a pull request, move an FR to
   `ready/`). Do not take it yourself: resume, merge and answers are the person's.

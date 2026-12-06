---
name: run
description: Shows how to start egon for this repository. Started by a person as /egon:run.
disable-model-invocation: true
---

# Start egon

egon runs as its own process, not inside this conversation: a run can take hours, it
starts its own sessions, and it waits for answers. Tell the person, in the language they use
with you:

1. Check first, in this repository: `${CLAUDE_PLUGIN_ROOT}/bin/egon doctor`. With errors,
   `/egon:setup` helps.
2. Start in a terminal of their own, in the repository. When doctor reports the shortcut
   `egon` on PATH as ok, that is:

   ```
   egon run
   ```

   Otherwise the full path, written out as it is here so it can be copied:

   ```
   ${CLAUDE_PLUGIN_ROOT}/bin/egon run
   ```

   The full path holds the plugin's version and changes with the pin; the shortcut finds the
   pinned version by itself, and `/egon:setup` installs it. The run opens its local page in the
   browser when `channels.local` is set, asks there and notifies on this Mac. It works the
   queue FR by FR; when nothing is left, or an FR waits for an approval or a merge, it waits and
   looks at GitHub again every two minutes, and continues on its own. It ends when the queue
   halts, when an FR fails, or with Ctrl-C. `egon run --once`, or `watch: false` in
   `.claude/egon.local.md`, ends it instead of waiting.
3. While it runs: the local page shows each FR, the session that works on it with model and
   effort, and its last action; `egon watch` follows a session in a terminal; `/egon:status`
   shows where egon stands. Stopping the run with Ctrl-C is safe; the next run picks up where
   it was.

Do not start the run yourself.

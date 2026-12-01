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
2. Start in a terminal of their own, in the repository:

   ```
   ${CLAUDE_PLUGIN_ROOT}/bin/egon run
   ```

   Write the path out as it is here, so it can be copied. The path holds the plugin's version:
   after the pin changes, get it again from `/egon:run`. The run opens its local page in the
   browser when `channels.local` is set, asks there and notifies on this Mac, and ends when
   nothing can be taken, an approval is needed, the queue halts or an FR fails.
3. While it runs: `/egon:status` shows where it stands. Stopping it with Ctrl-C is safe;
   the next run picks up where it was.

Do not start the run yourself.

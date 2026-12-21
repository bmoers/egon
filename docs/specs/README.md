# Specs

What the system does today, one spec per capability. egon writes this list whenever it
changes a spec; change the specs, never this list.

## channels

- [local-page](channels/local-page/spec.md): The local page is the channel `local`: a small page egon serves on the person's own machine while `egon run` runs. It shows the person at the computer how the run stands, FR by FR, what it said, and what it waits for, and it takes the answer to an open question.
- [notices](channels/notices/spec.md): A notice is what a run tells the person who owns the work: an FR was started, stopped, merged, waits for an approval, is `Failed`, the queue is halted, the run waits for something. Notices make sure that no stop stays unseen, at the computer and away from it, and that each one says how to go on.

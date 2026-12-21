# Specs

What the system does today, one spec per capability. egon writes this list whenever it
changes a spec; change the specs, never this list.

## agent

- [docker-vm](agent/docker-vm/spec.md): An autonomous project whose local tests use Docker runs them on its Mac as an attended project does, while its agent reaches no file of the Mac, no Docker of a person and no Docker of another project. This is for whoever sets up and runs an autonomous Mac: they say in the profile what one instance of the project needs, and `egon host install` sets up the rest.

## channels

- [local-page](channels/local-page/spec.md): The local page is the channel `local`: a small page egon serves on the person's own machine while `egon run` runs. It shows the person at the computer how the run stands, FR by FR, what it said, and what it waits for, and it takes the answer to an open question.
- [notices](channels/notices/spec.md): A notice is what a run tells the person who owns the work: an FR was started, stopped, merged, waits for an approval, is `Failed`, the queue is halted, the run waits for something. Notices make sure that no stop stays unseen, at the computer and away from it, and that each one says how to go on.

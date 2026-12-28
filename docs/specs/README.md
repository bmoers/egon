# Specs

What the system does today, one spec per capability. egon writes this list whenever it
changes a spec; change the specs, never this list.

## agent

- [docker-vm](agent/docker-vm/spec.md): An autonomous project whose local tests use Docker runs them on its Mac as an attended project does, while its agent reaches no file of the Mac, no Docker of a person and no Docker of another project. This is for whoever sets up and runs an autonomous Mac: they say in the profile what one instance of the project needs, and `egon host install` sets up the rest.

## channels

- [local-page](channels/local-page/spec.md): The local page is the channel `local`: a small page egon serves on the person's own machine while `egon run` runs. It shows the person at the computer how the run stands, FR by FR, what it said, and what it waits for, and it takes the answer to an open question.
- [notices](channels/notices/spec.md): A notice is what a run tells the person who owns the work: an FR was started, stopped, merged, waits for an approval, is `Failed`, the queue is halted, the run waits for something. Notices make sure that no stop stays unseen, at the computer and away from it, and that each one says how to go on.
- [run-activity](channels/run-activity/spec.md): A run works for minutes at a time without anything a person has to do: it checks the base, waits for CI, runs the project's commands, lets a session build or review. This capability says what a run is doing at this moment and since when, wherever a person looks, so that they can tell work from a standstill without reading a log.
- [session-steps](channels/session-steps/spec.md): While a session works, a person can follow it step by step, in a terminal with `egon watch` or on the local page. This capability is how a step reads: what the session says and what it does, in words that a person understands who does not read shell commands. Not complete yet (started by FR 0055).

## design

- [build-and-review](design/build-and-review/spec.md): An FR with `design: true` has screens in the repository that a person confirmed. egon builds such an FR from the design system and those screens, and its review sees, side by side, how each screen should look and how the build made it. This is for the person who merged the screens: what they checked as images is what the review holds the build to.
- [system-and-screens](design/system-and-screens/spec.md): How a screen looks is in no sentence of an FR. A project with a UI keeps that measure in its repository: a design system and, for each FR with a UI, its screens, as HTML and CSS with images rendered from them. A person makes both with Claude in `/egon:design`, checks the images, and a person merges them; the builds and reviews that follow read nothing but the repository.

## instances

- [reservation](instances/reservation/spec.md): Several instances of egon work on one repository: two people, or a person and an autonomous Mac. The reservation makes sure that each FR is built by one instance only, says who holds it and since when, and keeps every instance away from an FR that is not its own.
- [take](instances/take/spec.md): Where several people run egon on one repository, each gets the FRs they handed over built by their own egon, with its questions on their own channels, and an autonomous Mac builds what anyone hands over. An FR says who moved it to `ready/`, and each instance is set to take its own person's FRs or all of them.

## maintenance

- [cleanup](maintenance/cleanup/spec.md): egon removes an FR's working copies and its local branch itself when the FR is finished or blocked. Older releases, crashes and Finder leave some behind. `egon cleanup` shows a person what is left in the checkout, and with `--yes` removes exactly what holds no work and belongs to a finished FR.
- [doctor](maintenance/doctor/spec.md): `egon doctor` checks this machine and this repository for what a run of egon needs, and says for every finding how to go on. It is for the person who sets egon up or wonders why a run does not start, for `/egon:setup`, which goes through the findings with the person, and for an autonomous Mac, whose daemon is only loaded once doctor passes.
- [pin-and-sync](maintenance/pin-and-sync/spec.md): A project pins one release of egon: a release tag in `.claude/settings.json` on its base branch. Every clone of the project is meant to run exactly that release. This capability keeps the clones there: `egon update` installs the pinned release in a clone and proposes a newer one as a pull request, `egon run`, `egon sync` and the skills refuse to work as a release the base does not pin, and the daemon of an autonomous Mac installs a raised pin itself.
- [tool-updates](maintenance/tool-updates/spec.md): An autonomous Mac runs egon on tools nobody updates by hand: Claude Code, git, Node and, for a Bun project, Bun, all from Homebrew. This capability keeps them current without a person and without surprising a run. A job of the night upgrades them as the owner of Homebrew, never as root, and writes a report; each project's run says while it is busy with an FR, so that the night's upgrades can wait for it, tells its person what the night did, and takes up no FR with a new version of a tool it cannot work without until that version has passed a check. Not complete yet (started by FR 0044).

## merge

- [unprotected-base](merge/unprotected-base/spec.md): Some projects cannot protect their base branch: a private repository on a GitHub plan without branch protection. With `merge: auto-unprotected` or `merge: auto-unprotected-codeowners` in the profile, a person lets egon merge there all the same. egon's own gate then holds what the rules of the base would: the checks the profile names are green, and changes to the agent configuration, to the CI and, with `auto-unprotected`, to paths with a code owner are left to a person. Everyone can see that egon merged by its own gate alone.

## project

- [drafts](project/drafts/spec.md): A person writes a feature request as a draft in their checkout, and a pull request brings it into the queue. This capability is what becomes of the draft on that way: when it leaves the checkout, where it is kept meanwhile, and how it comes back. It is for the person who writes feature requests: their checkout stays clean, and no text of theirs is lost, whatever becomes of the pull request. Not complete yet (started by FR 0056).
- [local-env](project/local-env/spec.md): Everything egon starts for a project, its sessions and the profile's commands, runs in an environment egon builds anew, so that the machine's logins to GitHub, clouds and registries stay out of reach. This capability is how a project says what its local setup needs all the same: the names it passes from the machine (`env_pass`), the cloud or registry names it allows by name (`env_allow`), and the local env files, such as `.env`, that egon copies into every clone (`local_env`).
- [package-managers](project/package-managers/spec.md): A project's commands are its own: the profile names how it installs and tests, with npm, Bun or anything else. This capability is what egon itself knows of a package manager, so that a project on Bun runs under egon as one on npm does: the registry credentials of the machine stay out of sessions, `egon doctor` says what egon cannot keep out, an autonomous Mac has Bun and keeps it current, and egon's own hints name the commands of the project's package manager.
- [profile-setup](project/profile-setup/spec.md): A person who runs `/egon:setup` decides every setting of the project's profile `.claude/egon.md` with egon, setting by setting, each with a short explanation and a proposal, instead of getting defaults they have never seen. A project that has a profile already sees its values and the settings it does not set yet, and changes them in the same way.

## review

- [fix-rounds](review/fix-rounds/spec.md): An FR that does not pass goes back to its build session with what was found, instead of stopping at once: a finding of the review, a red check, a conflict with the base. A fix round is one such way back. This is for the people who hand FRs over: what egon can put right itself, it does, within a limit; where it cannot say why a check is red, a person decides with the pull request open.

## run

- [finish](run/finish/spec.md): Once the pull request of an FR is merged, by egon or by a person, egon finishes the FR: it removes the working copies it made for it, deletes the FR's branches, lets the person's checkout follow the base and tells the person what the FR's owner checklist names for after the merge. This capability is what a person can rely on after a merge: the FR is done, the queue goes on, and nothing that may hold work is removed. Not complete yet (started by FR 0058).
- [unexpected-end](run/unexpected-end/spec.md): A run can meet an error none of its steps expected: a file it cannot read, a command of git that fails, a state nobody foresaw. This capability is what happens then, for the person who owns the work: they hear it, the run state keeps it, a run that is started again by itself does not repeat it without end, and an FR the error keeps coming back on waits for them. Not complete yet (started by FR 0058).

## stops

- [blocking](stops/blocking/spec.md): When a stop condition holds for an FR, egon blocks it: the FR moves from `ready/` to `blocked/` through a pull request of its own that says why it stopped and what it takes to go on, and what was built until then is kept for a person. This capability is how a stop is carried out, for the people who find an FR in `blocked/`: they find its reason, its work and nothing half done, also where the machine, the network or GitHub failed on the way. Not complete yet (started by FR 0043).

## terminal

- [form](terminal/form/spec.md): What egon prints for a person at a terminal has one form, whichever command prints it: the same marks, headings and blocks, steps that show as they run, text wrapped to the terminal's width, and colour and movement only where a terminal shows them. A person who has read one of egon's reports can read every other, and a report written to a file or read by a test holds the same lines as the terminal showed.

## testing

- [local-stage](testing/local-stage/spec.md): A project with `local` in `test_env` gets every FR tested against a running instance of its working copy before anything is pushed. egon starts the instance with the project's command `up`, runs the acceptance tests `uat` against it, and cleans up with `down`, whatever happens. A build session tests the same way while it builds.
- [remote-stage](testing/remote-stage/spec.md): A project with `remote` in `test_env` gets every FR tested on the test system its CI/CD deployed the pull request to, after the push. egon finds the test system's URL in GitHub's deployment of the pull request's head commit, checks it against the profile, waits until it answers, runs the acceptance tests `uat` against it with accounts only egon reads, and writes the result into the pull request. egon's own merge waits for a green result.

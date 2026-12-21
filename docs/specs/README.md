# Specs

What the system does today, one spec per capability. egon writes this list whenever it
changes a spec; change the specs, never this list.

## maintenance

- [cleanup](maintenance/cleanup/spec.md): egon removes an FR's working copies and its local branch itself when the FR is finished or blocked. Older releases, crashes and Finder leave some behind. `egon cleanup` shows a person what is left in the checkout, and with `--yes` removes exactly what holds no work and belongs to a finished FR.
- [doctor](maintenance/doctor/spec.md): `egon doctor` checks this machine and this repository for what a run of egon needs, and says for every finding how to go on. It is for the person who sets egon up or wonders why a run does not start, for `/egon:setup`, which goes through the findings with the person, and for an autonomous Mac, whose daemon is only loaded once doctor passes.
- [pin-and-sync](maintenance/pin-and-sync/spec.md): A project pins one release of egon: a release tag in `.claude/settings.json` on its base branch. Every clone of the project is meant to run exactly that release. This capability keeps the clones there: `egon update` installs the pinned release in a clone and proposes a newer one as a pull request, `egon run`, `egon sync` and the skills refuse to work as a release the base does not pin, and the daemon of an autonomous Mac installs a raised pin itself.

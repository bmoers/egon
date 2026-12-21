# Specs

What the system does today, one spec per capability. egon writes this list whenever it
changes a spec; change the specs, never this list.

## project

- [local-env](project/local-env/spec.md): Everything egon starts for a project, its sessions and the profile's commands, runs in an environment egon builds anew, so that the machine's logins to GitHub, clouds and registries stay out of reach. This capability is how a project says what its local setup needs all the same: the names it passes from the machine (`env_pass`), the cloud or registry names it allows by name (`env_allow`), and the local env files, such as `.env`, that egon copies into every clone (`local_env`).
- [package-managers](project/package-managers/spec.md): A project's commands are its own: the profile names how it installs and tests, with npm, Bun or anything else. This capability is what egon itself knows of a package manager, so that a project on Bun runs under egon as one on npm does: the registry credentials of the machine stay out of sessions, `egon doctor` says what egon cannot keep out, an autonomous Mac has Bun and keeps it current, and egon's own hints name the commands of the project's package manager.
- [profile-setup](project/profile-setup/spec.md): A person who runs `/egon:setup` decides every setting of the project's profile `.claude/egon.md` with egon, setting by setting, each with a short explanation and a proposal, instead of getting defaults they have never seen. A project that has a profile already sees its values and the settings it does not set yet, and changes them in the same way.

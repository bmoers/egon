# Specs

What the system does today, one spec per capability. egon writes this list whenever it
changes a spec; change the specs, never this list.

## testing

- [local-stage](testing/local-stage/spec.md): A project with `local` in `test_env` gets every FR tested against a running instance of its working copy before anything is pushed. egon starts the instance with the project's command `up`, runs the acceptance tests `uat` against it, and cleans up with `down`, whatever happens. A build session tests the same way while it builds.
- [remote-stage](testing/remote-stage/spec.md): A project with `remote` in `test_env` gets every FR tested on the test system its CI/CD deployed the pull request to, after the push. egon finds the test system's URL in GitHub's deployment of the pull request's head commit, checks it against the profile, waits until it answers, runs the acceptance tests `uat` against it with accounts only egon reads, and writes the result into the pull request. egon's own merge waits for a green result.

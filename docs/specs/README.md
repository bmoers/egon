# Specs

What the system does today, one spec per capability. egon writes this list whenever it
changes a spec; change the specs, never this list.

## merge

- [unprotected-base](merge/unprotected-base/spec.md): Some projects cannot protect their base branch: a private repository on a GitHub plan without branch protection. With `merge: auto-unprotected` or `merge: auto-unprotected-codeowners` in the profile, a person lets egon merge there all the same. egon's own gate then holds what the rules of the base would: the checks the profile names are green, and changes to the agent configuration, to the CI and, with `auto-unprotected`, to paths with a code owner are left to a person. Everyone can see that egon merged by its own gate alone.

# Specs

What the system does today, one spec per capability. egon writes this list whenever it
changes a spec; change the specs, never this list.

## review

- [fix-rounds](review/fix-rounds/spec.md): An FR that does not pass goes back to its build session with what was found, instead of stopping at once: a finding of the review, a red check, a conflict with the base. A fix round is one such way back. This is for the people who hand FRs over: what egon can put right itself, it does, within a limit; where it cannot say why a check is red, a person decides with the pull request open.

# Specs

What the system does today, one spec per capability. egon writes this list whenever it
changes a spec; change the specs, never this list.

## instances

- [reservation](instances/reservation/spec.md): Several instances of egon work on one repository: two people, or a person and an autonomous Mac. The reservation makes sure that each FR is built by one instance only, says who holds it and since when, and keeps every instance away from an FR that is not its own.
- [take](instances/take/spec.md): Where several people run egon on one repository, each gets the FRs they handed over built by their own egon, with its questions on their own channels, and an autonomous Mac builds what anyone hands over. An FR says who moved it to `ready/`, and each instance is set to take its own person's FRs or all of them.

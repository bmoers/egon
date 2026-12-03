---
id: "0013"
title: egon update shows where a clone stands; egon run refuses a version the base does not pin
origin: owner
depends_on: []
touches:
  - core/steps/update.ts
  - core/run.ts
  - core/i18n.ts
  - test/update.test.ts
  - test/run.test.ts
  - test/helpers/run-world.ts
new_dependencies: []
---

## Goal

A person who runs `egon update` sees in three lines where this clone stands, what egon just did,
and the one step left for them. Once a pin PR is merged, `egon run` itself says that this clone
still runs the old version, so nobody has to remember the second `egon update`.

## Context

`egon update` (`core/steps/update.ts`) installs the version the base pins, and opens a PR that
raises the pin when a newer release exists. A person therefore runs it twice: once to open the
PR, and once after its merge to install. On egon.works on 2026-12-03 its first output was
"opened …/pull/20: egon v0.2.0 -> v0.6.0; a code owner merges it; after its merge, run egon
update in each clone". Boris found that hard to follow: why run the same command a second time?
`egon run` does not look at the pin at all. Only `egon doctor` reports a mismatch, so after
the merge a run would go on with the old version without saying so. The shim `egon` runs the
version Claude Code installed for the clone (`installed_plugins.json`), not the pinned one.
Boris chose one command with the state shown, plus a refusal in `run`, over two commands
(2026-12-03).

## Scope

- `egon update` prints, first, three aligned lines: `egon here:` (the version installed for this
  clone, or `none`), `pinned on <base>:` (the pin), `newest release:` (the newest tag). Versions
  carry the `v`.
- Then one line per thing it did:
  - `Installed vX here.`
  - `Opened <url> (pin vX → vY).`
  - `The PR for vY is open: <url>.`
  - `egon vX is installed and the newest release.`
- Then every step left for the person, each on a line of its own starting with `Next: `:
  - after opening or naming the pin PR: `Next: merge <url>, then egon update installs vY here.`
  - after installing, when the checkout is behind the base:
    `Next: git pull brings the new pin into this checkout.`
  - after installing, for each other clone on this machine whose installed egon differs and
    whose folder still exists: `Next: egon update in <path> (it runs vZ; it installs what that repository pins).`
- `egon run`, when it runs as an installed release (from Claude Code's plugin cache), refuses
  when the base pins another version. It checks at the start and at every look while
  watching. The notice reads `<base> pins egon vX; this run is egon vY` with the next step
  `egon update, then egon run`, and the run ends `refused`. Run from a working tree (a person
  developing egon), it does not check.

## Out of scope

- Installing a new version from inside `egon run`.
- The marketplace being registered per machine, so that two clones with different pins take
  turns: unchanged.
- `egon doctor`'s check of the pin: unchanged.

## Acceptance requirements

1. `egon update` prints first the three lines `egon here:`, `pinned on <base>:` and `newest
   release:`, with their values aligned and with `v`.
2. After opening the pin PR, and when it is open already, the output names it and ends with
   `Next: merge <url>, then egon update installs vY here.`
3. After installing, the output says `Installed vX here.`, and adds a `Next:` line for a
   checkout behind the base and one for every other clone on this machine whose installed egon
   differs.
4. When this clone runs the pin and the pin is the newest release, the output says so and has
   no `Next:` line.
5. `egon run` as an installed release ends `refused` with the notice and the next step above
   when the base pins another version: at the start, and when the pin changes while it watches.
6. `egon run` from a working tree does not check the pin.
7. `npm test`, `npm run typecheck` and `claude plugin validate .` are green, and the PR
   description maps every requirement to its evidence.

## Test requirements

- T1: Pin v0.1.5, installed 0.1.5, newest v0.1.10 → the output starts with `egon here:       v0.1.5`,
  `pinned on main:  v0.1.5`, `newest release:  v0.1.10`, then `Opened <url> (pin v0.1.5 →
  v0.1.10).` and `Next: merge <url>, then egon update installs v0.1.10 here.`
- T2: Run again → `The PR for v0.1.10 is open: <url>.` and the same `Next:` line.
- T3: After the merge, with a second clone that exists, installed at 0.0.1, and an entry for a
  folder that no longer exists → `Installed v0.1.10 here.`, `Next: git pull brings the new pin
  into this checkout.` and `Next: egon update in <the second clone> (it runs v0.0.1; it installs what that
  repository pins).`; nothing
  for the folder that is gone.
- T4: Run again → `egon v0.1.10 is installed and the newest release.` and no line starting with
  `Next:`.
- T5: `egon run` as installed release 0.1.5 with the base pinning v0.1.10 → ends `refused`,
  the message names `main pins egon v0.1.10; this run is egon v0.1.5`, and no FR is reserved.
- T6: The same while watching: the first look finds nothing to do, the pin changes on the base,
  and the next look ends the run `refused`.
- T7: `egon run` without an installed release (a working tree) with a pin that differs → runs as
  before.
- T8: The plugin root under `<config dir>/plugins/cache/` is an installed release with the
  version of its `plugin.json`; any other root is not.

## Stop conditions

None beyond the general ones.

## Owner checklist

None.

## Implementation notes

Built by hand in this repository on request (Boris, 2026-12-03), not by a run of egon; checked with `npm test`, the type check and `/code-review`.

Outside `touches`: `README.md` and `docs/whats-next.md` describe the new output and the refusal.

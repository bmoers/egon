# ADR-013: Several instances of egon on one repository

**Status:** Accepted (Boris, 2026-12-18), after its points were decided and the live check
passed (section 5). Built: the instance's name (2.1), the reservation commit (2.4), a branch
without run state here (2.5), FR 0024; a block that keeps the reservation until it is merged
(2.7), FR 0025; `ready_by` and `take` (2.2, 2.3), FR 0026; the overlap of `touches` (2.6) and
the notice of a reservation left behind (2.7), FR 0028. Two instances ran side by side as two
checkouts on one Mac (2026-12-19); left: two people on two machines\
**Date:** 2026-12-18\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon, every project on which more than one instance works: two people, or a person
and an autonomous Mac\
**Origin:** a client project in which two people each run egon on the same repository
(2026-12-18)

## 1. Context

- ADR-002 §2.3 no. 5 says "one instance of egon per repository" until phase 4. An **instance**
  is one checkout with its run state, and whatever works on that run state: a person's
  `egon run` and their conversations of ADR-012, which share its lock (ADR-012 §2.4), or the
  daemon of an autonomous Mac (ADR-010).
- The reservation is atomic already: the core creates `fr/<id>` through the API, and only HTTP
  201 is a reservation (ADR-002 §2.3 no. 2). Two instances never both reserve one FR.
- What failed was the step after it. Two instances chose the same FR; one got 201, the other
  422 and went on. At its next look the other one took **every** `fr/<id>` on origin for an open
  FR of its own (`core/run.ts`), found no run state for it, and ended with `Failed`: "fr/<id>
  exists on origin, but the run state of FR <id> is missing". Seen in the event log of a project
  on 2026-12-10 and 2026-12-16, with a person's run beside the autonomous Mac. Since ADR-012 was
  built (2026-12-18, the next point), that `Failed` is left only where the local branch or a
  folder of the FR lies here.
- ADR-012 §2.2 says that `egon run`, "here or on an autonomous Mac", never takes an FR built in a
  conversation. As drafted, another machine did not take it, but ended with that `Failed`.
  Built (2026-12-18), ADR-012 §2.2 has a first step of 2.5 below: a `fr/<id>` without run state,
  local branch or folder of the FR here is left alone and named once. It cannot tell a
  reservation of this instance whose run state was lost from another's but by what lies here;
  2.4 tells them apart by the reservation commit and replaces that rule.
- A branch at the base's commit says neither who made it nor when. With `identity: app` every
  instance is the same bot on GitHub.
- Which FR an instance takes is not agreed on: each takes the next eligible one, so they meet at
  the same FR again and again, and a question (ADR-008) goes to the channels of whichever
  instance won, not to the person who knows the FR.

## 2. Decision

### 2.1 An instance and its name

- Every checkout that runs egon is an instance. It has a name, `instance` in
  `.claude/egon.local.md`: by default the person's GitHub login in attended operation and
  `autonomous` in autonomous operation. Two instances of one person, or two autonomous Macs,
  set their own.
- The name is for people: it says in notices, in `egon status` and in `egon doctor` who holds an
  FR. No rule depends on it but the one of 2.4, that an instance knows its own reservation.
- The **login** of an instance is the GitHub login of the person at it, from their own `gh`
  login, also where the core acts as the app. Without one, `egon ready` and `take: mine` refuse
  and say how to log in. An autonomous Mac has none (ADR-010 §2.2).

### 2.2 Whose FR: `ready_by`

- `egon ready` writes `ready_by: <GitHub login>` into the front matter of every FR it moves to
  `ready/`: the login of the person who runs it (Boris, 2026-12-18). The git history cannot say
  it: the squash commit of the ready pull request carries the pull request's opener, with
  `identity: app` the bot.
- An FR without `ready_by` is anyone's: every FR in `ready/` before this ADR, and one a person
  moved by hand.
- An FR that comes back from `blocked/` gets the login of the person who brings it back.
- To hand an FR to someone else, a pull request changes the field, and a person merges it, as
  with every change to an FR in `ready/`.
- `egon validate` checks the form of a GitHub login. Logins compare without regard to case. The
  field is data: the core compares it and never runs it.

| Field      | Required | Content                                                                          |
| ---------- | -------- | -------------------------------------------------------------------------------- |
| `ready_by` | no       | GitHub login of the person who moved the FR to `ready/`; written by `egon ready` |

### 2.3 Which FRs an instance takes: `take`

`take: mine | all` in `.claude/egon.local.md` (a value of the machine, ADR-003 §2.2):

| Value  | The instance takes                                            | Default in |
| ------ | ------------------------------------------------------------- | ---------- |
| `mine` | eligible FRs whose `ready_by` is its login, and those without | attended   |
| `all`  | every eligible FR                                             | autonomous |

- Attended, `mine` is the default (Boris, 2026-12-18): in a project with one person nothing
  changes, since every FR is theirs or has no `ready_by`.
- An autonomous Mac takes `all`: it has no login, and it is there to build what people hand
  over. `take: mine` in autonomous operation is refused. A person may set `all` attended.
- `pick` chooses among the FRs the instance takes. An eligible FR it leaves to someone else is
  named once, as a refused FR is ("0015 is <login>'s"), and `egon next` names it too.
- Eligible stays what ADR-002 §2.3 no. 3 says. An FR of mine that depends on someone else's
  waits until that one is in `done/`.
- `take` is about what `egon run` chooses by itself, and `egon reserve <id>`, a step of the
  core and not a person in a conversation, keeps to it (FR 0033): with `mine` it refuses
  someone else's FR before it reserves anything. Only `egon implement start <id>` (ADR-012
  §2.2) takes a named FR whoever's it is, whoever moved it to `ready/` (Boris, 2026-12-18): the
  person is there and says which one. Where its `ready_by` is not the instance's login, `start`
  says whose it is in one line and goes on; the reservation settles the rest.

### 2.4 The reservation names its instance

- `reserve` first creates a commit through the API (`POST /git/commits`): the base commit as
  its parent, the base's tree, the message `chore(fr): reserve <id>` with the trailer
  `Egon-Instance: <name>`. Then it creates `fr/<id>` at that commit (`POST /git/refs`). Only the
  201 of the second call is the reservation, as before; a commit whose ref was refused is an
  object nobody refers to.
- So the reservation is one atomic step that says who and when (the commit's date), without a
  second ref or a place beside the branch that could disagree with it.
- The worktree starts at that commit. "The branch's first commit carries the tests alone"
  (ADR-004 §2.4 no. 3) means the first after the reservation. The base range of every check
  stays the base commit; the reservation changes no file.
- egon merges by squash only (ADR-006 §2.1), so the commit never reaches the base.
- **An instance knows its own reservation by its commit**, kept in the run state. Before every
  push, and whenever it looks at an FR of its own, the core checks that `fr/<id>` on origin is
  that commit or descends from it. A branch that is gone, or one that starts at another
  reservation, is a state the core did not make: `Failed`, nothing is pushed, a person decides.
  That closes the one gap of a reservation a person removed (2.7): an instance that wakes up
  later can no longer push onto a reservation someone else made at the same base commit.
- Another instance's name and date are data from a commit message: shown as one line, without
  control characters, never acted on.

### 2.5 An FR reserved elsewhere

- Open for an instance are the FRs it has run state or a blocking state for, and nothing else.
  A `fr/<id>` on origin without them is **reserved elsewhere**.
- The instance never drives it, fails on it or touches its branch, pull request or worktree, and
  it is not eligible. It is named once when it appears ("FR 0015 is built elsewhere: <name>,
  since <time>"); `egon status` and the local page list it under its own heading.
- `egon doctor` and `egon cleanup` do not count such a branch among leftovers, also when its FR
  is not in `ready/` (an FR built from `draft/` under ADR-012, or one merged elsewhere and not
  finished yet).
- **A reservation that names this instance without run state here** is what the `Failed` of
  today was meant for (the run state lost, a new clone): the run names it at its start and goes
  on with other FRs, and `egon doctor` warns. A person decides, as today: restore the run state
  or delete the branch. Nothing is set to zero.
- A branch without a reservation commit (made by an older release or by hand) names nobody.
  For it the rule of ADR-012 §2.2 stays: where the local branch `fr/<id>` or a folder of the FR
  (its worktree or clone) lies here, it is this instance's with the run state lost, as in the
  point above; else it is reserved elsewhere, by someone unknown.
- An FR in work when the release with this ADR arrives has run state without a reservation
  commit. For it the check of 2.4 goes by the base commit its run state names. A branch that is
  gone is `Failed`, as for every other. A branch reserved again by the new release starts at a
  commit the FR's work does not contain, and git refuses the push (section 5). The gap of 2.4
  stays only for a branch a person made again by hand at the base commit itself, until those
  FRs are done.

### 2.6 Serial per instance, merged in order by GitHub

- ADR-002 §2.3 no. 1 holds per instance: as long as one of its own FRs is open, an instance
  takes no other. FRs reserved elsewhere do not hold its queue. An FR built in a conversation
  is the instance's own: while it is open, `egon run` in that checkout takes no other (ADR-012
  §2.2).
- So several instances build at the same time, each one FR. This is "build in parallel, merge
  serially" of ADR-002 §2.3 no. 5, across instances, not within one.
- The order of merges is GitHub's. The gate refuses a head that does not contain the base
  (`behind`), the core merges the base in (ADR-002 §2.3 no. 4), a conflict goes to a conflict
  round, and the review after a merge of the base is a full one (ADR-004 §2.7).
- **Overlap:** an instance does not take an FR whose `touches` overlap those of an FR reserved
  elsewhere that lies in `ready/` on the base. It waits and is named with what it waits for,
  like an FR that waits for `depends_on`, and the run takes another FR that is free. This is the
  rule ADR-002 §2.3 no. 5 planned for a wave. An FR reserved elsewhere that is not on the base
  (built from `draft/`) cannot be compared and holds nothing up.
  - **What overlaps** (Boris, 2026-12-19, FR 0028): an entry covers another when both are the
    same, or when it is a folder and the other lies below it. Two FRs overlap when an entry of
    one covers an entry of the other, in either direction: the same file, a file in the other's
    folder, the same folder, a folder in the other's folder. A name that only starts like a
    folder (`src/bill.ts` beside `src/billing/`) does not.
  - **What it saves** is the conflict round: a build session and one of the FR's fix rounds.
    Not the review: whichever FR is merged second is behind the base, and after a merge of the
    base that changes more than FR files the review runs in full, with a conflict or without
    (ADR-004 §2.7). So the rule is not what keeps the base correct, and it may be wrong in both
    directions.
  - **It is wide on purpose.** On egon's own 26 finished FRs (2026-12-19), 296 of 325 pairs
    overlap; counting folders beside files added none, since no FR names folders alone. A
    project whose FRs all name `src/` builds nearly one after the other across its instances.
    `egon next` says what waits for what, and finer `touches` let more be built at the same
    time.
  - **A person is never refused by it:** `egon implement start <id>` and `egon reserve <id>`
    take an FR that overlaps and say which FR elsewhere overlaps it in which entries. There is
    no setting that turns the rule off.

### 2.7 A reservation left behind

- No heartbeat and no takeover. A closed laptop is not a dead run, the commits of a build exist
  only on the machine that made them until the first push, and egon never decides a stop for
  someone else.
- A reservation elsewhere that is older than 24 hours and has no open pull request is named
  once by a run and warned about by `egon doctor`, with its instance and its date. An open
  blocking pull request of the FR (`fr/<id>-block`) counts as one: a block that waits for a
  check or a person keeps its reservation (below) and is not left behind.
  - Built with FR 0028. The age is the date of the reservation commit: a branch without one (an
    earlier release, or made by hand) has no age and is never named. An FR that lies in `done/`
    on the base is merged, not left behind: a person merged its pull request, and the branch
    goes when its instance looks again (found by the code review of FR 0028). GitHub is asked
    for the pull requests of an old reservation only, and a run keeps the answer for 15
    minutes; where GitHub does not answer, the run goes on and `egon doctor` warns that it could
    not ask. A branch under this instance's own name without run state is named as that (2.5),
    not as left behind. `egon status` lists it with "left behind"; nothing is freed or deleted
    by it.
  - **Once per reservation, and over Telegram too** (Boris, 2026-12-19, FR 0029). "Once by a
    run" was kept in the run's memory, and an autonomous run starts again at least every night.
    The run state now remembers which reservation a run of this checkout named, by FR and date,
    and a later run does not say it again, in the terminal, on the page or over Telegram;
    `egon status` and `egon doctor` show it as long as it is there. A reservation of the same FR
    with another date is another one. It is remembered once the notice was handed to the
    channels, so a run that ends in between says it at its next start; a channel that fails to
    send it is not asked again, as with every notice (the event log has `channel-failed`, and
    `egon status` and `egon doctor` still show it). Telegram, which sends no other notice of
    this kind, sends this one from its catalog, with the FR, the instance's name, the date, the
    ways on and where the details are (ADR-008 §2.2): on an autonomous Mac nobody reads the
    terminal. There is no reminder after a time.
- The way out is the owner's: `egon resume <id> --rebuild` or `--block` (ADR-005), or
  `egon implement cancel <id>` (ADR-012 §2.8), on their machine. Where that machine is gone, a
  person deletes `fr/<id>` on origin; then the FR is free. The instance that held it fails at
  its next push (2.4) and keeps its commits.
- **A block keeps the reservation until it is merged** (Boris, 2026-12-18; found by the code
  review of FR 0024, built with FR 0025). `block()` used to delete `fr/<id>` on origin and only
  then open the blocking pull request (ADR-005 §2.2). Until that was merged the FR lay in
  `ready/` without a branch, which is what another instance takes as eligible: it could reserve
  and build an FR that was being blocked. Now the reservation stays on origin until the
  blocking pull request is merged, and `finishBlock` removes it, while it is this instance's
  own; the FR's work is kept on its local branch as before. Where the blocking pull request is
  closed without a merge, `egon resume <id> --block` or `--rebuild` ends it, and the
  reservation goes there.

### 2.8 What stays per instance

- **The lock** (ADR-002 §2.3 no. 6): one run per checkout, as before.
- **Channels** (ADR-008): each instance has its own. One Telegram bot serves one instance: of two
  that poll the same bot, the later wins (`409 Conflict`, checked live on 2026-12-01). Several
  bots may sit in one group, and answers count from the senders each instance registered. An
  autonomous Mac that takes `all` asks over its own channels, whoever's FR it builds; a group
  (ADR-008 §2.2) brings the people together.
- **`verify` on the base** (ADR-002 §2.3 no. 8): each instance checks the base commit itself
  before it starts an FR, so a base another instance broke starts nothing here either.
- **The halt after a red base** (ADR-005 no. 9) is the instance's that merged, as today (Boris,
  2026-12-18). The others go on by what `verify` on the base tells them.
- **IDs of new FRs:** `egon id` looks at the base, the checkout and the branches of origin; two
  drafts written at the same time can still meet, `egon validate` finds that on the base and
  `egon ready` refuses it. Unchanged.

### 2.9 What does not change

- Only HTTP 201 is a reservation. An instance merges only FRs it reserved or, under ADR-012,
  carries on from its own run state.
- The hard rules of `CLAUDE.md`, ADR-005 and ADR-006.
- Every instance of a repository runs the release its base pins (FR 0013), so all of them
  reserve and read reservations the same way.

## 3. Alternatives

| Alternative                                                        | Why not                                                                                                                                                                                               |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An issue on GitHub where instances register and say what they take | Comments are not atomic, so it needs a protocol of its own (write, read back, the earliest wins); the app needs `issues: write` on every installation (ADR-006 §2.3); it doubles what the branch does |
| Tolerate reservations elsewhere, but leave the choice as it is     | Works. Instances keep meeting at the same FR, each time a `pick` session for nothing, and a question goes to whoever won                                                                              |
| Take the owner from the history of the move to `ready/`            | The squash commit carries the pull request's opener; with `identity: app` that is the bot                                                                                                             |
| A second ref that names the owner (`refs/egon/owner/<id>/<name>`)  | Two refs that can disagree; it does not stop a late push onto someone else's reservation; whether GitHub takes such a ref from the app is unchecked                                                   |
| No name at all, only "reserved elsewhere"                          | A lost run state and someone else's FR look the same, and a reservation left behind has nobody to ask                                                                                                 |
| A heartbeat and a takeover after a time limit                      | The other machine may hold commits nobody else has; a sleeping laptop would lose its FR; egon would decide a stop for a person                                                                        |
| A draft pull request at the reservation, as the visible claim      | Drafts exist on GitHub Free only in public repositories (github.com/pricing, read 2026-12-18); CI would run for every reservation                                                                     |
| A service outside GitHub that hands out FRs                        | State outside the repository and GitHub, against ADR-001; one more thing to run                                                                                                                       |

## 4. Consequences

- Two people, or a person and an autonomous Mac, run egon on one repository. Each builds the
  FRs handed to it; nobody fails on someone else's branch.
- A question about an FR goes to the person who moved it to `ready/`, unless an autonomous Mac
  builds it.
- Every FR branch has one commit more, the reservation; it never reaches the base.
- After someone else's merge, an FR in progress catches up and is reviewed in full again. With
  several instances that happens more often than with one; the overlap rule keeps it away from
  FRs that touch the same paths.
- The core changes in `reserve` (the commit), the run loop (what is open), the queue (mine,
  someone else's, elsewhere, overlap), `egon ready` and `egon validate` (`ready_by`), the local
  settings (`take`, `instance`), `egon implement start` (whose FR), `egon doctor`,
  `egon status`, `egon next`, the page and `egon cleanup`.
- Built with FR 0024: `instance` and its default, the reservation commit in `reserve`, the check
  of the own reservation before a push and at every look, and 2.5 with its notices, `egon
  status`, `egon next`, `egon doctor` and the page. `egon cleanup` needed no change: it removes
  nothing on origin. Two things the ADR left open were settled in building it. The reservation
  is left out of the commit checks by its form (one parent, the parent's tree, a reservation's
  message), not only by the run state, since the merge gate has none. And a reservation is read
  relative to `origin/<base>` as the last fetch left it, so `egon doctor` fetches before it
  reads one.
- These change with the build: ADR-001 §2 (the branch reserves and names its instance),
  ADR-002 §2.3 nos. 1, 2, 5 and 7, ADR-003 §2.2 and §2.3, ADR-004 §2.4 nos. 1 and 3, ADR-012
  §2.2, and the index.
- An FR in `ready/` from before has no `ready_by` and is taken by whoever comes first, as today.
- Built with FR 0026: `ready_by` in the front matter, written by `egon ready` as the last line
  of it; `take` in the local settings; the run asks gh once for the name and the login; an FR
  left to someone else is in the queue's view as `others`, named once, and in `egon next` as
  "left to <login>". `egon reserve <id>` then took a named FR whoever's it is, as `egon
  implement start` does; since FR 0033 it keeps to `take`, and only `egon implement start`
  takes a named FR whoever's it is (2.3).

## 5. Decisions and what is left

Decided by Boris on 2026-12-18:

| Point                                      | Decision                                                                               |
| ------------------------------------------ | -------------------------------------------------------------------------------------- |
| Whose FR                                   | the person who moved it to `ready/`; the value is a GitHub login (2.2)                 |
| Attended                                   | `take: mine` is the default (2.3)                                                      |
| An autonomous Mac                          | a setting lets it take the FRs of all: `take: all`, its default (2.3)                  |
| An issue as the exchange                   | not needed: the reservation is atomic already (section 3)                              |
| How the reservation names its instance     | a commit (2.4), not a second ref, and not without a name                               |
| Overlap of `touches`                       | in (2.6); files and folders alike (2026-12-19)                                         |
| When a reservation counts as left behind   | 24 hours without an open pull request, a fixed value (2.7)                             |
| The halt after a red base                  | per instance, as today (2.8)                                                           |
| A person without a `gh` login              | `egon ready` and `take: mine` refuse and say how to log in (2.1)                       |
| Someone else's FR, named in a conversation | `egon implement start` takes it and says whose it is; `take` is about `egon run` (2.3) |

**The live check**, 2026-12-18, in the sandbox (private, the app installed, a ruleset on
`main`), gh 2.106.0, git 2.56.1: a one-off probe with the core's own GitHub client as the app,
on branches below `probe/`, never `fr/<id>`, all removed after.

- **A commit and a ref at it, as the app:** `POST /git/commits` with the base commit as parent
  and the base's tree answered 201. The commit has `<slug>[bot]` as author and `GitHub` as
  committer and is verified. `POST /git/refs` at it answered 201; a second one for the same
  branch answered 422, at another commit and at the same one, and the ref stayed where it was.
  `compare/main...<branch>` said one commit ahead and no file, and gave the message with its
  trailer.
- **Workflows:** a branch created through the API started the workflow `on: push` once, at a
  commit that existed before and at a new one alike, with the app as the actor (a workflow on a
  probe commit, not on `main`). A reservation by commit starts nothing that today's does not.
- **A push after the reservation was removed:**

  | The branch                                              | The push of work begun on the first reservation |
  | ------------------------------------------------------- | ----------------------------------------------- |
  | deleted                                                 | creates it anew (`[new branch]`)                |
  | deleted, reserved again with a commit, same base commit | refused (`! [rejected] … (fetch first)`)        |
  | deleted, made again at the base commit itself, as today | goes through, a fast-forward                    |

  So the commit closes the gap of 2.4, and the core must look at the branch before it pushes:
  git alone does not refuse a branch that is gone.
- **The person's login beside the app:** with the app's token `GET /user` answered 403
  "Resource not accessible by integration"; the same `gh` without the token, attended, answered
  with the person's login.
- **Two instances, run on 2026-12-19** in the open sandbox, as two checkouts on one Mac with
  two names: one held an FR, the other named it as built elsewhere, waited with the FR that
  overlaps it, built a third that was free, and took the waiting one once the first was let go.
  `CLAUDE.md` has what it showed. Not run: two people on two machines, one `mine` and one `all`.

Nothing found in the check changes a decision above.

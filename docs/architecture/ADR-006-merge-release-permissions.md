# ADR-006: Merge, release and permissions

**Status:** Accepted\
**Date:** 2026-11-30\
**Updated:** 2026-12-01, after the concept review;
2026-12-01, decisions for the start of phase 1 (`docs/whats-next.md`);
2026-12-11, the app reads deployments (2.3; ADR-004 §2.2); the remote `uat` in the merge gate
and in catching up (2.1); 2026-12-11, merging on a base without protection (2.1); 2026-12-12,
`.github/actions/` waits as `.github/workflows/` does (2.1); 2026-12-12, an FR that may change the
CI is not taken with the unprotected values (2.1)\
**Author:** Boris, with Claude\
**Decision maker:** Boris\
**Scope:** egon, every project\
**Origin:** adapted from the ADRs of an earlier project; the build process and feature requests
of the first client project

## 1. Context

- The ADRs of the earlier project: automatic merges respect rulesets, branch protection and CI
  checks; critical changes can need a human approval.
- The same ADRs: the gate belongs in the rules of `main`, not in a prompt.
- The client project: squash, one FR one commit one release; a CI job makes the release after
  the merge; a GitHub identity of its own for egon; guardrail paths through CODEOWNERS.
- GitHub Pro is enough for a private repo of a personal account: "Protected branches",
  "Required pull request reviewers" and "Code owners" are listed under Pro (docs.github.com,
  the plans page); checked on another private repository of the owner: branch protection is
  active, the rulesets API answers. Only organizations have bypass lists and "Restrict who can
  push". Private repos get draft PRs only from GitHub Team up.
- **Departure from the earlier project:** there the session turns on auto-merge, and GitHub
  merges. Here egon merges itself with `--match-head-commit`, because that binds the merge to
  the checked commit.

## 2. Decision

### 2.1 Merge

Boris (2026-11-30): That egon merges itself is essential. GitHub's auto-merge is not needed as
long as egon merges when all gates hold. Whether it does is decided by the user with a profile
value:

| `merge`                       | Behavior                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `auto` (default)              | the core merges itself after the merge gate: code PRs, blocking PRs, PRs with its own FRs                   |
| `manual`                      | it halts before the merge (Waiting for Approval) and reports; the human merges. For calibrating             |
| `auto-unprotected`            | like `auto`, on a base without protection too; a PR that touches a path of CODEOWNERS waits for a person    |
| `auto-unprotected-codeowners` | like `auto-unprotected`, and it merges PRs that touch a path of CODEOWNERS too, the agent configuration not |

`auto` applies when attended too (Boris, 2026-12-01): the gate is the check results; only the
core merges.

**`merge: auto` requires that `main` is protected and has at least one required check.**
Otherwise `egon merge` refuses and reports (Waiting for Approval). The first FR of a project,
the one that builds the CI, is therefore always merged by a human.

**Without protection: `auto-unprotected` and `auto-unprotected-codeowners`** (Boris,
2026-12-11). A private repository on GitHub Free cannot protect its base: protected
branches need GitHub Pro there (section 1). For such a project the person may let egon merge all the same, by a value they set on
purpose, not by a switch that stays on unnoticed. The core then enforces itself what the
rules of `main` would:

- **The profile names the checks.** `required_checks` lists at least one check by name (as it
  shows on the PR). The gate wants each of them on the head, completed and green, besides
  "all check runs and statuses green" above. Without the list, `run` refuses the value and
  `doctor` reports it as an error: a repository without CI would otherwise look green, and its
  first FR would be merged untested.
- **Strict stays.** The gate already wants the head to contain `origin/<base>`, and catching up
  runs as above. What protection adds and the core cannot: `--match-head-commit` binds the head,
  not the base. A push to the base between gate and merge lands a combination nobody tested;
  `post_merge` on the base finds it afterwards (stop 9, ADR-005).
- **CODEOWNERS.** Without protection GitHub requires no code owner's review. The core reads
  CODEOWNERS from `origin/<base>` (GitHub's places and order: `.github/`, root, `docs/`) and
  matches the PR's paths against its patterns. With `auto-unprotected` a match waits (Waiting
  for Approval) and a person merges. With `auto-unprotected-codeowners` the core merges it.
- **The agent configuration always waits.** A PR that touches `.claude/`, `CLAUDE.md`,
  `AGENTS.md`, `.mcp.json`, `.github/workflows/` or `.github/actions/` waits for a person with
  both values, with or without CODEOWNERS: that configuration is changed by a human only
  (ADR-005), and without protection nothing at GitHub holds that. `.github/actions/` holds a
  workflow's local actions (`uses: ./.github/actions/…`), through which a PR changes what its
  CI does as much as through a workflow (Boris, 2026-12-12, after the code review of FR 0019).
- **An FR that may change the CI is not taken.** GitHub runs a branch's own workflow files, so
  an FR whose `touches` reach `.github/workflows/` or `.github/actions/` would run its change,
  with whatever token it gives itself, as soon as egon pushes the branch, and nothing at GitHub
  stops that code from pushing to the base. With both values such an FR is refused (named by
  `run`, `egon next` and `egon validate`), and a person builds it; the profile decides, not the
  protection of the moment (Boris, 2026-12-12, FR 0020).
- **A protected base needs neither.** If the base is protected with at least one required
  check, both values behave like `auto`: GitHub's rules and its code owner review apply, and
  `required_checks` is checked as well. The values never weaken a protection that is there.
- **Visible.** `doctor` warns, not errs ("`main` has no protection; egon merges by its own gate
  alone"); the PR description and the notice of the merge say so.

The rest of the gate does not change: an owner checklist waits, `--match-head-commit`, never
`--admin`.

**An FR with an owner checklist is merged by a human, with `merge: auto` too** (Boris,
2026-12-02). The checklist may name steps for before the merge (a secret, a setting), and the
core cannot tell them from steps for after it in free text; merging by itself, it would skip
them. The PR waits (Waiting for Approval) with the checklist in the notice and in its
description (ADR-003 2.3 no. 9); a checklist that says "None." does not count.

**The auto mode classifier is not involved.** It blocks merging a PR that no human has
approved, but it judges only tool calls in Claude sessions. No command that writes to GitHub
is called by a session; push, PR, comment and merge are run by the core (ADR-002).
`/egon:setup` changes no `autoMode` settings.

**`egon merge-gate`** knows three kinds of PR and refuses everything else:

| Kind     | The diff contains                                                           |
| -------- | --------------------------------------------------------------------------- |
| Code     | exactly one FR from `ready/` to `done/`; the other paths per the scope rule |
| Blocking | exactly one FR from `ready/` to `blocked/` with `## Blocked`; nothing else  |
| Own FR   | only files under `ready/` and `draft/` with `origin: agent` (ADR-009)       |

For all: the PR is open, the base is `base` from the profile, the head is the checked commit and
contains `origin/<base>`, no conflict, no pending code owner review, the title per
Conventional Commits, **all check runs and statuses of the head completed and green, not only
the required ones**, no CI skip markers in the title, description and commit messages, every
commit's header line per Conventional Commits. For code PRs also: a review result without open
findings for exactly this commit and, with `remote` in `test_env`, a green `uat` against the
deployment of exactly this commit (ADR-004 §2.2). That holds egon's merge only: a person can
always merge by hand, with a red or missing `uat` too (Boris, 2026-12-11).

**GitHub has the last word** (Boris, 2026-12-01). Under a ruleset, `reviewDecision` stays
empty even when a code owner must approve (live, sandbox PR #12); the core therefore also reads
`mergeStateStatus`, `reviewRequests` and `latestReviews`. If everything above holds and GitHub
still reports `BLOCKED` (after asking a second time a few seconds later):

- a review request is open: Waiting for Approval, the reason names the reviewers;
- a reviewer's latest review is `CHANGES_REQUESTED`: Waiting for Approval with the reason
  "changes requested", no fix round;
- a push has dismissed an approval (`DISMISSED`): Waiting for Approval with a notice, never
  `Failed`. If GitHub does not re-request the code owners itself, the core re-requests the
  reviewers of the dismissed approval after its push (Boris, 2026-12-01);
- otherwise `Failed` with the notice that GitHub blocks for an unnamed reason. Otherwise the
  core would wait for something that never comes: signatures, open conversations, a required
  check that never started, an app without a permission.

`UNKNOWN` (GitHub is still computing): the core asks again a few seconds later and never counts
it as met. `REVIEW_REQUIRED` remains for classic protection.

**Unexpected errors.** `egon run` reports every unexpected error over the channels, with the FR
it was working on, before the run ends; a stop nobody sees is a stalled assembly line.

**Catching up.** If the head does not contain `origin/<base>`, the core merges the base into
the branch, never with a rebase; `verify`, `pr` and the CI run again, with `local` in `test_env`
the cycle of `uat` too, and with `remote` the new head is deployed and tested again
(ADR-004 §2.2). The review runs again if the caught-up commits change anything outside the FR
folder. Otherwise the merge commit counts as checked.

**Conflict while catching up** (Boris, 2026-12-01): a fix round, not `Failed`.

- At the start of the merge, the core records the base SHA (not a later `origin/<base>`),
  merges with its own message and leaves the merge open on conflicts. The round's build session
  resolves and commits the merge (`git commit --no-edit --cleanup=strip`); never
  `merge --abort`, never a rebase.
- Then the core checks strictly: no open merge, no unmerged paths; in the history of HEAD a
  commit with exactly the parents old FR head and base SHA, whose tree differs from the result
  of `git merge-tree --write-tree <old head> <base SHA>` only in the conflict files; in the
  conflict files no line that starts with `<<<<<<<`, `|||||||` or `>>>>>>>` (not `=======`,
  Markdown uses it for headings; no `git diff --check`, which also reports trailing
  whitespace). Otherwise the round is lost: the core discards the open merge and the round's
  commits (unpushed, in its own worktree), the next gate catches up again, and the brief of
  the next round names the reason. `doctor` requires Git ≥ 2.38.
- "Nothing else" applies only to the merge commit. If `verify` is red afterwards (a semantic
  conflict), the session may make further commits within `touches`, as in any fix round; the
  scope check applies as always.
- Lockfiles from `lockfiles` are never resolved by hand: the base's version, then `exec setup`
  regenerates them.
- A conflict in the FR folder stays `Failed` with a notice: these files belong to the core and
  the owner, not to a session. A status move can look to git like a renamed folder (`ready/`
  emptied on the branch, a new FR added there on the base). When the FR folder conflicts only
  through git's detection of renamed folders, the core merges without it. When that detection
  also finds a conflict in the code, which a merge without it would drop, the FR is `Failed`
  as well (Boris, 2026-12-02).
- After a conflict round, the brief of the review names the conflict files and the base commits
  that changed them; the review checks that the intent of the base is kept there.
- The rounds count toward `fix_rounds`; after that, stop condition 7 with the conflict files.

**`egon merge`:** `gh pr merge --squash --match-head-commit <checked sha>` with the subject
(`<title> (#<number>)`) and body of the squash message, both set by the core itself; that way no
commit message reaches `main` unchecked. If a push arrives between gate and merge, GitHub
refuses. Never `--admin`, never a bypass, never an approve by egon; no other command merges.

**Author on `main`** (Boris, 2026-12-01): With `identity: app` the app is the author of the
squash commit (`<slug>[bot]`), no `--author-email`. A session built it, the app merged it; the
owner's approval is in the PR, and `(#<number>)` in the title leads there. That way
`git log --author` shows what egon delivered.

Who is the last barrier depends on the identity:

| Identity                                              | Barrier on red checks                                                                                                               |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| GitHub App                                            | GitHub, through the rules of `main`; the merge gate as well                                                                         |
| User's login (attended)                               | GitHub too: the owner's bypass takes effect only with `--admin` (checked live), which the core never passes; the merge gate as well |
| Either, base without protection (`auto-unprotected*`) | the merge gate alone: a fault in the gate merges red code, and nothing at GitHub stops it                                           |

### 2.2 Rules on `main` (the project's task, a checklist in egon)

- PR required, required checks, squash only, no force push; tags `v*` only for the release
  workflow, where the project wants it that way.
- CODEOWNERS with a required review by the owner for the guardrail paths: workflows, gate
  configuration, **the whole `.claude/` folder, `CLAUDE.md`, `AGENTS.md`, `.mcp.json`**, in the
  client project also `docs/architecture/` and `docs/contracts/`. A PR that touches them and
  whose FR names them in `touches` waits (Waiting for Approval); after the approval the merge
  gate runs again and the core merges.
- **Ruleset instead of classic protection** (Boris, 2026-12-01): rules for `main` as a ruleset
  with a bypass only for the owner (role Admin, mode "pull requests only"); the app has no
  bypass. Otherwise the same: PR, 0 approvals, code owner review, required check, strict,
  squash only.
  **Plus `dismiss_stale_reviews_on_push: true`** (Boris, 2026-12-01, after the run with the
  target models): without it, the owner's approval survived the push of a conflict resolution
  in `contracts/`, and the core merged a change the owner had never seen. If `main` requires a
  code owner review and a push does not dismiss approvals (ruleset or classic protection),
  `doctor` treats that as an error, and `run` refuses `merge: auto`: a human merges. The rule
  lives at GitHub, not in the core.
  **Every catch-up dismisses the approval**, not only a changed diff: per GitHub's docs
  ("Available rules for rulesets", rule "Require a pull request before merging", option
  "Dismiss stale pull request approvals when new commits are pushed"), the rule also dismisses
  when the merge base changes, and names "Update branch" as a trigger; confirmed live on
  2026-12-01 (sandbox, PR #25: a catch-up without a conflict, the approval dismissed). An
  earlier assumption that the rule dismisses only on a changed diff was wrong.
  `require_extra_approval_for_unattributed_changes` is not the cause: it applies only to
  Copilot PRs without a human requester and has no effect with 0 approvals.
  **Decision** (Boris, 2026-12-01): the required check stays strict, stale approvals are
  dismissed. GitHub cannot tell a clean merge commit from one with hidden changes, and a
  non-strict check would merge untested combinations. Consequence for projects: if `main`
  moves between the request and the merge of a code owner FR, a new approval is needed; egon
  then re-requests it itself and reports it.
  Reason: "For admins too" never protected against the owner's login, because an admin can
  change the protection himself. The real boundary is that the app has no bypass. The owner
  brings his own changes to the agent configuration in through the bypass instead of loosening
  the protection. **Checked live** (2026-12-01, sandbox, `identity: user`): with a bypass in the
  mode "pull requests only", GitHub refuses `gh pr merge --squash` without `--admin` ("the
  base branch policy prohibits the merge"), with a pending as with a red required check
  (`mergeStateStatus: BLOCKED`); the bypass takes effect only explicitly (`--admin`, the bypass
  button). Because the core never passes `--admin`, GitHub protects even with `merge: auto`
  under `identity: user` and a bypass; the warning of `doctor` intended for this is dropped.
- `egon doctor` reads `protected` and `required_status_checks` through
  `GET /branches/<base>` and the rulesets through `GET /rules/branches/<base>`, and reports what
  is missing. Without "Administration" the app cannot read more, and the gate needs no more. It
  sets nothing.

### 2.3 Identity

Decided by Boris (2026-11-30): **attended with the user's login, autonomous with a GitHub
App.** The identity is a profile value (ADR-003): `identity: user` means no requirement (the
login when attended, the app when autonomous), `identity: app` means the app, attended too.

- **The user's login, attended only:** `gh` with the user's login. No setup. PRs appear under
  his name; egon then writes no FRs with `origin: agent`.
- **A project can require `app`**, attended too. The client project does: its CI tells the
  owner and egon apart by the PR author, and the owner has a bypass. When attended, the app
  separates the authorship, not the permissions of the process (ADR-002 2.5).
- **GitHub App**, as Copilot uses one. Commits and PRs as `<name>[bot]`, permissions only on
  the repos where it is installed, tokens valid for one hour. The app belongs to the user's
  account and later moves into an organization without changes. **Permissions:** write
  Contents, Pull requests and Workflows; read Checks, Commit statuses, Deployments and
  Metadata; no webhook, no admin. Deployments (Boris, 2026-12-11): the state and URL of the
  test system the CI/CD deployed a commit to (ADR-004 §2.2); an app made before asks its owner
  to add the permission, and the installation to accept it. `egon doctor` asks for it only in
  a project with `remote` in `test_env`: a project without it must not fail on a permission it
  never uses, and the daemon of an autonomous project loads only once doctor passes
  (ADR-010 §2.2). Whether reading the CI logs also needs "Actions: read" is checked by
  `egon doctor` with a probe token. With "Workflows" the app can change workflows; CODEOWNERS
  protects against that. With "Contents" it can create tags; the project's tag rule protects
  against that. It is not in CODEOWNERS and cannot approve guardrail PRs itself.
- Rejected: a machine account (a second account with e-mail and 2FA, new in every
  organization) and the Claude GitHub App (runs in Actions with API tokens instead of locally
  on the subscription).
- Claude always runs on the login of the human who operates egon (subscription).

### 2.4 Setting up the GitHub App

**Principle** (Boris, 2026-12-01): one app per account or organization, one private key per
machine; `identity: user` needs no app. If the repo belongs to an organization, the app
belongs to the organization too, not to a person: `/egon:setup` then opens the form at
`https://github.com/organizations/<org>/settings/apps/new`, otherwise at
`https://github.com/settings/apps/new`, both with the same URL parameters (GitHub docs,
"Registering a GitHub App using URL parameters"); `doctor` reads the type of the repository's
owner and names the URL. Once the key is stored, `doctor` shows its fingerprint
`SHA256:<base64>`, computed as in GitHub's docs ("Verifying private keys": SHA-256 over the
public key as DER, base64), for comparison on the app's page; the owner can delete keys there
that no machine uses.

**Phase 1: a checklist instead of the manifest flow.** `/egon:setup` opens the form prefilled
through URL parameters (see above) or prints a checklist (name, permissions per 2.3, no
webhook). The user creates the app, generates the private key and names the file; he installs
the app on the repo through its page. The core finds the installation with
`GET /repos/<owner>/<repo>/installation` and fetches the installation tokens with
`POST /app/installations/{id}/access_tokens` (valid for 1 hour). `egon doctor` checks the
permissions and a probe token.

The key lives in the Keychain of the user egon runs as; without a logged-in session, as a file
with mode 0600 in that user's home.

Implementation (Boris, 2026-12-01):

- **One app per owner, one private key per machine** (GitHub allows several, each revocable on
  its own). Another repo joins through the installation, without a new app.
- **Values per machine** in `egon.local.md`: `app_id` (in quotes) and `app_key: keychain`,
  symmetrical to `claude_token: keychain`. Later, for phase 3, `file:<path>` with mode 0600,
  for the key and the token, because the autonomous user has no unlocked Keychain.
- **Import:** `egon app-key import <file>`. The core encodes the key in base64 and passes it on
  stdin to `security -i`, never as an argument; then it checks it with a JWT and `GET /app`,
  names the app and only then offers to delete the file. The setup skill only suggests the
  command; the model never reads the key.
- **JWT:** RS256 with `node:crypto`, as `Authorization: Bearer` as documented, through a small
  fetch wrapper (`core/wrap/http.ts`), in memory only; `gh api` sets `token`, and a header of
  its own would show in the process arguments. After that everything runs through `gh` with the
  installation token as `GH_TOKEN` in the env, limited to the repo and reused in memory until 5
  minutes before it expires.
- **The Keychain protects against backups and accidents, not against processes of the same
  user.** The separation comes with the session user in phase 3 (ADR-002 2.5).
- `egon doctor` checks the app, the key (`GET /app`), the installation, the token's
  permissions against 2.3, and with a probe whether CI logs are readable ("Actions: read").

**Later: the manifest flow.** The core shows a local page that sends the manifest as a form to
`https://github.com/settings/apps/new` (POST, field `manifest`, plus `state`), and exchanges the
returned code through `POST /app-manifests/{code}/conversions` for the app ID and key. Not
established and to be checked first: whether the redirect may point to
`http://localhost:<port>`, and what happens without a `hook_attributes` block.

### 2.5 Release and deployment

- The release is the project's business (a CI job after the merge), not egon's.
- After every merge by egon, including that of a blocking PR, the core waits until all check
  runs of the merge commit on `main` have completed (`limits.post_merge_minutes`), fetches the
  tags and calls `post_merge` with `EGON_MERGE_SHA`. A red run on `main` is stop condition 9,
  even without `post_merge`.
- egon never triggers deployments.

### 2.6 Updating egon in a project: `egon update`

A person runs `egon update` in a clone (Boris, 2026-12-02). One step at a time, and run again
for the next:

- When the base pins a release this clone does not run, it installs it with Claude Code's own
  commands (`claude plugin marketplace add <repo>@<tag> --scope project`, then
  `claude plugin update egon@egon --scope project`) and checks `installed_plugins.json`
  afterwards. If `marketplace add` only re-sorted the keys of `.claude/settings.json`, the
  committed bytes go back. The marketplace is registered per machine; the other clones on the
  machine run `egon update` too.
- When a newer release tag exists than the pin, it opens a pull request `chore: pin egon <tag>`
  from the branch `chore/pin-egon-<tag>` that changes the `ref` of the egon marketplace in
  `.claude/settings.json` and nothing else, with a link to the changes. **This is the one
  change to the agent configuration egon makes**: a person starts it, the PR changes only the
  pin, and a code owner merges it; egon never merges it (`.claude/` is under CODEOWNERS). An
  open PR for the tag is named instead of a second one. An open pin PR of its own for an older
  tag is superseded: closed with a word that names the new one, its branch deleted (Boris,
  2026-12-04).
- After installing, the clone's checkout follows the base where that is safe (on the base
  branch, no uncommitted change, a fast-forward), as `run` does after a merge; otherwise it
  says why and that `git pull` brings the pin. The core's checkout of an autonomous project
  has nobody to run `git pull` (2026-12-04).
- It takes the run lock and is refused inside a session, like every writing command.

### 2.7 Never

Touch prod; trigger or re-run workflows by hand; create releases; push tags (the core pushes
only `fr/<id>`, the branch of a blocking PR, that of a pin PR, 2.6, and `docs/fr-<id>-ready` of
`egon ready`, ADR-003 2.3); push secrets; CI skip markers in commits,
titles or descriptions; force push; `reset --hard`, `clean`, `restore` on someone else's
changes; change the rules of `main`; answer a session's question.

## 3. Consequences

- Human review moves from the single PR to `main` and to the releases, except for CODEOWNERS
  paths.
- For calibrating, the owner still looks at the first FRs: `merge: manual`.
- Still open with the owner for the client project: a private repo, the GitHub App per the
  checklist, the release key, the rules on `main` after its first FR.

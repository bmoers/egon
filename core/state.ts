// The run state under <git common dir>/egon/ (ADR-001 §2). For folders, branches and PRs
// it is a log; for four values it is the only source: fix rounds, the reviewed commit with
// its result, tests_commit, and the halt of the queue. Nothing here is ever reset to zero.
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Failure } from './errors.ts';
import { operationOf } from './local.ts';
import type { Repo } from './repo.ts';
import type { Screen } from './shots.ts';

export const STATE_VERSION = 1;

/** One record of a profile command run through `exec`. */
export interface CommandRecord {
  readonly name: string;
  /** HEAD of the worktree when the command ran. */
  readonly sha: string;
  /** Whether the worktree had no changes when the command started. */
  readonly clean: boolean;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly at: string;
  readonly log: string;
}

/** Agent configuration in untracked and ignored files: path → sha256, after setup. */
export type AgentConfigBaseline = Readonly<Record<string, string>>;

/** Stages and statuses of ADR-001 §2.3. Failed and Waiting… exist only here, never as folders. */
export type Stage = 'build' | 'review' | 'deploy';
/** What a pull request that waits needs from a person: an approval, after which egon merges, or the merge itself (ADR-006 §2.1). */
export type Need = 'approval' | 'merge';

export type Status = 'running' | 'waiting_input' | 'waiting_approval' | 'failed' | 'blocked' | 'complete';

export type SessionKind = 'pick' | 'build' | 'review';

/** Tokens by kind, summed over the models of a session (modelUsage, forked skills included). */
export interface TokenUsage {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
}

/** What a session loaded, from its init event (ADR-002 §2.5); doctor shows it. */
export interface SessionLoaded {
  readonly cliVersion: string;
  readonly model: string;
  readonly permissionMode: string;
  /** Plugin sources: `egon@inline`, `<name>@builtin`, … */
  readonly plugins: readonly string[];
  readonly skills: readonly string[];
  readonly agents: readonly string[];
  readonly mcpServers: readonly string[];
  /** Anything beyond egon and Claude Code's built-ins. */
  readonly unexpected: readonly string[];
}

export interface SessionRecord {
  readonly kind: SessionKind;
  /** The session ID the core chose; a resume keeps it. */
  readonly id: string;
  /** Fix round the session belongs to; 0 for the first build. */
  readonly round: number;
  readonly startedAt: string;
  readonly endedAt?: string;
  /** Starts and resumes of this session. */
  readonly runs?: number;
  /** done, question or stop as the session reported it; failed when it gave no result. */
  readonly outcome?: 'done' | 'question' | 'stop' | 'failed';
  /** Why it failed, when it did. */
  readonly failure?: string;
  /** Tokens from the result of claude -p, over all runs (ADR-003 §2.3 no. 11). */
  readonly tokens?: number;
  /** The same by kind, over all runs. */
  readonly usage?: TokenUsage;
  /** Cost at list price over all runs, a guide only (on a subscription nothing is billed). */
  readonly costUsd?: number;
  /** Sum of `duration_ms` of every call: the session's own time, without the wait for an answer. */
  readonly durationMs?: number;
  readonly brief?: string;
  /** The stream-json output of every run, appended. */
  readonly log?: string;
  readonly loaded?: SessionLoaded;
  /** The skills the core expects of it (SessionRequest.skills) that it ran, over all runs. */
  readonly skills?: readonly string[];
  /** The session this one continues: a fix round's build forks the build session before it (ADR-004 §2.7). */
  readonly continues?: string;
  /**
   * The totals Claude Code last reported for this session. They run on over its history, its
   * parent's included, so the figures above are the difference to `inherited` (FR 0027).
   */
  readonly totals?: SessionTotals;
  /** For a session that continues another: that one's totals when it was continued. */
  readonly inherited?: SessionTotals;
}

/** Tokens and cost as Claude Code totals them over a session's history. */
export interface SessionTotals {
  readonly tokens: number;
  readonly usage: TokenUsage;
  readonly costUsd?: number;
}

/** What an answer to a question about a red check does, in the order of its options. */
export type CiAction = 'rerun' | 'round' | 'block';

/**
 * A red check the core cannot explain or fix by itself, put to a person (ADR-008 §2.1, Boris
 * 2026-12-14): the core asks it, no session. The PR stays open until the answer.
 */
export interface CiQuestion {
  /**
   * `unread`: a red job's log could not be read; `rounds`: the fix rounds are used up and red CI
   * is what is left; `unchanged`: a fix round for red CI ended without a commit.
   */
  readonly why: 'unread' | 'rounds' | 'unchanged';
  /** The commit whose checks are red. */
  readonly sha: string;
  /** The red checks: name, link and the lines of their logs, or why there are none. */
  readonly checks: readonly QuotedRecord[];
  /** Check run IDs of the red GitHub Actions jobs: a re-run gives a job a new one. */
  readonly runIds: readonly number[];
  /** What each option does, in the order of the question's options. */
  readonly actions: readonly CiAction[];
  /** The fix round the question comes after. */
  readonly round: number;
  /** What the build session of that round said: its summary, or the stop it reported. */
  readonly session?: { readonly summary?: string; readonly stop?: { readonly condition: string; readonly evidence: string; readonly needed: string } };
}

/** What an answer to a question about a red `uat` on the test system does, in the order of its options. */
export type UatAction = 'again' | 'round' | 'block';

/**
 * A red `uat` on the test system with the fix rounds used up, put to a person (ADR-004 §2.7,
 * FR 0038): the core asks it, no session. The PR stays open until the answer.
 */
export interface UatQuestion {
  /** The commit `uat` was red on. */
  readonly sha: string;
  /** The test system it ran against. */
  readonly url: string;
  readonly deployment: number;
  readonly environment: string;
  /** How `uat` ended, for example `exit code 1`. */
  readonly ended: string;
  /** For a round's brief: how it ended and the output's lines, with the secrets of uat replaced. */
  readonly quoted: QuotedRecord;
  /** The pull request whose comment holds those lines. */
  readonly pr: string;
  /** What each option does, in the order of the question's options. */
  readonly actions: readonly UatAction[];
  /** The fix rounds the FR has used. */
  readonly round: number;
  /** The comment that says that egon asks is on the PR; until then egon tries again. */
  readonly commented?: true;
}

/** What an answer to a question about findings of the review does, in the order of its options. */
export type FindingsAction = 'round' | 'block';

/**
 * Findings of the review with the fix rounds used up, put to a person (ADR-004 §2.7, FR 0046): the
 * core asks it, no session. The reviewed commit is on the PR, which stays open until the answer.
 */
export interface FindingsQuestion {
  /** The commit the review found them on. */
  readonly sha: string;
  /** For a round's brief: the open findings, and the `polish` ones that ride along. */
  readonly findings: NextRound['findings'];
  /** What each option does, in the order of the question's options. */
  readonly actions: readonly FindingsAction[];
  /** The fix rounds the FR has used. */
  readonly round: number;
  /** The comment that says that egon asks is on the PR; until then egon tries again. */
  readonly commented?: true;
}

/** The session ID of a question the core asks itself. */
export const CORE_QUESTION = 'core';

export interface QuestionRecord {
  /** The session that asked; `core` (CORE_QUESTION) for a question of the core about a red check, a red remote `uat` or findings of the review. */
  readonly session: string;
  readonly stage: Stage;
  /** When the session asked; answer_hours count from here, also across runs. */
  readonly askedAt: string;
  /** When the core sent it to the channels; a new run does not send it again. */
  readonly sentAt?: string;
  /** Per channel, the message the question went out as (telegram: its message_id). */
  readonly refs?: Readonly<Record<string, string>>;
  readonly text: string;
  readonly context: string;
  readonly options: readonly string[];
  /** A question of the core about a red check, with what it needs to act on the answer. */
  readonly ci?: CiQuestion;
  /** A question of the core about a red `uat` on the test system, with the same. */
  readonly uat?: UatQuestion;
  /** A question of the core about findings of the review, with the same. */
  readonly findings?: FindingsQuestion;
  readonly answer?: {
    readonly text: string;
    readonly sender: string;
    /** Who answered, by the name in the settings (a Telegram group's people). */
    readonly by?: string;
    readonly channel: string;
    readonly at: string;
  };
  /** Ended without an answer: a person merged or closed the FR's pull request (ADR-008 §2.1). */
  readonly ended?: { readonly at: string; readonly why: QuestionEnd };
}

/** What a person did with the FR's pull request that ended the question about the FR. */
export type QuestionEnd = 'merged' | 'closed';

/** The question of an FR that waits for an answer: neither answered nor ended. */
export function openQuestion(state: Pick<FrState, 'questions'>): QuestionRecord | undefined {
  return state.questions.find((q) => !q.answer && !q.ended);
}

/**
 * The last question about a red remote `uat` whose answer a run did not carry out any more, since it
 * broke on the way (GitHub refused a call of the block). Every answer carried out leaves its trace:
 * `uat` again forgets the red result, a round raises the counter, a block ends the run state.
 */
export function unappliedUat(state: Pick<FrState, 'questions' | 'uatRemote' | 'fixRound'>): (QuestionRecord & Required<Pick<QuestionRecord, 'uat' | 'answer'>>) | undefined {
  const last = [...state.questions].reverse().find((q) => q.uat);
  if (!last?.uat || !last.answer) return undefined;
  const red = state.uatRemote?.ok === false && state.uatRemote.sha === last.uat.sha;
  return red && state.fixRound === last.uat.round ? { ...last, uat: last.uat, answer: last.answer } : undefined;
}

/**
 * The same for a question about findings of the review: a round raises the counter, a block ends the
 * run state, so an answer at the counter it was asked at was not carried out.
 */
export function unappliedFindings(state: Pick<FrState, 'questions' | 'fixRound'>): (QuestionRecord & Required<Pick<QuestionRecord, 'findings' | 'answer'>>) | undefined {
  const last = [...state.questions].reverse().find((q) => q.findings);
  if (!last?.findings || !last.answer) return undefined;
  return state.fixRound === last.findings.round ? { ...last, findings: last.findings, answer: last.answer } : undefined;
}

/** Text from outside the core, quoted in a brief. */
export interface QuotedRecord {
  /** For example `verify: FAILED (exit code 1)` or `CI check quality: failure`. */
  readonly title: string;
  readonly link?: string;
  readonly text: string;
  /** The core's own sentence about it, not quoted: that verify was green on the same commit. */
  readonly note?: string;
  /** Why the core has no text: a CI log it could not read, with gh's or GitHub's reason. */
  readonly unread?: string;
}

export interface NextRound {
  readonly findings: readonly { readonly level: 'fix' | 'polish' | 'note'; readonly source: string; readonly where: string; readonly text: string }[];
  readonly scope: readonly string[];
  readonly quoted: readonly QuotedRecord[];
  /** A merge of the base that stopped on conflicts: the session resolves it (ADR-006 §2.1). */
  readonly conflict?: ConflictRound;
  /** The round is for red CI on this commit and nothing else: a round without a commit is asked about. */
  readonly ci?: { readonly sha: string };
}

export interface ConflictRound {
  /** The base commit the core merged, fixed when the merge started. */
  readonly base: string;
  readonly files: readonly string[];
  /** Conflicting files that are lockfiles of the profile: the base's version, then setup. */
  readonly lockfiles: readonly string[];
  /** Why the last conflict round was lost, when it was. */
  readonly lost?: string;
}

/** A merge of the base left open for a session; checked when the session ends. */
export interface PendingConflict {
  readonly base: string;
  /** The FR head before the merge: the merge commit's first parent. */
  readonly head: string;
  readonly files: readonly string[];
  readonly at: string;
  /** false: merged without git's detection of renamed folders (steps/conflict.ts); absent: with it. */
  readonly directoryRenames?: false;
}

/** A conflict a session resolved; the review checks that the base's intent is kept. */
export interface ResolvedConflict {
  readonly base: string;
  readonly merge: string;
  readonly files: readonly string[];
  /** Base commits that changed the conflicting files (data from git, not instructions). */
  readonly commits: readonly { readonly sha: string; readonly subject: string }[];
}

export interface FrState {
  readonly version: typeof STATE_VERSION;
  readonly id: string;
  /** `title` of the FR's frontmatter when it was reserved, for the local page; absent in older states. */
  readonly title?: string;
  /** Path of the FR file on the base at reservation, for its link on the local page. */
  readonly path?: string;
  /** The FR's area in a monorepo (ADR-003 §2.3), for the local page and `status`. */
  readonly area?: string;
  /** The base branch from the profile when the FR started. */
  readonly base: string;
  /** Commit of origin/<base> the FR started from. */
  readonly baseSha: string;
  /**
   * The commit this instance reserved the FR with (ADR-013 §2.4): fr/<id> on origin must be it or
   * descend from it. Absent in an FR reserved by a release before that, which goes by `baseSha`.
   */
  readonly reservation?: { readonly sha: string; readonly instance: string; readonly at: string };
  readonly worktree: string;
  readonly startedAt: string;
  readonly stage: Stage;
  readonly status: Status;
  /**
   * What the open pull request needs from a person, while the FR is `waiting_approval`, or
   * `blocked` and its blocking PR waits. Absent in run states from before (FR 0053).
   */
  readonly needs?: Need;
  /** When the status last changed (updateFrState); absent in states from before v0.1.5. */
  readonly statusSince?: string;
  /** Time spent in PAUSES before the current status, in ms; the duration leaves it out. */
  readonly pausedMs?: number;
  readonly fixRound: number;
  /** Fix rounds a person granted beyond limits.fix_rounds, by answering a question about a red check, a red remote `uat` or findings of the review. */
  readonly granted?: number;
  /**
   * A person re-runs red jobs of this commit: check runs with these IDs count as not run yet,
   * until GitHub has a new attempt of them. Since `at`.
   */
  readonly rerun?: { readonly sha: string; readonly ids: readonly number[]; readonly at: string };
  readonly testsCommit?: string;
  readonly verified?: { readonly sha: string; readonly at: string };
  /**
   * The cycle of the stage local was green on this commit (ADR-004 §2.2), in this fix round, with
   * the images of these screens in EGON_SHOTS: the review compares exactly those, from that
   * round's folder (ADR-007 §2.5), even when the base changed the screens since. Names only.
   */
  readonly uatLocal?: { readonly sha: string; readonly at: string; readonly round?: number; readonly screens?: readonly Screen[] };
  /** The remote `uat` ran on this commit against the deployment's URL (ADR-004 §2.2); the gate wants it green. */
  readonly uatRemote?: { readonly sha: string; readonly ok: boolean; readonly url: string; readonly deployment: number; readonly at: string };
  /** The commit finalize made: FR in done/, notes appended. The review runs on it. */
  readonly finalized?: { readonly sha: string; readonly at: string };
  /** The review result for exactly this commit (ADR-006 §2.1); file in the FR's state dir. */
  readonly reviewed?: { readonly sha: string; readonly at: string; readonly file: string; readonly clean: boolean; readonly title?: string };
  /** What the next build session gets in its brief: findings that sent the FR back. */
  readonly next?: NextRound;
  /** What the last fix round was for, kept when its build is done; a follow-up review gets it. */
  readonly lastRound?: NextRound;
  /** An open merge of the base, waiting for the session of the current round. */
  readonly conflict?: PendingConflict;
  /** Why the last conflict round was lost; the next conflict round's brief says it. */
  readonly conflictLost?: string;
  /** Heads of lost conflict rounds, kept as refs/egon/dropped/<id>/<sha> for `git show`. */
  readonly dropped?: readonly { readonly sha: string; readonly at: string; readonly reason: string }[];
  /** Conflicts resolved on this branch; their files and base commits go to the review. */
  readonly conflicts?: readonly ResolvedConflict[];
  /** Red output of `pr` with the last title; it goes to the next review as well. */
  readonly prRed?: QuotedRecord;
  /** `pr` ran green with this title on this commit. */
  readonly prCheck?: { readonly sha: string; readonly title: string };
  /** post_merge ran for this merge commit; a new run does not run it again (after a halt). */
  readonly postMerged?: { readonly sha: string; readonly ok: boolean };
  /** The highest level of /code-review so far; it never sinks within an FR. */
  readonly reviewLevel?: 'low' | 'medium' | 'high';
  /** Why pick chose this FR, for the PR description. */
  readonly pick?: { readonly reason: string };
  /** What each build session said it built, by round, for the PR description (ADR-011 §2.4). */
  readonly built?: readonly { readonly round: number; readonly summary: string }[];
  readonly pr?: { readonly number: number; readonly url: string };
  /**
   * `lost`: its reservation on origin is gone or someone else's now (ADR-013 §2.4); the way on is to let the FR go here.
   * `was`: what the FR was when the same unexpected end made it Failed (FR 0058), where `egon resume`
   * brings back something else than `running`: `blocked`; `complete`, a finished FR back in ready/
   * that could not be reserved; or `unreserved`, one without any run state before.
   */
  readonly failure?: { readonly at: string; readonly message: string; readonly lost?: true; readonly was?: 'blocked' | 'complete' | 'unreserved' };
  /**
   * The stop that blocked the FR (FR 0001): its condition, what it takes to continue, and the
   * blocking PR; the card of a blocked FR shows it. It says something only while `status` is
   * `blocked`: `finishBlock` moves the run state aside, and an FR back in ready/ starts a new
   * one. Absent in run states from before.
   */
  readonly stop?: { readonly condition: string; readonly needed: string; readonly pr: { readonly number: number; readonly url: string } };
  /**
   * The stop a block is carrying out (ADR-005 §2.2, FR 0043), from before it changes anything until
   * the write that says `blocked`. A run that finds it carries it out before anything else of the FR.
   * `sha` is the blocking commit, noted before it is pushed: by it alone a later try of this stop
   * knows fr/<id>-block on origin as its own (FR 0050).
   */
  readonly stopping?: { readonly condition: string; readonly evidence: string; readonly needed: string; readonly since: string; readonly sha?: string };
  readonly agentConfigBaseline?: AgentConfigBaseline;
  /**
   * Built in a person's conversation, `/egon:implement` (ADR-012): no build session ever starts
   * for it. A round without a hand-over waits for the person.
   */
  readonly conversation?: Conversation;
  readonly sessions: readonly SessionRecord[];
  readonly questions: readonly QuestionRecord[];
  readonly commands: readonly CommandRecord[];
  /** The last command of the profile the core ran that changed the clone's uncommitted files (exec.ts, FR 0058). */
  readonly cloneChangedBy?: string;
}

/** An FR built in conversation (ADR-012 §2.2): who started it, where its text comes from, the last hand-over. */
export interface Conversation {
  /** The person's login, as `gh` names it. */
  readonly by: string;
  readonly at: string;
  /**
   * Repository-relative path of the FR file the branch moves to done/: where it lies on the base,
   * or, for a draft of the checkout alone, where it lies there. Its text is kept as `fr.md`.
   */
  readonly path: string;
  /** The FR file in the person's checkout the text comes from, if there is one (drafts.ts settles it). */
  readonly local?: string;
  /** The last hand-over by `egon implement finish`: the round and the clone's commit it took. */
  readonly handedIn?: { readonly round: number; readonly sha: string; readonly at: string };
}

/** Whether the person handed the FR over for its current round (ADR-012 §2.4). */
export function handedIn(state: FrState): boolean {
  return state.conversation?.handedIn?.round === state.fixRound;
}

/** Fix rounds an FR may have: `limits.fix_rounds`, and those a person granted by answering a question of the core's. */
export function roundsAllowed(state: Pick<FrState, 'conversation' | 'granted'>, fixRounds: number): number {
  // In conversation the person is present and decides when to stop (ADR-012 §2.6).
  if (state.conversation) return Number.POSITIVE_INFINITY;
  return fixRounds + (state.granted ?? 0);
}

/** The state of an FR the moment it is reserved: Build / Running, nothing counted yet. */
export function initialFrState(fields: {
  readonly id: string;
  readonly base: string;
  readonly baseSha: string;
  readonly reservation?: FrState['reservation'];
  readonly worktree: string;
  readonly startedAt: string;
  readonly agentConfigBaseline?: AgentConfigBaseline;
  readonly conversation?: Conversation;
}): FrState {
  return {
    version: STATE_VERSION,
    ...fields,
    stage: 'build',
    status: 'running',
    fixRound: 0,
    sessions: [],
    questions: [],
    commands: [],
  };
}

export function frStateDir(repo: Repo, id: string): string {
  return join(repo.stateDir, 'fr', id);
}

export interface StateModes {
  readonly dir: number;
  readonly file: number;
  /** A file that runs, such as docker's credential helper. */
  readonly exec: number;
}

/**
 * Modes of the run state. Attended the core's alone. Autonomous the agent's group reads it,
 * never writes it (ADR-010 §2.4): the session's settings and brief, and what its own commands
 * read through EGON_STATE, lie there; the group is the project's, core and agent only.
 */
export function stateModes(repo: Repo): StateModes {
  return operationOf(repo) === 'autonomous' ? { dir: 0o750, file: 0o640, exec: 0o750 } : { dir: 0o700, file: 0o600, exec: 0o700 };
}

/** A folder of the run state, with the modes `stateModes` names for every folder it makes. */
export function stateDirOf(repo: Repo, dir: string): string {
  mkdirSync(dir, { recursive: true, mode: stateModes(repo).dir });
  return dir;
}

/**
 * Autonomous, the run state a version before this one left private becomes the group's to read
 * (live, 2026-12-04: the agent could not read the session's settings). Links are left alone;
 * the group never gets write.
 */
export function shareRunState(repo: Repo): void {
  const modes = stateModes(repo);
  const walk = (path: string): void => {
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      chmodSync(path, modes.dir);
      for (const name of readdirSync(path)) walk(join(path, name));
    } else if (st.isFile()) chmodSync(path, st.mode & 0o100 ? modes.exec : modes.file);
  };
  walk(repo.stateDir);
}

/** Writes a file atomically: a reader sees the old or the new content, never half. */
export function writeAtomic(path: string, content: string | Buffer, mode = 0o600): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, content, { mode });
  renameSync(temp, path);
}

export function readFrState(repo: Repo, id: string): FrState | undefined {
  const path = join(frStateDir(repo, id), 'state.json');
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Failure(`cannot read ${path}: ${(error as Error).message}`);
  }
  let state: FrState;
  try {
    state = JSON.parse(text) as FrState;
  } catch (error) {
    throw new Failure(`run state ${path} is not valid JSON: ${(error as Error).message}`);
  }
  if (state.version !== STATE_VERSION || state.id !== id) {
    throw new Failure(`run state ${path} has version ${String(state.version)} for ${String(state.id)}`);
  }
  return state;
}

export function writeFrState(repo: Repo, state: FrState): void {
  const dir = frStateDir(repo, state.id);
  stateDirOf(repo, dir);
  writeAtomic(join(dir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`, stateModes(repo).file);
}

/**
 * `now` is needed when the change moves the status: the time of the change is kept, and a
 * pause that ends is added to `pausedMs`.
 */
export function updateFrState(repo: Repo, id: string, change: (state: FrState) => FrState, now?: Date): FrState {
  const current = readFrState(repo, id);
  if (!current) throw new Failure(`no run state for FR ${id}`);
  let next = change(current);
  if (next.status !== current.status) {
    if (!now) throw new Failure(`FR ${id}: status ${current.status} -> ${next.status} without a time`);
    const since = statusStart(current);
    const paused = PAUSES.includes(current.status) && since ? Math.max(0, now.getTime() - Date.parse(since)) : 0;
    next = { ...next, statusSince: now.toISOString(), pausedMs: (current.pausedMs ?? 0) + paused };
  }
  // What a wait needs ends with the wait.
  if (next.needs !== undefined && next.status !== 'waiting_approval' && next.status !== 'blocked') {
    const { needs: _over, ...rest } = next;
    next = rest;
  }
  writeFrState(repo, next);
  return next;
}

/** The pull request a person has to act on, and how; undefined while the FR waits for nobody there. */
export interface PersonWait {
  readonly needs: Need;
  readonly blocking: boolean;
  readonly url?: string;
}

export function personWait(s: FrState): PersonWait | undefined {
  // A wait an earlier release recorded says nothing of it: an approval, as it was shown then.
  if (s.status === 'waiting_approval') return { needs: s.needs === 'merge' ? 'merge' : 'approval', blocking: false, ...(s.pr ? { url: s.pr.url } : {}) };
  if (s.status === 'blocked' && s.needs && s.stop) return { needs: s.needs, blocking: true, url: s.stop.pr.url };
  return undefined;
}

/**
 * What the person does, and what goes on after it: for `egon status` and `egon watch`. A blocked
 * FR has no hand-over left: `egon implement finish` does not go on with it, only `egon run`.
 */
export function waitStep(s: FrState, wait: PersonWait): string {
  const what = `${wait.needs === 'merge' ? 'merge' : 'approve'} the ${wait.blocking ? 'blocking ' : ''}pull request${wait.url ? ` (${wait.url})` : ''}`;
  return `${what}; egon run goes on after it${s.conversation && !wait.blocking ? `, or in the conversation egon implement finish ${s.id}` : ''}`;
}

/**
 * Statuses in which nobody works on the FR: Failed, a question, an approval or a merge by hand,
 * blocked. Their time is no part of the FR's duration (Boris, 2026-12-02).
 */
const PAUSES: readonly Status[] = ['failed', 'waiting_input', 'waiting_approval', 'blocked'];

/** When the current status began; states from before v0.1.5 know it only for Failed. */
function statusStart(s: FrState): string | undefined {
  return s.statusSince ?? (s.status === 'failed' ? s.failure?.at : undefined);
}

/** Seconds the FR was worked on: since its start, without pauses, up to its completion. */
export function activeSeconds(s: FrState, now: Date): number {
  const since = statusStart(s);
  const end = since && (PAUSES.includes(s.status) || s.status === 'complete') ? Date.parse(since) : now.getTime();
  return Math.max(0, (end - Date.parse(s.startedAt) - (s.pausedMs ?? 0)) / 1000);
}

/** The profile as read from origin/<base> when the FR started; it holds for the whole FR. */
export function saveProfileSnapshot(repo: Repo, id: string, bytes: Buffer): void {
  const dir = frStateDir(repo, id);
  stateDirOf(repo, dir);
  writeAtomic(join(dir, 'profile.md'), bytes, stateModes(repo).file);
}

export function readProfileSnapshot(repo: Repo, id: string): Buffer | undefined {
  try {
    return readFileSync(join(frStateDir(repo, id), 'profile.md'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * The FR's text as the person handed it over (ADR-012 §2.2): an FR built in conversation is read
 * from here, not from ready/ on the base, where it need not be.
 */
export function saveFrSnapshot(repo: Repo, id: string, bytes: Buffer): void {
  const dir = frStateDir(repo, id);
  stateDirOf(repo, dir);
  writeAtomic(join(dir, 'fr.md'), bytes, stateModes(repo).file);
}

export function readFrSnapshot(repo: Repo, id: string): Buffer | undefined {
  try {
    return readFileSync(join(frStateDir(repo, id), 'fr.md'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** A directory for the logs of one FR. */
export function logDir(repo: Repo, id: string): string {
  return stateDirOf(repo, join(frStateDir(repo, id), 'logs'));
}

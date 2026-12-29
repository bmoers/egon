// `egon run` (ADR-002): the loop of the core, without a model. It reconciles first, then
// works the queue FR by FR until nothing can be taken or a state waits for a person
// (approval, halt, Failed); a question it waits out itself (ADR-008). Truth comes from GitHub,
// then git, then the run state, which is the only source for its four values (ADR-001).
// Every step checks first whether it has happened already, so a new run picks up anywhere.
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { during, RunActivities } from './activity.ts';
import { agentExecGap, agentOf, hostProject, prepareAgent } from './agent.ts';
import { localEnvProblem } from './local-env.ts';
import { nextTryAt, triesOf, verifyBase } from './base-verify.ts';
import { writeBrief, type ReviewBriefMode } from './brief.ts';
import { notifyAll, awaitAnswer, endQuestion, SAID_AGAIN, type BaseThen, type Channel, type ChannelAnswer, type Look, type Notice, type Waiting } from './channels.ts';
import { hashFile } from './checks/agent-config.ts';
import { MESSAGES, type Messages } from './i18n.ts';
import { changedPaths, head, mergeBase } from './checks/range.ts';
import { donePath } from './checks/scope.ts';
import { verifyFr } from './checks/verify.ts';
import type { Ctx } from './context.ts';
import { frFileUrl } from './dashboard.ts';
import { EgonError, errorText, Failure, Refused, runIt, UsageError } from './errors.ts';
import { execProfileCommand, tail, type ExecResult } from './exec.ts';
import { evidenceItems, ownerChecklist, SECTION, testIds, type Fr } from './fr.ts';
import { openFr, readyFrAt, type FrContext } from './frctx.ts';
import { baseProtection, checksOf, isProtectedForMerge, requiredChecksOf, waitForChecks } from './github/ci.ts';
import type { GitHub } from './github/client.ts';
import { loadLocal, operationOf, readClaudeToken } from './local.ts';
import type { LookAgain, Sleep } from './look.ts';
import { hasStage, isUnprotectedMerge, type Profile } from './profile.ts';
import { downInstance, guardInstance, runCycle, uatTimeoutMs } from './cycle.ts';
import { queueView } from './queue.ts';
import { fetchOrigin, loadBaseProfile, remoteFrBranches, type Repo } from './repo.ts';
import { forgetLanded } from './aside.ts';
import { settleMovedDrafts } from './drafts.ts';
import { claudeConfigDir, installPinned, otherPin, runningRelease } from './steps/update.ts';
import { changedLines, reviewLevel, reviewMode, securityReview, type ReviewMode } from './review-level.ts';
import { findingLines, findingsComment, findingsEvidence, openFindings, prBody, readReview, reviewComment, roundFindings, saveReview } from './review-result.ts';
import { catchUpMessage, dropRound, resolutionProblem, resolved, startMerge } from './steps/conflict.ts';
import { specPathsOf } from './specs.ts';
import { SpecsNotApplied } from './steps/specs.ts';
import { appendEvent, clearActivity, clearLastFailure, clearWatch, readElsewhere, readHalt, readLastFailure, readLock, setElsewhere, setLastFailure, setWatch, type ElsewhereFr, type Halt, type LastFailure } from './runstate.ts';
import type { BuildDone, ReviewDone, StopReport } from './schemas.ts';
import { runSession, settingsLocalPath, type RunStart, type SessionOutcome, type SessionRequest } from './session-run.ts';
import { oneLine } from './text.ts';
import { CORE_QUESTION, handedIn, initialFrState, openQuestion, readFrState, roundsAllowed, shareRunState, unappliedFindings, unappliedUat, updateFrState, writeFrState, type CiAction, type CiQuestion, type FindingsAction, type FindingsQuestion, type FrState, type Need, type NextRound, type PendingConflict, type QuestionEnd, type QuotedRecord, type QuestionRecord, type SessionKind, type SessionRecord, type UatAction, type UatQuestion } from './state.ts';
import { ciComment, ciEvidence, quotedEvidence, redChecks, type RedChecks } from './steps/red-ci.ts';
import { block, finishBlock, lastWriteCut, prLeft, putAway, readBlockState, recordStop } from './steps/block.ts';
import { finalize } from './steps/finalize.ts';
import { handIn, rememberHandedFile, type HandedIn } from './steps/implement.ts';
import { finish, leftLine } from './steps/finish.ts';
import { merge, type PersonNeed } from './steps/merge.ts';
import { postMerge } from './steps/post-merge.ts';
import { publish, titleProblem } from './steps/publish.ts';
import { remoteUat, uatComment, uatEvidence } from './steps/remote-uat.ts';
import { doneAt, releaseFr, unblock } from './steps/release.ts';
import { branchesElsewhere, leftBehind, oldReservation } from './elsewhere.ts';
import { StartRefused, whoIsHere } from './instance.ts';
import { reservationProblem } from './reservation.ts';
import { reserve } from './steps/reserve.ts';
import { designBrief, missingShots, prepareShots, ScreensMissing, screensOf, shotPairs } from './shots.ts';
import { loadFrSet } from './store.ts';
import { baseCloneProblem, followCore, openConflictMerge, resetWork, workMergeOpen } from './work.ts';
import { projectLevel, releaseHostLevel } from './host/level.ts';
import { daemonLabel, defaultSystem } from './host/system.ts';
import { liveSession } from './live-session.ts';
import { busyClaim, CHECK_RETRY_MS, readToolsSeen, toldMajors, readToolsStatus, toolsAttention, toolsLayout, toolsLine, toolsNews, writeToolsSeen, type BusyClaim, type HostBehind, type ToolsNews, type ToolsSeen, type ToolsStatus } from './tools.ts';
import { readVmStatus, vmLayout, vmLow, type VmStatus } from './vm.ts';
import { Keychain } from './wrap/keychain.ts';
import { run as runProcess, Stopping, throwIfStopping } from './wrap/proc.ts';

/** What a run needs from outside; tests replace each. */
export interface RunDeps {
  readonly channels: readonly Channel[];
  /** The language of the person (i18n.ts). */
  readonly m: Messages;
  /** Ends early when the signal aborts (the watch pause, FR 0007). */
  readonly sleep: Sleep;
  /** While watching: the local page's "Look again now" ends the pause (FR 0007). */
  readonly look?: LookAgain;
  readonly pollSeconds: number;
  /** Seconds between two looks at GitHub while run watches (ADR-002 §2.3). */
  readonly watchSeconds: number;
  /** One pass only, whatever egon.local.md says (egon run --once). */
  readonly once?: boolean;
  /** Tests: true ends the watch after a pause, as Ctrl-C does for a person. */
  readonly stopWatching?: () => boolean;
  readonly newId: () => string;
  readonly connect: (profile: Profile) => Promise<GitHub>;
  readonly readToken: () => Promise<string>;
  /** Where the secrets of uat are, attended (ADR-004 §2.2); the login Keychain unless a test gives one. */
  readonly keychain?: Keychain;
  /**
   * The version of egon when it runs as an installed release (FR 0013): the run refuses when the
   * base pins another one. Undefined from a working tree, where a person develops egon.
   */
  readonly installedRelease?: string;
  /**
   * Autonomous, the daemon follows a raised pin itself (ADR-010, Boris 2026-12-06): it installs
   * exactly that release in its clone and ends, and launchd starts the new one. Tests replace it.
   */
  readonly installPinned?: (profile: Profile) => Promise<string[]>;
  /** Autonomous: the tools of the Mac (ADR-010 §2.10). Tests replace them; without, nothing of it runs. */
  readonly tools?: ToolsDeps;
}

export interface ToolsDeps {
  /** The nightly job's last report. */
  readonly report: () => ToolsStatus | undefined;
  /** The version of the claude on the PATH; undefined when it does not answer. */
  readonly claudeVersion: () => Promise<string | undefined>;
  /** One real session as egon's sessions run (egon doctor --live). */
  readonly liveCheck: (token: string, profile: Profile) => Promise<{ readonly ok: boolean; readonly detail: string }>;
  /** The version of Homebrew's node on the PATH, which launchd starts the daemon on. */
  readonly nodeVersion: () => Promise<string | undefined>;
  /** The level this project is set up at by egon host install, and the level this release needs (§2.11). */
  readonly hostLevel: () => { readonly level: number; readonly need: number } | undefined;
  /** The last night of egon's Docker VM (§2.12); absent where the run never reads it. */
  readonly vmReport?: () => VmStatus | undefined;
  /** The version of the git the core calls; undefined when it does not answer. */
  readonly gitVersion: () => Promise<string | undefined>;
  /** One fetch of origin as the run makes every one (§2.10); throws when it does not pass. */
  readonly gitCheck: () => Promise<void>;
}

/** The first version in a tool's answer to --version: 2.1.332 of "2.1.332 (Claude Code)". */
const versionIn = (text: string): string | undefined => /([0-9]+\.[0-9]+\.[0-9]+)/.exec(text)?.[1];

const release = (version: string | undefined): { installedRelease?: string } => (version === undefined ? {} : { installedRelease: version });

/**
 * Why an installed release must not run (FR 0013): the base pins another version. A merged pin
 * PR changes what the base expects; this process is still the old code until egon update.
 */
async function pinRefusal(ctx: Ctx, repo: Repo, base: string, deps: RunDeps): Promise<{ message: string; pinned: string; running: string } | undefined> {
  const other = await otherPin(ctx, repo, base, deps.installedRelease);
  return other && { message: deps.m.pinMismatch(base, other.pinned, other.running), ...other };
}

export function defaultDeps(ctx: Ctx, repo: Repo, channels: readonly Channel[], connect: RunDeps['connect'], m: Messages = MESSAGES.en): RunDeps {
  return {
    channels,
    m,
    sleep: (ms, signal) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      }),
    pollSeconds: 30,
    watchSeconds: 120,
    newId: () => randomUUID(),
    connect,
    readToken: async () => readClaudeToken(new Keychain(ctx.config.env), loadLocal(repo).settings, ctx.config.env['USER'] ?? ''),
    ...release(runningRelease(ctx.config.pluginRoot, claudeConfigDir(ctx))),
    installPinned: (profile) => installPinned(ctx, repo, profile),
    tools: {
      report: () => readToolsStatus(toolsLayout(ctx.config.hostRoot).status),
      claudeVersion: async () => {
        const r = await ctx.claude.run(['--version'], { cwd: repo.main, env: { PATH: ctx.config.env['PATH'] ?? '', HOME: ctx.config.env['HOME'] ?? '', DISABLE_AUTOUPDATER: '1' }, timeoutMs: 60_000 });
        return r.code === 0 ? versionIn(r.stdout) : undefined;
      },
      liveCheck: async (token, profile) => {
        const live = await liveSession(ctx, repo, profile, loadLocal(repo).settings, token);
        // Autonomous, nothing beyond egon may load (ADR-010 §2.10): that fails the check too.
        return { ok: live.ok && live.unexpected.length === 0, detail: live.detail };
      },
      nodeVersion: async () => {
        const r = await runProcess('node', ['--version'], { env: { PATH: ctx.config.env['PATH'] ?? '' }, timeoutMs: 30_000 });
        return r.code === 0 ? versionIn(r.stdout) : undefined;
      },
      // Only a project in the VM hears of its night: one without instance has nothing to do with it.
      vmReport: () => {
        const name = hostProject(repo.main, ctx.config.hostRoot);
        const l = vmLayout(ctx.config.hostRoot);
        return name !== undefined && existsSync(join(l.projects, `${name}.json`)) ? readVmStatus(l.status) : undefined;
      },
      gitVersion: async () => {
        // A git that cannot be started does not answer either.
        const r = await ctx.git.run(['--version'], { cwd: repo.main, timeoutMs: 60_000 }).catch(() => undefined);
        return r?.code === 0 ? versionIn(r.stdout) : undefined;
      },
      // The app's token comes with it, as with every call of the run's that reaches origin.
      gitCheck: () => fetchOrigin(ctx, repo),
      hostLevel: () => {
        const name = hostProject(repo.main, ctx.config.hostRoot);
        return name === undefined ? undefined : { level: projectLevel(defaultSystem().launchDaemons, daemonLabel(name)), need: releaseHostLevel(ctx.config.pluginRoot) };
      },
    },
  };
}

export type RunEnd =
  | 'idle'
  | 'waiting_approval'
  | 'halted'
  | 'failed'
  | 'base_red'
  | 'closed'
  | 'refused'
  | 'updated'
  /** An FR built in a person's conversation waits for them (ADR-012 §2.4). */
  | 'conversation';

export interface RunResult {
  readonly end: RunEnd;
  readonly message: string;
  /** With `waiting_approval`: what the pull request needs from a person (FR 0053). */
  readonly needs?: Need;
}

/** What one FR came to: on to the next, or the run ends. */
type Driven = { readonly next: true } | ({ readonly next: false } & RunResult);

const NEXT: Driven = { next: true };

interface Run {
  /** Every notice of the run goes here; while watching, one the last look sent is left out or, when due, a repeat. */
  readonly notify: (n: Notice) => Promise<void>;
  readonly ctx: Ctx;
  readonly repo: Repo;
  readonly deps: RunDeps;
  readonly start: RunStart;
  readonly gh: GitHub;
  /** The run waits and looks again where it would end (ADR-002 §2.3); not with --once. */
  readonly watching: boolean;
  /** FRs whose instance this run has cleaned up at their first step (ADR-004 §2.2). */
  readonly downed: Set<string>;
  /** Driven by `egon implement finish` for one FR (ADR-012 §2.4): no queue goes on after it. */
  readonly conversation?: boolean;
  /** What an autonomous run says to the Mac while it is busy with an FR (ADR-010 §2.10). */
  readonly busy?: BusyClaim;
}

/** The FRs with run state, by status; ignores the archived states of blocked FRs. */
export function frStates(repo: Repo): FrState[] {
  const dir = join(repo.stateDir, 'fr');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^[0-9]{4}$/.test(name))
    .map((id) => readFrState(repo, id))
    .filter((s): s is FrState => s !== undefined);
}

/** Refusals before anything happens: halt, and FRs on Failed. */
export function runRefusal(repo: Repo): string | undefined {
  const halt = readHalt(repo);
  if (halt) {
    const how = halt.rerun?.length ? `Fix the cause, re-run the failed jobs (${halt.rerun.join('; ')}), then run egon resume` : 'After fixing it, run egon resume';
    return `the queue has been halted since ${halt.at}: ${halt.reason}. ${how}`;
  }
  const failed = frStates(repo).filter((s) => s.status === 'failed');
  if (failed.length > 0) {
    return failed.map((s) => `FR ${s.id} has been Failed since ${s.failure?.at ?? '?'}: ${s.failure?.message ?? ''}. After fixing it, run egon resume ${s.id}`).join('\n');
  }
  return undefined;
}

/** Where a person sees the details: autonomous the run state is the core user's (ADR-010). */
function seeStatus(m: Messages, repo: Repo, again: boolean): string {
  if (operationOf(repo) === 'autonomous') return again ? m.seeHostStatusDaemon : m.seeHostStatus;
  return again ? m.seeStatusRunAgain : m.seeStatus;
}

/** The run, inside the lock the caller holds for its whole length. */
export async function runQueue(outer: Ctx, repo: Repo, deps: RunDeps, lockTakenOver?: string): Promise<RunResult> {
  // What it is doing now goes into the run state, whichever step does it (FR 0054).
  const ctx: Ctx = { ...outer, activities: new RunActivities(outer, repo) };
  // Every unexpected error reaches the channels before the run ends: a stop nobody sees is a
  // stalled factory (Boris, 01.12.2026). The error itself still ends the run.
  const at: Where = { streak: takeStreak(repo) };
  const busy = busyClaim(repo, ctx.config.hostRoot);
  try {
    // What a killed run left: this one holds the lock now, and is not busy yet.
    busy?.clear();
    forgetActivity(repo);
    const result = await work(ctx, repo, deps, at, busy, lockTakenOver);
    // An end of its own: an earlier unexpected one is over.
    clearLastFailure(repo);
    return result;
  } catch (error) {
    // Stopped by a signal (shutdown.ts): no unexpected error, nothing to tell or keep.
    if (error instanceof Stopping) throw error;
    // No name for this checkout, or no login for take: mine (ADR-013 §2.1, §2.3): a start
    // condition with its ways out, for the
    // person at the terminal; nothing unexpected to tell the channels or to keep.
    if (error instanceof StartRefused) throw error;
    const text = errorText(error).split('\n').map((l) => l.trim()).filter((l) => l !== '').join('; ').slice(0, 600);
    // Started again by launchd a few minutes later, an autonomous run may end the same way: said
    // once, and kept for egon status (second Mac, 2026-12-05). Attended, a person started it and
    // hears it every time; what cannot be read is said again.
    const before = (() => {
      try {
        return readLastFailure(repo);
      } catch {
        return undefined;
      }
    })();
    const autonomous = operationOf(repo) === 'autonomous';
    // On one FR the same end is counted; so often in a row, no further start will get past it, and
    // the FR waits for a person like every Failed one (FR 0058).
    const times = at.fr === undefined ? 0 : at.streak?.fr === at.fr && at.streak.message === text ? at.streak.times + 1 : 1;
    if (at.fr !== undefined && times >= SAME_ENDS && failStuck(ctx, repo, at.fr, text, at.reserving)) {
      await notifyAll(ctx, repo, deps.channels, { event: 'failed', fr: at.fr, line: deps.m.unexpectedFailed(at.fr, times, text), next: deps.m.fixThenResume(at.fr, autonomous) });
      throw error;
    }
    const next = failureRecord(autonomous, before, { message: text, ...(at.fr ? { fr: at.fr } : {}) }, ctx.now());
    try {
      setLastFailure(repo, { ...next.record, ...(times > 0 ? { times } : {}) });
    } catch {
      // The notice below still goes out; the error itself ends the run.
    }
    if (next.say) {
      const line = next.still ? deps.m.unexpectedStill(next.still, text) : deps.m.unexpected(text);
      await notifyAll(ctx, repo, deps.channels, { event: 'failed', ...(at.fr ? { fr: at.fr } : {}), line, next: seeStatus(deps.m, repo, true), ...(next.still ? { since: next.still } : {}) });
    }
    throw error;
  } finally {
    // Whatever ended it; on a signal the cleanup of egon run does the same.
    busy?.clear();
  }
}

/** How many same unexpected ends in a row on one FR make it Failed (FR 0058). */
const SAME_ENDS = 3;

/** The ends in a row before this run: the FR, the message and how many. */
type Streak = Required<Pick<LastFailure, 'fr' | 'message' | 'times'>>;

/**
 * How the runs before this one ended, taken off the record while this one goes: a run that waits
 * or ends in any other way, killed too, leaves no count, and the next same end is the first.
 */
function takeStreak(repo: Repo): Streak | undefined {
  try {
    const last = readLastFailure(repo);
    if (last?.times === undefined || last.fr === undefined) return undefined;
    const { times, ...rest } = last;
    setLastFailure(repo, rest);
    return { fr: last.fr, message: last.message, times };
  } catch {
    // Only a count hangs on it; the run says what it cannot read where it needs it.
    return undefined;
  }
}

/**
 * Makes the FR a run keeps ending on Failed, and the count is over: its run state holds the error
 * from here on. An FR that could not even be reserved gets a run state for it. False where that
 * cannot be written: the end is then told and kept like the ones before.
 */
function failStuck(ctx: Ctx, repo: Repo, id: string, message: string, reserving: Where['reserving']): boolean {
  try {
    const now = ctx.now();
    const failure = { at: now.toISOString(), message };
    if (reserving && readFrState(repo, id) === undefined) {
      const fresh = initialFrState({ id, ...reserving, worktree: join(repo.worktreesDir, id), startedAt: failure.at });
      writeFrState(repo, { ...fresh, status: 'failed', failure: { ...failure, was: 'unreserved' } });
    } else {
      updateFrState(repo, id, (s) => ({ ...s, status: 'failed', failure: { ...failure, ...(s.status === 'blocked' || s.status === 'complete' ? { was: s.status } : {}) } }), now);
    }
    clearLastFailure(repo);
    return true;
  } catch {
    return false;
  }
}

/** How often the same unexpected end is said again while it lasts: once a day. */
const REMIND_MS = 24 * 60 * 60 * 1000;
/** How long the run keeps GitHub's answer on the pull requests of an old reservation elsewhere (ADR-013 §2.7). */
const LEFT_RECHECK_MS = 15 * 60 * 1000;

/**
 * What an unexpected end leaves in the run state, and whether it goes to the channels. Attended,
 * always: a person started the run. Autonomous, launchd starts it again every few minutes: the
 * same end (message and FR) is said once, then once a day while it lasts (`still` names since
 * when), so a stalled daemon is neither noise nor forgotten (second Mac, 2026-12-05).
 */
export function failureRecord(
  autonomous: boolean,
  before: LastFailure | undefined,
  now: Pick<LastFailure, 'message' | 'fr'>,
  at: Date,
): { readonly record: LastFailure; readonly say: boolean; readonly still?: string } {
  const same = before !== undefined && before.message === now.message && before.fr === now.fr;
  const since = same ? (before.since ?? before.at) : at.toISOString();
  const said = same ? (before.said ?? before.at) : undefined;
  // A date that cannot be read counts as never said: a reminder too many, never silence for good.
  const saidAt = said === undefined ? Number.NaN : Date.parse(said);
  const say = !autonomous || Number.isNaN(saidAt) || at.getTime() - saidAt >= REMIND_MS;
  return {
    record: { at: at.toISOString(), ...(now.fr ? { fr: now.fr } : {}), message: now.message, since, ...(say ? { said: at.toISOString() } : said ? { said } : {}) },
    say,
    ...(autonomous && same && say ? { still: since } : {}),
  };
}

/** Where the run is, for an unexpected error. */
interface Where {
  /** The FR it is working on. */
  fr?: string;
  /** While that FR is being reserved, what it would start from: it may have no run state yet. */
  reserving?: { readonly base: string; readonly baseSha: string };
  /** The same ends in a row before this run; over once it waits. */
  streak: Streak | undefined;
}

/** Ends that watching waits out (Boris, 2026-12-02); halt, Failed and refusals still end the run. */
const WATCHED: ReadonlySet<RunEnd> = new Set(['idle', 'waiting_approval', 'base_red', 'closed', 'conversation']);

/**
 * Notices while watching: a look at GitHub every few minutes finds the same state again, and the
 * person hears about it once. A notice the look before sent is left out, until this look has
 * sent something new: then what follows is news again. A state that waits for a person
 * (SAID_AGAIN) is said again every `repeatMinutes` while the looks find it, as a repeat with
 * since when (ADR-008 §2.3).
 */
class QuietRepeats {
  /** notify_repeat, once the local settings are read. */
  repeatMinutes = Number.POSITIVE_INFINITY;
  readonly #m: Messages;
  #before = new Set<string>();
  #now = new Set<string>();
  #changed = false;
  /** The states that last, by the key of their notice: the first notice, and when it went out first and last. */
  readonly #lasting = new Map<string, { readonly first: Notice; readonly since: string; sent: number }>();
  /** The open FRs this look has not come to; undefined while it has not even listed them. */
  #ahead: Set<string> | undefined;

  constructor(m: Messages) {
    this.#m = m;
  }

  /** What goes out for this notice: itself, a repeat of the one before it, or nothing. */
  next(n: Notice, at: Date): Notice | undefined {
    const key = `${n.event}|${n.fr ?? ''}|${n.line}`;
    this.#now.add(key);
    const news = this.#changed || !this.#before.has(key);
    const state = this.#lasting.get(key);
    const due = state !== undefined && at.getTime() - state.sent >= this.repeatMinutes * 60_000;
    if (!news && !due) return undefined;
    // A repeat that is only due is no news: what follows it in this look stays quiet.
    if (news) this.#changed = true;
    if (state) {
      state.sent = at.getTime();
      return { ...state.first, line: this.#m.unchangedSince(state.first.line, state.since), since: state.since };
    }
    if (SAID_AGAIN.has(n.event)) this.#lasting.set(key, { first: n, since: at.toISOString(), sent: at.getTime() });
    return n;
  }

  /** The look has listed the open FRs; an FR that is not among them waits for nobody any more. */
  lists(open: Iterable<string>): void {
    this.#ahead = new Set(open);
  }

  /** The look comes to this FR. */
  comesTo(fr: string): void {
    this.#ahead?.delete(fr);
  }

  /**
   * A look ended in a pause: its notices are the ones not to repeat in the next. A state it did
   * not find is over, unless the look never came to its FR: a wait before that (the pin, a local
   * env file) says nothing of the pull request, which still waits. A halt is read at every look.
   */
  pause(): void {
    for (const [key, { first }] of this.#lasting) {
      const missed = first.event === 'waiting_approval' && (this.#ahead === undefined || this.#ahead.has(first.fr ?? ''));
      if (!this.#now.has(key) && !missed) this.#lasting.delete(key);
    }
    this.#ahead = undefined;
    this.#before = this.#now;
    this.#now = new Set();
    this.#changed = false;
  }
}

/** The notice of a halt: when the queue halts, and at each look of the run that lives on. */
function haltNotice(m: Messages, halt: Halt): Notice {
  return { event: 'halted', fr: halt.fr, line: halt.reason, next: halt.rerun?.length ? m.rerunThenResume(halt.rerun.join('; ')) : m.fixBaseThenResume };
}

async function work(ctx: Ctx, repo: Repo, deps: RunDeps, at: Where, busy: BusyClaim | undefined, lockTakenOver?: string): Promise<RunResult> {
  const quiet = new QuietRepeats(deps.m);
  const notify = async (n: Notice) => {
    // An FR got somewhere (merged, waits for an approval, stopped, the queue halted after a
    // merge): the run is past an earlier unexpected end, which egon status no longer shows
    // (second Mac, 2026-12-06: FR 0002 merged, and status still named the end before it). Info,
    // failed and waiting say nothing of that; watching clears it as well.
    if (n.event !== 'failed' && n.event !== 'waiting' && n.event !== 'info' && n.event !== 'tools' && n.event !== 'started') clearLastFailure(repo);
    const said = quiet.next(n, ctx.now());
    if (said) await notifyAll(ctx, repo, deps.channels, said);
  };
  const m = deps.m;
  clearWatch(repo);
  if (lockTakenOver) await notify({ event: 'info', line: m.lockTakenOver(lockTakenOver), next: m.nothingToDo });

  // egon.local.md is read once, here (ADR-004 §2.3).
  const local = loadLocal(repo);
  quiet.repeatMinutes = local.settings.notifyRepeat;
  // Autonomous, launchd starts a run that ended again five minutes later, and each start would
  // say the same again: a refusal or an end is waited out instead, said once, and looked at
  // again like watching (ADR-010 §2.6). `egon host do resume` stops the daemon for the person.
  const autonomous = local.settings.operation === 'autonomous';
  // What waits for a person about the Mac's tools is said at every start, into the daemon's log
  // too, so it is not lost (ADR-010 §2.10).
  if (autonomous && deps.tools) for (const line of toolsAttention(m, deps.tools.report(), toolsLayout(ctx.config.hostRoot), behindOf(deps.tools))) ctx.out.print(line);
  const pause = async (end: RunEnd, message: string) => {
    // Until the next look nothing is at work: the Mac may change its tools (ADR-010 §2.10).
    busy?.clear();
    // As far as watching again: an earlier unexpected end is over.
    clearLastFailure(repo);
    at.streak = undefined;
    const since = ctx.now();
    setWatch(repo, { since: since.toISOString(), next: new Date(since.getTime() + deps.watchSeconds * 1000).toISOString(), end, message });
    quiet.pause();
    if (deps.look) await deps.look.pause(deps.watchSeconds * 1000, deps.sleep);
    else await deps.sleep(deps.watchSeconds * 1000);
    clearWatch(repo);
  };

  for (;;) {
    const refusal = runRefusal(repo);
    if (!refusal) break;
    // Without a halt, the refusal is the FRs that are Failed: they wait for egon resume.
    const waiting: Waiting | undefined = readHalt(repo) ? undefined : { for: 'failed_frs', frs: frStates(repo).filter((s) => s.status === 'failed').map((s) => s.id) };
    await notify({ event: waiting ? 'waiting' : 'halted', line: refusal.split('\n')[0] ?? refusal, next: seeStatus(m, repo, false), ...(waiting ? { waiting } : {}) });
    if (!autonomous || deps.once) return { end: 'refused', message: refusal };
    await pause('refused', refusal);
    if (deps.stopWatching?.()) return { end: 'refused', message: refusal };
  }

  const start: RunStart = {
    local: local.settings,
    localHash: local.hash,
    settingsLocalHash: hashFile(settingsLocalPath(repo)),
    token: await deps.readToken(),
  };

  // Who this checkout is among the instances on the repository (ADR-013 §2.1); attended without a
  // name, or without a login for take: mine, the run refuses here, before it prepares or fetches
  // anything.
  const here = await whoIsHere(ctx, repo, start.local);
  const instance = here.instance;
  // With take: mine, the login whose FRs this run takes by itself (ADR-013 §2.3).
  const mine = here.take === 'mine' ? here.login : undefined;

  // What an earlier run of the agent left ends, and its folders are there (ADR-010 §2.5).
  await prepareAgent(ctx, agentOf(ctx, repo, start.local));
  // Autonomous, the agent's group reads the run state (§2.4), also what a version before left.
  if (start.local.operation === 'autonomous') shareRunState(repo);

  // A new git passes one fetch before the run calls origin with it (ADR-010 §2.10). Every look
  // below asks again; a start has no run yet to wait with, so it waits here.
  if (autonomous && deps.tools) {
    for (;;) {
      const unchecked = await gitGate({ ctx, repo, deps, notify }, deps.tools);
      if (!unchecked) break;
      if (deps.once) return { end: 'refused', message: unchecked };
      await pause('refused', unchecked);
      if (deps.stopWatching?.()) return { end: 'refused', message: unchecked };
    }
  }

  await fetchOrigin(ctx, repo);
  // As far as the pin needs it: a release that cannot read a newer profile must still follow the
  // pin to the release that can (below); it refuses the profile only after that.
  const { profile } = await loadBaseProfile(ctx, repo, { forPin: true });
  // Watching (ADR-002 §2.3): where the run would end with nothing to do now, it waits and looks
  // again; undefined means go on, a result means end.
  // Autonomous always watches: an end would only make launchd start it again.
  const watching = !deps.once && (start.local.watch || autonomous);
  const run: Run = { notify, ctx, repo, deps, start, gh: await deps.connect(profile), watching, downed: new Set(), ...(busy ? { busy } : {}) };
  const settle = async (end: RunEnd, message: string, needs?: Need): Promise<RunResult | undefined> => {
    const result: RunResult = { end, message, ...(needs ? { needs } : {}) };
    if (!watching || (!WATCHED.has(end) && !autonomous)) return result;
    await pause(end, message);
    return deps.stopWatching?.() ? result : undefined;
  };

  // The refused FRs last named while others were taken, so each set is said once.
  let namedRefused = '';
  // The same for FRs reserved elsewhere, and for this instance's reservations without run state
  // (ADR-013 §2.5).
  let namedElsewhere = '';
  let namedLost = '';
  // And for FRs left to the person who moved them to ready/ (ADR-013 §2.3).
  let namedOthers = '';
  // For FRs that wait for an overlapping FR built elsewhere (ADR-013 §2.6).
  let namedOverlap = '';
  // A reservation elsewhere that looks left behind (ADR-013 §2.7) is named once per reservation,
  // not once per run: an autonomous run starts again every night, and each start would say it
  // again over Telegram (FR 0029). So the run begins with what an earlier one named, kept in the
  // run state, by FR and date: a reservation of the same FR with another date is another one.
  const reservation = (f: ElsewhereFr) => `${f.id} ${f.since ?? ''}`;
  const toldLeft = new Set<string>((readElsewhere(repo)?.frs ?? []).filter((f) => f.told).map(reservation));
  // What GitHub said of an old reservation's pull requests, kept for a while: the run looks at
  // the queue far more often than that answer changes.
  const judged = new Map<string, { readonly since: string | undefined; readonly left: boolean; readonly at: number }>();
  const isLeft = async (f: ElsewhereFr, ref: string, features: string): Promise<boolean> => {
    if (f.mine || !oldReservation(f, ctx.now())) return false;
    const at = ctx.now().getTime();
    const known = judged.get(f.id);
    if (known && known.since === f.since && at - known.at < LEFT_RECHECK_MS) return known.left;
    try {
      const left = await leftBehind(run.gh, f, ctx.now(), () => doneAt(ctx, repo, ref, features, f.id));
      judged.set(f.id, { since: f.since, left, at });
      return left;
    } catch (error) {
      // Only a notice hangs on the answer: the run goes on with what it knew, says so in its
      // log, and asks again after the same while.
      if (!(error instanceof Failure)) throw error;
      const left = known !== undefined && known.since === f.since && known.left;
      judged.set(f.id, { since: f.since, left, at });
      appendEvent(repo, ctx.now(), { event: 'left-behind-unknown', fr: f.id, detail: error.message.split('\n')[0] ?? '' });
      return left;
    }
  };
  queue: for (;;) {
    // Autonomous, the run that halted lives on: each look finds the halt until egon resume. First
    // of all, so no other wait of the look hides that the state still lasts. The FR of the halt is
    // Failed in the run state and says nothing of it below.
    const halted = autonomous ? readHalt(repo) : undefined;
    if (halted) await notify(haltNotice(m, halted));
    // A new git is checked before the look's own fetch: the pin and the night's report need
    // origin too (ADR-010 §2.10).
    if (autonomous && deps.tools) {
      const unchecked = await gitGate(run, deps.tools);
      if (unchecked) {
        const ended = await settle('refused', unchecked);
        if (ended) return ended;
        continue;
      }
    }
    await fetchOrigin(ctx, repo, await run.gh.gitEnv());
    // As far as the pin needs it first: a release that cannot read a newer profile still follows
    // the pin to the release that can, and refuses the profile only when the pin is its own.
    const { profile: forPin, unread } = await loadBaseProfile(ctx, repo, { forPin: true });
    // At the start and at every look while watching: a pin raised meanwhile ends the run.
    const pinned = await pinRefusal(ctx, repo, forPin.base, deps);
    if (pinned && autonomous && deps.installPinned) {
      // The daemon follows the pin itself: a person merged the pin PR, and this installs exactly
      // that release, never a newer one. It ends then; launchd starts the new release.
      try {
        // Installed already, and still the old one runs: a restart would not change that, so it
        // is no update but a fault to say once, never an end every few minutes.
        if ((await deps.installPinned(forPin)).length === 0) throw new Failure(m.pinnedButOld(pinned.running));
        const line = m.selfUpdated(pinned.pinned, pinned.running);
        await notify({ event: 'updated', line, next: m.restartsWithIt, release: pinned.pinned });
        return { end: 'updated', message: line };
      } catch (error) {
        const line = m.selfUpdateFailed(pinned.pinned, errorText(error).split('\n')[0] ?? '');
        await notify({ event: 'waiting', line, next: m.updateByHand, waiting: { for: 'install', pinned: pinned.pinned, running: pinned.running } });
        const ended = await settle('refused', line);
        if (ended) return ended;
        continue;
      }
    }
    if (pinned) {
      await notify({ event: 'waiting', line: pinned.message, next: m.updateThenRun, waiting: { for: 'pin', base: forPin.base, pinned: pinned.pinned, running: pinned.running } });
      const ended = autonomous ? await settle('refused', pinned.message) : { end: 'refused' as const, message: pinned.message };
      if (ended) return ended;
      continue;
    }
    // The pin is this release's: a profile it cannot read is a mistake on the base, as before.
    if (unread) throw new UsageError(unread);
    const base = forPin;
    const ref = `origin/${base.base}`;
    // Drafts that egon ready moved and the base has now leave this checkout (attended only: an
    // autonomous run's repository is the core's, where nobody writes drafts); of one put aside,
    // the copy is forgotten.
    for (const line of await settleMovedDrafts(ctx, repo, base)) ctx.out.print(line);
    await forgetLanded(ctx, repo, base);

    // The Mac's tools (ADR-010 §2.10): the nightly job's report, and a new claude checked before
    // the run takes up an FR with it.
    if (autonomous && deps.tools) {
      await tellTools(run, deps.tools);
      const unchecked = await claudeGate(run, deps.tools, base);
      if (unchecked) {
        const ended = await settle('refused', unchecked);
        if (ended) return ended;
        continue;
      }
    }

    // The project's local env files (FR 0021): one that is missing or carries a name the profile
    // does not allow keeps every clone from coming up, so the run says so and takes nothing.
    const envProblem = localEnvProblem(repo, agentOf(ctx, repo), base);
    if (envProblem) {
      await notify({ event: 'waiting', line: envProblem, next: autonomous ? m.localEnvNextHost : m.localEnvNext, waiting: { for: 'local_env' } });
      const ended = await settle('refused', envProblem);
      if (ended) return ended;
      continue;
    }
    // The agent's wrapper (ADR-010 §2.13) refuses every command with a name it does not keep: a
    // name the profile or this release added since install says so here, before an FR is taken.
    // Like a local env file, it holds the whole queue, the open FR too: its steps run through it.
    const execGap = autonomous ? agentExecGap(agentOf(ctx, repo), base.envPass, base.uatSecrets) : undefined;
    if (execGap) {
      await notify({ event: 'waiting', line: execGap.line, next: execGap.kind === 'name' ? m.agentNameNext : m.agentExecNext, waiting: { for: 'agent_exec' } });
      const ended = await settle('refused', execGap.line);
      if (ended) return ended;
      continue;
    }

    // The open FR first (ADR-002 §2.3: one at a time): a branch on origin, a blocking PR, or
    // run state that is not complete.
    const remote = await remoteFrBranches(ctx, repo);
    const open = new Set<string>([...remote]);
    for (const s of frStates(repo)) if (s.status !== 'complete') open.add(s.id);
    // A branch on origin without run state here (ADR-013 §2.5): another instance's is theirs, and
    // one that names this instance has lost its run state. Each is said once and left out, and
    // the queue goes on without it; what the run saw is kept for egon status and the page.
    const found = await branchesElsewhere(ctx, repo, remote, forPin.base, instance);
    for (const f of found) open.delete(f.id);
    // One of another instance that is older than 24 hours, not merged and without an open pull
    // request is named as left behind, once; nothing else follows from it (ADR-013 §2.7).
    const looked: ElsewhereFr[] = [];
    for (const f of found) looked.push((await isLeft(f, ref, base.paths.features)) ? { ...f, left: true } : f);
    // What was named stays named as long as its branch is there, left behind at this look or not.
    for (const told of [...toldLeft]) if (!looked.some((f) => reservation(f) === told)) toldLeft.delete(told);
    const withTold = (): ElsewhereFr[] => looked.map((f) => (toldLeft.has(reservation(f)) ? { ...f, told: true as const } : f));
    let seen = withTold();
    setElsewhere(repo, { lookedAt: ctx.now().toISOString(), frs: seen });
    const elsewhere = seen.filter((f) => !f.mine);
    const lost = seen.filter((f) => f.mine);
    const key = (frs: readonly ElsewhereFr[]) => frs.map((f) => `${f.id} ${f.instance ?? ''}`).join(', ');
    if (key(elsewhere) !== namedElsewhere && elsewhere.length > 0) await notify({ event: 'info', line: m.reservedElsewhere(elsewhere), next: m.queueGoesOn });
    namedElsewhere = key(elsewhere);
    if (key(lost) !== namedLost && lost.length > 0) await notify({ event: 'info', line: m.reservedHereWithoutState(lost), next: m.restoreOrDelete });
    namedLost = key(lost);
    // Only what no run named yet, and remembered as named once the notice was handed to the
    // channels: a run that ends between the two says it at its next start. A channel that fails
    // to send it (Telegram out of reach) is not asked again, as with every notice; the event log
    // has channel-failed, and egon status and egon doctor show the reservation.
    const left = looked.filter((f) => f.left && !f.mine && !toldLeft.has(reservation(f)));
    if (left.length > 0) {
      await notify({ event: 'info', line: m.leftBehind(left), next: m.leftBehindNext, left });
      for (const f of left) toldLeft.add(reservation(f));
      seen = withTold();
      setElsewhere(repo, { lookedAt: ctx.now().toISOString(), frs: seen });
    }
    quiet.lists(open);
    if (open.size > 0) {
      busy?.set(ctx.now());
      for (const id of [...open].sort()) {
        at.fr = id;
        quiet.comesTo(id);
        const driven = await drive(run, id);
        delete at.fr;
        if (!driven.next) {
          const ended = await settle(driven.end, driven.message, driven.needs);
          if (ended) return ended;
          continue queue;
        }
      }
      // Merges and blocks changed origin: fetch again before the next choice.
      continue;
    }

    // No FR open: a run on an older node than Homebrew's ends, and launchd starts it on the new one.
    if (autonomous && deps.tools) {
      const restart = await nodeRestart(run, deps.tools);
      if (restart) return restart;
    }

    const halt = readHalt(repo);
    if (halt) {
      const ended = autonomous ? await settle('halted', halt.reason) : { end: 'halted' as const, message: halt.reason };
      if (ended) return ended;
      continue;
    }

    const set = await loadFrSet(ctx, repo, ref, base);
    const view = queueView(set, await remoteFrBranches(ctx, repo), new Set(seen.map((f) => f.id)), mine);
    // An FR in ready/ that egon refuses is named with why, not hidden behind nothing to take
    // (live, 2026-12-02: an FR with design waited without a word), nor behind the others it
    // takes: once, when the refused ones change (Boris, 2026-12-05).
    const refused = view.refused.map((x) => `${x.id} (${x.problems.map((p) => p.replace(`${x.path}: `, '')).join('; ')})`).join(', ');
    if (view.eligible.length > 0 && refused !== '' && refused !== namedRefused) {
      await notify({ event: 'info', line: m.notTaken(refused), next: m.fixRefused });
    }
    namedRefused = refused;
    // FRs another person moved to ready/ stay theirs: said once when the set changes, while this
    // run goes on with its own; with nothing else to take, the line of the end names them.
    const others = view.others.map((o) => `${o.id} ${o.by}`).join(', ');
    if (view.eligible.length > 0 && others !== '' && others !== namedOthers) await notify({ event: 'info', line: m.leftToOthers(view.others), next: m.othersNext });
    namedOthers = others;
    // FRs that overlap one built elsewhere wait for it (ADR-013 §2.6): said once when the set
    // changes, while this run takes another; with nothing else to take, the line of the end
    // names them.
    const overlapping = view.overlapping.map((o) => `${o.id} ${o.with.map((x) => `${x.id} ${x.entries.join(' ')}`).join(', ')}`).join('; ');
    if (view.eligible.length > 0 && overlapping !== '' && overlapping !== namedOverlap) await notify({ event: 'info', line: m.waitsForElsewhere(view.overlapping), next: m.queueGoesOn });
    namedOverlap = overlapping;
    if (view.eligible.length === 0) {
      const waits = [...view.waiting.map((w) => `${w.id} -> ${w.on.join(', ')}`), ...view.overlapping.map((o) => `${o.id} -> ${o.with.map((x) => m.waitingElsewhere(x)).join(', ')}`)];
      const waitingLine = waits.length > 0 ? m.nothingToTakeWaiting(waits.join('; ')) : m.nothingToTake;
      const withRefused = refused ? `${waitingLine}; ${m.notTaken(refused)}` : waitingLine;
      const line = others ? `${withRefused}; ${m.leftToOthers(view.others)}` : withRefused;
      // With nothing left but someone else's FRs, the way on is theirs, not a new FR (live, 2026-12-18).
      // An FR that waits for one built elsewhere goes on by that one's merge, or by a person who names it.
      await notify({ event: 'info', line, next: refused ? m.fixRefused : overlapping ? m.overlapNext : watching ? m.watchingNext : others ? m.othersNext : m.moveToReady });
      const ended = await settle('idle', line);
      if (ended) return ended;
      continue;
    }

    const baseSha = await ctx.git.out(['rev-parse', ref], { cwd: repo.main });
    // A local env file git would not ignore in a clone of the base: refused before an FR is
    // reserved, as the files' own problems are above (FR 0021).
    const notIgnored = await baseCloneProblem(ctx, repo, agentOf(ctx, repo), ref, baseSha, base);
    if (notIgnored) {
      await notify({ event: 'waiting', line: notIgnored, next: m.localEnvIgnoreNext, waiting: { for: 'ignore' } });
      const ended = await settle('refused', notIgnored);
      if (ended) return ended;
      continue;
    }
    // Busy from here on, with choosing and reserving, until the next pause (ADR-010 §2.10).
    busy?.set(ctx.now());
    const verified = await verifyBase(ctx, repo, base, baseSha);
    if (!verified.ok) {
      // Red, and tried again on the same commit until every try is used (ADR-004 §2.4). A run
      // that watches does so by itself: its line stays the same from try to try, without how
      // the try ended, so the person hears it once, and once more at the end. A run that ends
      // here says that the next one tries again, never that egon does so by itself.
      const due = nextTryAt(verified);
      const then: BaseThen = due === undefined ? 'commit' : watching ? 'again' : 'run';
      const tries = triesOf(verified);
      const line = m.baseRed(ref, baseSha.slice(0, 7), verified.ended, then, tries);
      await notify({ event: 'waiting', line, next: m.fixBase(base.base, then, autonomous, due?.toISOString()), path: verified.log, waiting: { for: 'base', base: base.base, tries, then } });
      const ended = await settle('base_red', line);
      if (ended) return ended;
      continue;
    }

    const picked = await choose(run, base, ref, view.eligible);
    if (!picked.ok) {
      await notify({ event: 'failed', line: picked.message, next: seeStatus(m, repo, true) });
      return { end: 'failed', message: picked.message };
    }
    at.fr = picked.id;
    at.reserving = { base: base.base, baseSha };
    const reserved = await reserve(ctx, repo, run.gh, base, picked.id, undefined, instance);
    delete at.reserving;
    if (!reserved.reserved) {
      await notify({ event: 'info', fr: picked.id, line: m.notReserved(reserved.reason), next: m.queueGoesOn });
      // Not its FR after all: what goes wrong from here on counts for none.
      delete at.fr;
      continue;
    }
    // The pick sessions belong to the FR they chose: their tokens and cost count there.
    updateFrState(repo, picked.id, (s) => ({ ...s, ...(picked.reason ? { pick: { reason: picked.reason } } : {}), sessions: [...picked.sessions, ...s.sessions] }));
    appendEvent(repo, ctx.now(), { event: 'started', fr: picked.id });
    // Say that work on it begins, once, when the branch on GitHub is this run's: else the first
    // sign of an FR was its pull request (Boris, 2026-12-10).
    const started = readFrState(repo, picked.id);
    const title = oneLine(started?.title ?? '');
    const frLink = started ? frFileUrl(`https://github.com/${run.gh.repo.owner}/${run.gh.repo.name}`, started) : undefined;
    await notify({ event: 'started', fr: picked.id, line: m.started(title), next: m.startedNext(picked.id), ...(title ? { title } : {}), ...(frLink ? { link: frLink } : {}) });
    delete at.fr;
  }
}

/** What a night of egon's Docker VM has for this project; undefined when nothing. */
export function vmNews(night: VmStatus, project: string | undefined): ToolsNews['vm'] {
  // `*`: the night itself failed, for every project in the VM.
  const failed = night.failed.filter((f) => f.project === project || f.project === '*').map((f) => f.step);
  const low = night.disk && vmLow(night) ? Math.floor((night.disk.free / night.disk.total) * 100) : undefined;
  if (failed.length === 0 && low === undefined) return undefined;
  return { failed, ...(low === undefined ? {} : { freePercent: low }) };
}

/** This project set up below the level this release needs (§2.11); undefined when it is not. */
function behindOf(tools: ToolsDeps): HostBehind | undefined {
  const at = tools.hostLevel();
  return at && at.level < at.need ? at : undefined;
}

/** A new report of the nightly job, and a Mac set up below this release's level: each told once (ADR-010 §2.10, §2.11). */
async function tellTools(run: Run, tools: ToolsDeps): Promise<void> {
  const seen = readToolsSeen(run.repo);
  const status = tools.report();
  const project = hostProject(run.repo.main, run.ctx.config.hostRoot);
  const news = status && seen.report !== status.at ? toolsNews(status, seen, project) : undefined;
  const behind = behindOf(tools);
  const behindKey = behind ? `${behind.level}<${behind.need}` : undefined;
  const host = behind && seen.host !== behindKey ? behind : undefined;
  // egon's Docker VM (§2.12): what failed for this project in its night, and a disk that ran low.
  const night = tools.vmReport?.();
  const vm = night && seen.vm !== night.at ? vmNews(night, project) : undefined;
  // `major` is node's as runs before FR 0022 recorded it: carried into `majors`.
  const { host: _told, major: _legacy, ...rest } = seen;
  const majors = toldMajors(seen, status);
  const now: ToolsSeen = {
    ...rest,
    ...(status ? { report: status.at } : {}),
    ...(Object.keys(majors).length > 0 ? { majors } : {}),
    // Once it is not behind any more, the same level is news again should it come back.
    ...(behindKey ? { host: behindKey } : {}),
    ...(night ? { vm: night.at } : {}),
  };
  if (JSON.stringify(now) !== JSON.stringify(seen)) writeToolsSeen(run.repo, now);
  if (!news && !host && !vm) return;
  const m = run.deps.m;
  const line = [
    ...(host ? [m.hostBehind(host.level, host.need)] : []),
    ...(news && status ? [toolsLine(m, news, status, toolsLayout(run.ctx.config.hostRoot))] : []),
    ...(vm && vm.failed.length > 0 ? [m.vmPruneFailed(vm.failed.join(', '), vmLayout(run.ctx.config.hostRoot).log)] : []),
    ...(vm?.freePercent !== undefined ? [m.vmLow(vm.freePercent)] : []),
  ].join('; ');
  await run.notify({ event: 'tools', line, next: m.toolsNext, tools: { ...(news ?? { updated: [], failed: [] }), ...(host ? { host: { level: host.level, need: host.need } } : {}), ...(vm ? { vm } : {}) } });
}

/**
 * A claude the run has not seen pass gets one real session, as egon's sessions run, before the run
 * takes up an FR with it (ADR-010 §2.10). The line while it has not passed; a failure is said once
 * per version and tried again after CHECK_RETRY_MS.
 */
async function claudeGate(run: Run, tools: ToolsDeps, profile: Profile): Promise<string | undefined> {
  const { ctx, repo, deps } = run;
  const m = deps.m;
  const version = (await tools.claudeVersion()) ?? 'unknown';
  const last = readToolsSeen(repo).claude;
  if (last?.version === version) {
    if (last.ok) return undefined;
    if (ctx.now().getTime() - Date.parse(last.at) < CHECK_RETRY_MS) return last.line;
  }
  let result: { readonly ok: boolean; readonly detail: string };
  try {
    result = version === 'unknown' ? { ok: false, detail: 'claude --version does not answer' } : await tools.liveCheck(run.start.token, profile);
  } catch (error) {
    result = { ok: false, detail: errorText(error).split('\n')[0] ?? '' };
  }
  const line = result.ok ? m.claudeChecked(version) : m.claudeCheckFailed(version, result.detail);
  writeToolsSeen(repo, { ...readToolsSeen(repo), claude: { version, ok: result.ok, at: ctx.now().toISOString(), line } });
  if (result.ok) {
    ctx.out.print(line);
    return undefined;
  }
  if (last?.version !== version) await run.notify({ event: 'tools', line, next: m.claudeCheckNext, tools: { updated: [], failed: [], check: { version } } });
  return line;
}

/**
 * A git the run has not seen pass gets one fetch of origin, made as every fetch of origin, before
 * the run calls origin with it (ADR-010 §2.10, FR 0045). The line while it has not passed; a
 * failure is said once per version and tried again after CHECK_RETRY_MS. A git that does not
 * answer for its version has failed without a fetch.
 */
async function gitGate(run: Pick<Run, 'ctx' | 'repo' | 'deps' | 'notify'>, tools: ToolsDeps): Promise<string | undefined> {
  const { ctx, repo, deps } = run;
  const m = deps.m;
  const answered = await tools.gitVersion();
  // A signal ends the version and the fetch too: that is no result (shutdown.ts).
  throwIfStopping('the check of git');
  const version = answered ?? 'unknown';
  const last = readToolsSeen(repo).git;
  if (last?.passed === version) {
    // 'unknown' is no version that was said once: a git that stops answering again is said again.
    if (last.told?.includes('unknown')) {
      const { failed, told = [], ...rest } = last;
      writeToolsSeen(repo, { ...readToolsSeen(repo), git: { ...rest, ...(failed && failed.version !== 'unknown' ? { failed } : {}), told: told.filter((v) => v !== 'unknown') } });
    }
    return undefined;
  }
  if (last?.failed?.version === version && ctx.now().getTime() - Date.parse(last.failed.at) < CHECK_RETRY_MS) return last.failed.line;
  let problem: string | undefined;
  try {
    if (answered === undefined) problem = 'git --version does not answer';
    else await tools.gitCheck();
  } catch (error) {
    if (error instanceof Stopping) throw error;
    throwIfStopping('the check of git');
    // All of it in one line: the words for a time limit stand beside what git said.
    problem = errorText(error).split('\n').map((l) => l.trim()).filter((l) => l !== '').join('; ').slice(0, 600);
  }
  if (problem === undefined) {
    writeToolsSeen(repo, { ...readToolsSeen(repo), git: { passed: version } });
    ctx.out.print(m.gitChecked(version));
    return undefined;
  }
  const line = m.gitCheckFailed(version, problem);
  const told = last?.told ?? [];
  writeToolsSeen(repo, {
    ...readToolsSeen(repo),
    git: { ...(last?.passed === undefined ? {} : { passed: last.passed }), failed: { version, at: ctx.now().toISOString(), line }, told: told.includes(version) ? told : [...told, version] },
  });
  if (!told.includes(version)) await run.notify({ event: 'tools', line, next: m.gitCheckNext, tools: { updated: [], failed: [], check: { tool: 'git', version } } });
  return line;
}

/**
 * No FR open, and Homebrew's node is another than this run's: the run ends, and launchd starts it
 * on the new one (ADR-010 §2.10). Never twice for the same node: a start on it that still runs
 * another would otherwise end every few minutes.
 */
async function nodeRestart(run: Run, tools: ToolsDeps): Promise<RunResult | undefined> {
  const homebrew = await tools.nodeVersion();
  const mine = process.versions.node;
  if (homebrew === undefined || homebrew === mine) return undefined;
  const seen = readToolsSeen(run.repo);
  if (seen.restartFor === homebrew) return undefined;
  writeToolsSeen(run.repo, { ...seen, restartFor: homebrew });
  const line = run.deps.m.nodeRestart(homebrew, mine);
  run.ctx.out.print(line);
  return { end: 'updated', message: line };
}

/** An activity of a run that is gone; one that cannot be removed counts for nobody all the same. */
function forgetActivity(repo: Repo): void {
  try {
    clearActivity(repo);
  } catch {
    // Its readers ask for the run that wrote it.
  }
}

/** A session as what the run is doing now (activity.ts), from its preparation to its status. */
function duringSession<K extends SessionKind>(ctx: Ctx, kind: K, profile: Profile, fr: string | undefined, work: () => Promise<SessionOutcome<K>>): Promise<SessionOutcome<K>> {
  return during(ctx, { ...(fr === undefined ? {} : { fr }), what: `${kind} session`, limitSeconds: profile.limits.sessionMinutes * 60, session: true }, work, (out) => out.kind !== 'failed');
}

/** One eligible FR is taken as it is; for several, pick chooses and the core checks. */
async function choose(
  run: Run,
  profile: Profile,
  ref: string,
  eligible: readonly string[],
): Promise<{ ok: true; id: string; reason?: string; sessions: SessionRecord[] } | { ok: false; message: string }> {
  const first = eligible[0];
  if (eligible.length === 1 && first) return { ok: true, id: first, sessions: [] };
  const sessions: SessionRecord[] = [];
  const { ctx, repo } = run;
  const set = await loadFrSet(ctx, repo, ref, profile);
  const candidates = eligible.map((id) => {
    const fr = set.frs.find((f) => f.meta.id === id);
    return { id, title: fr?.meta.title ?? '', path: fr?.path ?? '' };
  });
  const brief = writeBrief(repo, { kind: 'pick', candidates });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const out = await duringSession(ctx, 'pick', profile, undefined, () => runSession(ctx, run.start, { kind: 'pick', repo, profile, round: 0, brief, launch: { kind: 'start', sessionId: run.deps.newId() } }));
    if (out.kind !== 'stop') sessions.push(out.record);
    if (out.kind === 'status' && out.status.status === 'done') {
      if (!eligible.includes(out.status.done.id)) return { ok: false, message: `pick chose ${out.status.done.id}, which is not among ${eligible.join(', ')}` };
      return { ok: true, id: out.status.done.id, reason: out.status.done.reason, sessions };
    }
    if (out.kind === 'status') return { ok: false, message: `pick ended with ${out.status.status}, not with a choice` };
    if (out.kind === 'stop') return { ok: false, message: 'pick reported a stop' };
    appendEvent(repo, ctx.now(), { event: 'pick-failed', detail: out.message });
  }
  return { ok: false, message: 'the pick session failed twice' };
}

// --- one FR ------------------------------------------------------------------------------

function setFailed(run: Run, id: string, message: string, lost = false): Driven {
  const now = run.ctx.now();
  updateFrState(run.repo, id, (s) => ({ ...s, status: 'failed', failure: { at: now.toISOString(), message, ...(lost ? { lost: true as const } : {}) } }), now);
  return { next: false, end: 'failed', message };
}

async function fail(run: Run, id: string, message: string): Promise<Driven> {
  const driven = setFailed(run, id, message);
  await run.notify({ event: 'failed', fr: id, line: message, next: run.deps.m.fixThenResume(id) });
  return driven;
}

/**
 * Failed because fr/<id> on origin is gone or not this instance's any more (ADR-013 §2.4): fixing
 * and resuming would only fail again, so the way on that is named lets the FR go here, by the
 * command that does so for this FR.
 */
async function failLost(run: Run, state: FrState, message: string): Promise<Driven> {
  const driven = setFailed(run, state.id, message, true);
  await run.notify({ event: 'failed', fr: state.id, line: message, next: run.deps.m.letGoHere(state.id, state.conversation !== undefined) });
  return driven;
}

/**
 * Closes the sessions a run was stopped or killed in: none runs when a run comes to the FR, and an
 * open record would show as running for as long as the FR lasts (FR 0054). It gets an end without an
 * outcome: lost, not failed. Without `builds`, a build stays open: it is resumed.
 */
function closeLost(run: Run, id: string, builds = false): void {
  const lost = (s: SessionRecord) => s.endedAt === undefined && (builds || s.kind !== 'build');
  if (!readFrState(run.repo, id)?.sessions.some(lost)) return;
  const endedAt = run.ctx.now().toISOString();
  updateFrState(run.repo, id, (s) => ({ ...s, sessions: s.sessions.map((x) => (lost(x) ? { ...x, endedAt } : x)) }));
}

/** Drives one FR until it is merged or blocked (next) or something waits for a person. */
export async function drive(run: Run, id: string): Promise<Driven> {
  const { ctx, repo } = run;
  closeLost(run, id);
  const state = readFrState(repo, id);
  let unguard = (): void => undefined;
  // Only an FR in progress may have an instance; one that is complete, failed or blocked is
  // settled by its steps without opening it, as before the stage local.
  if (state && state.status !== 'complete' && state.status !== 'failed' && !readBlockState(repo, id)) {
    // An FR that does not open is for its steps to report, with their own words.
    const frc = await openFr(ctx, id, repo, state.baseSha, { worktree: 'optional' }).catch(() => undefined);
    if (frc && hasStage(frc.profile, 'local') && existsSync(frc.worktree)) {
      // A crash or a power cut leaves `up` and its containers: `down` first (ADR-004 §2.2).
      if (!run.downed.has(id)) {
        run.downed.add(id);
        if (state.postMerged === undefined || (await hasWork(run, frc))) await downLeft(run, frc);
      }
      // A signal while this FR runs: its instance's `down` before egon ends.
      unguard = await guardInstance(ctx, frc);
    }
  }
  try {
    const driven = await driveSteps(run, id);
    await followConversation(run, id);
    return driven;
  } catch (error) {
    // `egon implement finish` ends where a step would wait: the clone follows all the same.
    if (error instanceof WouldWait) await followConversation(run, id);
    throw error;
  } finally {
    unguard();
  }
}

/**
 * An FR built in conversation, after its steps went as far as they could (ADR-012 §2.4): the
 * clone takes the core's commits (finalize, a catch-up), so what the person commits next starts
 * from them; a clone that is ahead or has changes of the person's stays as it is.
 */
async function followConversation(run: Run, id: string): Promise<void> {
  const state = readFrState(run.repo, id);
  if (!state?.conversation || state.status === 'complete' || state.status === 'failed') return;
  try {
    await followCore(run.ctx, await openFr(run.ctx, id, run.repo));
  } catch (error) {
    if (!(error instanceof EgonError)) throw error;
    appendEvent(run.repo, run.ctx.now(), { event: 'clone-not-followed', fr: id, detail: errorText(error) });
  }
}

/** Where a step would wait for CI or a deployment, `egon implement finish` ends instead (ADR-012 §2.4). */
export class WouldWait extends Error {
  constructor() {
    super('a step would wait');
  }
}

/** What `egon implement finish` came to: an end of the steps, or a step that would wait. */
export type ConversationResult = RunResult & { readonly waits: boolean };

/** What `egon implement finish` came to, with the hand-over it made, if it made one. */
export type FinishResult = ConversationResult & { readonly handed?: HandedIn };

/**
 * `egon implement finish` (ADR-012 §2.4), inside the lock the caller holds: refused while the
 * queue is halted, as `egon run` is; the hand-over, unless a person merged the FR's PR already
 * (§2.7: then post_merge and finish follow); then the steps as far as they go now.
 */
export async function finishConversation(ctx: Ctx, repo: Repo, deps: RunDeps, id: string, summary?: string): Promise<FinishResult> {
  const halt = readHalt(repo);
  if (halt) throw new Refused(`the queue has been halted since ${halt.at}: ${halt.reason}; nothing merges until then`, runIt('After fixing the cause:', 'egon resume'));
  const state = readFrState(repo, id);
  const gh = await deps.connect((await loadBaseProfile(ctx, repo)).profile);
  // The hand-over checks the FR against the base as it is now.
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const merged = state?.conversation && state.pr ? (await gh.pr(state.pr.number)).state === 'MERGED' : false;
  const handed = merged ? undefined : await handIn(ctx, repo, id, summary);
  const result = await driveConversation(ctx, repo, deps, id);
  return { ...result, ...(handed ? { handed } : {}) };
}

/**
 * Drives one FR built in conversation as far as it goes now (ADR-012 §2.4), inside the lock the
 * caller holds: the steps of `egon run` without its queue, ending where they would sleep (CI,
 * the gate, post_merge). Its notices go to `deps.channels`.
 */
export async function driveConversation(ctx: Ctx, repo: Repo, deps: RunDeps, id: string): Promise<ConversationResult> {
  const local = loadLocal(repo);
  const start: RunStart = { local: local.settings, localHash: local.hash, settingsLocalHash: hashFile(settingsLocalPath(repo)), token: await deps.readToken() };
  await prepareAgent(ctx, agentOf(ctx, repo, start.local));
  const { profile } = await loadBaseProfile(ctx, repo);
  const gh = await deps.connect(profile);
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  // A pause of seconds (GitHub computing mergeability, a test system coming up) is part of a
  // step; a wait for CI or a deployment (pollSeconds and more) ends the call.
  const wouldWait: Sleep = async (ms, signal) => {
    if (ms >= deps.pollSeconds * 1000) throw new WouldWait();
    await deps.sleep(ms, signal);
  };
  const run: Run = { notify: (n) => notifyAll(ctx, repo, deps.channels, n), ctx, repo, deps: { ...deps, sleep: wouldWait }, start, gh, watching: false, downed: new Set(), conversation: true };
  try {
    const driven = await drive(run, id);
    return driven.next ? { end: 'idle', message: '', waits: false } : { end: driven.end, message: driven.message, waits: false };
  } catch (error) {
    if (error instanceof WouldWait) return { end: 'conversation', message: 'a step waits', waits: true };
    throw error;
  }
}

/**
 * An FR whose work a person merged by hand lies in done/ on the base: egon lets it go instead of
 * holding the queue on its closed PR (a client project, 2026-12-14). Not when the FR's pull
 * request was merged, whoever merged it: then post_merge and finish follow as always, also where a
 * block was cut off before it closed that pull request (lookAtBlock).
 */
async function releaseIfDone(run: Run, id: string): Promise<Driven | undefined> {
  const { ctx, repo, gh } = run;
  const state = readFrState(repo, id);
  const b = readBlockState(repo, id);
  if (!state && !b) return undefined;
  const { profile } = await loadBaseProfile(ctx, repo);
  if (!(await doneAt(ctx, repo, `origin/${profile.base}`, profile.paths.features, id))) return undefined;
  if (state?.pr && (!b || prLeft(b))) {
    const pr = await gh.pr(state.pr.number);
    if (pr.state === 'MERGED') return undefined;
    // Its run state is put aside below: a question about it ends before that.
    if (!b && pr.state === 'CLOSED') await settleQuestion(run, state, 'closed');
  }
  const released = await releaseFr(ctx, repo, gh, id, `FR ${id} is in done/ on ${profile.base}, merged without egon; egon releases it.`);
  await run.notify({ event: 'info', fr: id, line: run.deps.m.releasedDone(id, profile.base, released.archive), next: run.deps.m.queueGoesOn });
  return NEXT;
}

/**
 * A person settled on GitHub what egon asks about an FR, by merging or closing its pull request:
 * the open question, if there is one, ends without an answer (ADR-008 §2.1). Nobody is waited
 * for any more; what follows is what follows a merged or a closed pull request.
 */
async function settleQuestion(run: Run, state: FrState, why: QuestionEnd): Promise<void> {
  const question = openQuestion(state);
  if (!question) return;
  const { profile } = await loadBaseProfile(run.ctx, run.repo);
  await endQuestion(run.ctx, run.repo, run.deps.channels, { ...question, fr: state.id }, why, profile.limits.answerHours);
  updateFrState(run.repo, state.id, (s) => (s.status === 'waiting_input' ? { ...s, status: 'running' } : s), run.ctx.now());
}

/**
 * Whether a person merged or closed the pull request while egon waits for an answer. A look
 * GitHub does not answer is `unknown`, never `open`: at the deadline that would block an FR that
 * may be merged. Only the first of a row is logged.
 */
function lookAtPr(run: Run, id: string, pr: number): () => Promise<Look> {
  let failing = false;
  return async () => {
    try {
      const { state } = await run.gh.pr(pr);
      failing = false;
      return state === 'MERGED' || state === 'CLOSED' ? 'over' : 'open';
    } catch (error) {
      if (error instanceof Stopping) throw error;
      if (!failing) appendEvent(run.repo, run.ctx.now(), { event: 'pr-look-failed', fr: id, detail: `PR #${pr}: ${errorText(error)}` });
      failing = true;
      return 'unknown';
    }
  };
}

/** The FR's pull request is merged, by egon or by a person: what follows a merge. */
async function goOnMerged(run: Run, state: FrState, mergeSha: string): Promise<Driven> {
  // Merged is past the review, whatever is still to come or fails (FR 0058).
  updateFrState(run.repo, state.id, (s) => ({ ...s, stage: 'deploy' }));
  await settleQuestion(run, state, 'merged');
  // Merged, nothing resumes a build any more.
  closeLost(run, state.id, true);
  // post_merge done: what is left is finish, which needs no worktree.
  const worktree = state.postMerged?.sha === mergeSha ? 'optional' : 'required';
  return afterMerge(run, await openFr(run.ctx, state.id, run.repo, state.baseSha, { worktree, anyBranch: true }), mergeSha);
}

/** The steps of one FR, until it ends or waits. */
async function driveSteps(run: Run, id: string): Promise<Driven> {
  const { ctx, repo } = run;
  const released = await releaseIfDone(run, id);
  if (released) return released;
  for (let steps = 0; steps < 200; steps += 1) {
    const blockState = readBlockState(repo, id);
    if (blockState) return driveBlock(run, id);
    const state = readFrState(repo, id);
    if (!state) {
      // A branch on origin without run state (ADR-001 §2): nothing is set to zero.
      const message = run.deps.m.stateMissing(id);
      await run.notify({ event: 'failed', fr: id, line: message, next: run.deps.m.restoreOrDelete });
      return { next: false, end: 'failed', message };
    }
    if (state.status === 'complete') return NEXT;
    if (state.status === 'failed') return { next: false, end: 'failed', message: state.failure?.message ?? 'Failed' };
    // Waiting for an approval ends a run; the next one looks again (gate, catch-up, merge).
    if (state.status === 'waiting_approval') updateFrState(repo, id, (s) => ({ ...s, status: 'running' }), ctx.now());

    // 1. GitHub: a merged or closed PR decides before anything local.
    if (state.pr) {
      const pr = await run.gh.pr(state.pr.number);
      if (pr.state === 'MERGED') return goOnMerged(run, state, pr.mergeCommit?.oid ?? '');
      if (pr.state === 'CLOSED') {
        await settleQuestion(run, state, 'closed');
        const line = run.deps.m.prClosed(state.pr.number);
        await run.notify({ event: 'info', fr: id, line, next: run.deps.m.decideClosed(id, operationOf(repo) === 'autonomous'), closedPr: state.pr.number });
        return { next: false, end: 'closed', message: line };
      }
    }

    // 2. Still this instance's own: fr/<id> on origin is its reservation or descends from it
    // (ADR-013 §2.4). Asked once per look; the push asks again.
    if (steps === 0) {
      const problem = await reservationProblem(ctx, repo, run.gh, state);
      if (problem) return failLost(run, state, problem);
    }

    // A stop whose block was cut off is carried out before anything of the FR runs or is asked
    // again (ADR-005 §2.2, FR 0043); a block needs no worktree.
    if (state.stopping) return stopFr(run, await openFr(ctx, id, repo, undefined, { worktree: 'optional' }), state.stopping);

    const frc = await openFr(ctx, id, repo);
    const step = await advance(run, frc, state);
    if (step !== 'again') return step;
  }
  return fail(run, id, 'the run took 200 steps on this FR without finishing; a person needs to look at it');
}

/**
 * How the build session of the current round starts (ADR-004 §2.7): it continues the FR's last
 * build session that ended with `done`, as a fork under an ID of its own, so a fix round starts
 * from what the builder knows. A new session where there is none to continue (the first build),
 * and where a session of this round failed already: once per round, as ADR-005 §2.3 has it.
 */
export function buildLaunch(state: Pick<FrState, 'sessions' | 'fixRound'>, sessionId: string): SessionRequest<'build'>['launch'] {
  const builds = state.sessions.filter((s) => s.kind === 'build');
  const failedHere = builds.some((s) => s.round === state.fixRound && s.outcome === 'failed');
  const before = [...builds].reverse().find((s) => s.outcome === 'done');
  return before && !failedHere ? { kind: 'continue', sessionId, from: before.id } : { kind: 'start', sessionId };
}

/** One step for an FR; `again` when the next step follows right away. */
async function advance(run: Run, frc: FrContext, state: FrState): Promise<Driven | 'again'> {
  const { ctx, repo, gh } = run;
  const id = frc.id;
  const notify = run.notify;

  // 1b. An FR with design needs its screens on the base for every session and the cycle; gone
  // from there, the FR fails instead of going on without the comparison (review, 2026-12-12).
  try {
    await screensOf(ctx, frc);
  } catch (error) {
    if (error instanceof ScreensMissing) return fail(run, id, error.message);
    throw error;
  }

  // 2. An open question: wait for the answer, then resume the session that asked.
  const question = openQuestion(state);
  if (question) {
    // The comment that says that egon asks comes before the question, but never holds it up:
    // refused, it is tried again at every look, by the next run too, and once more with the answer.
    const comment = state.pr ? askCommenter(run, id, question, state.pr.number) : undefined;
    await comment?.();
    const look = state.pr ? lookAtPr(run, id, state.pr.number) : undefined;
    updateFrState(repo, id, (s) => ({ ...s, status: 'waiting_input' }), ctx.now());
    // A person may take hours: the run is not busy meanwhile (ADR-010 §2.10).
    run.busy?.clear();
    const answered = await awaitAnswer(ctx, repo, run.deps.channels, { ...question, fr: id }, frc.profile.limits.answerHours, {
      sleep: run.deps.sleep,
      pollSeconds: run.deps.pollSeconds,
      repeatMinutes: run.start.local.notifyRepeat,
      m: run.deps.m,
      ...(look
        ? {
            look: async () => {
              await comment?.();
              return look();
            },
          }
        : {}),
    });
    run.busy?.set(ctx.now());
    // Merged or closed by a person: step 1 of the next look ends the question and goes on.
    if (!answered.answered && answered.over) return 'again';
    await comment?.();
    if (!answered.answered) {
      if (question.ci) {
        return stopFr(run, frc, {
          condition: '11',
          evidence: `The question about a red check stayed open for ${frc.profile.limits.answerHours} hours:\n${question.text}\n\n${ciEvidence(question.ci)}`,
          needed: 'A person finds out why the check is red, changes the FR or the project, then moves the FR back to ready/.',
        });
      }
      if (question.uat) {
        return stopFr(run, frc, {
          condition: '11',
          evidence: `The question about a red uat stayed open for ${frc.profile.limits.answerHours} hours:\n${question.text}\n\n${uatEvidence(question.uat)}`,
          needed: UAT_NEEDED,
        });
      }
      if (question.findings) {
        return stopFr(run, frc, {
          condition: '11',
          evidence: `The question about findings of the review stayed open for ${frc.profile.limits.answerHours} hours:\n${question.text}\n\n${findingsEvidence(question.findings)}`,
          needed: FINDINGS_NEEDED,
        });
      }
      return stopFr(run, frc, { condition: '11', evidence: `The question stayed open for ${frc.profile.limits.answerHours} hours:\n${question.text}`, needed: 'Answer the question in the FR, then move it back to ready/.' });
    }
    updateFrState(repo, id, (s) => ({ ...s, status: 'running' }), ctx.now());
    // The core's own question about a red check, a red remote uat or findings of the review: egon
    // does what the answer says (Boris, 2026-12-14).
    if (question.ci) return answerCi(run, frc, question.ci, question.options, answered.answer, answered.channel);
    if (question.uat) return answerUat(run, frc, question.uat, question.options, answered.answer, answered.channel);
    if (question.findings) return answerFindings(run, frc, question.findings, question.options, answered.answer, answered.channel);
    const record = state.sessions.find((s) => s.id === question.session);
    const kind = record?.kind ?? 'build';
    return handle(run, frc, kind, record?.round ?? state.fixRound, await session(run, frc, kind, record?.round ?? state.fixRound, { kind: 'resume', sessionId: question.session, answer: answered.answer.text }));
  }

  // 2b. An answer about a red uat or findings of the review that a run broke on before it was
  // carried out: it still holds.
  const left = unappliedUat(state);
  if (left) {
    updateFrState(repo, id, (s) => ({ ...s, status: 'running' }), ctx.now());
    return answerUat(run, frc, left.uat, left.options, left.answer, left.answer.channel);
  }
  const leftFindings = unappliedFindings(state);
  if (leftFindings) {
    updateFrState(repo, id, (s) => ({ ...s, status: 'running' }), ctx.now());
    return answerFindings(run, frc, leftFindings.findings, leftFindings.options, leftFindings.answer, leftFindings.answer.channel);
  }

  // 3. A build session the run lost while it worked: resume it with a fixed text.
  const lost = [...state.sessions].reverse().find((s) => s.kind === 'build' && s.endedAt === undefined);
  if (lost) return handle(run, frc, 'build', lost.round, await session(run, frc, 'build', lost.round, { kind: 'resume', sessionId: lost.id }));

  // 4. git: commits pushed to fr/<id> by someone else come in; the fix counter stays.
  const sha = await head(ctx, frc.worktree);
  const remoteSha = (await ctx.git.run(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/fr/${id}`], { cwd: frc.worktree })).stdout.trim();
  if (remoteSha && remoteSha !== sha && !(await ctx.git.ok(['merge-base', '--is-ancestor', remoteSha, sha], { cwd: frc.worktree }))) {
    if (!(await ctx.git.ok(['merge-base', '--is-ancestor', sha, remoteSha], { cwd: frc.worktree }))) {
      return fail(run, id, `fr/${id} on origin and the worktree have diverged (${remoteSha.slice(0, 7)} and ${sha.slice(0, 7)})`);
    }
    await ctx.git.out(['merge', '--quiet', '--ff-only', remoteSha], { cwd: frc.worktree });
    appendEvent(repo, ctx.now(), { event: 'foreign-push', fr: id, detail: `${sha.slice(0, 7)} -> ${remoteSha.slice(0, 7)}` });
    return 'again';
  }

  // 5. Build, for the current round.
  // A round whose build ended in a question about red CI, answered with a re-run, is built too.
  const built =
    state.sessions.some((s) => s.kind === 'build' && s.round === state.fixRound && s.outcome === 'done') ||
    state.questions.some((q) => q.ci?.round === state.fixRound && q.ci.why === 'unchanged' && q.answer !== undefined);
  // Built in a person's conversation (ADR-012): never a build session; the round waits for them.
  if (state.conversation) {
    if (!handedIn(state)) return waitForPerson(run, frc, state);
  } else if (!built) return handle(run, frc, 'build', state.fixRound, await session(run, frc, 'build', state.fixRound, buildLaunch(state, run.deps.newId())));

  // 5b. The merge a conflict round left to the session: it holds, or the round is lost.
  if (state.conflict) return settleConflict(run, frc, state.conflict);

  // 6. The core's checks.
  if (state.verified?.sha !== sha) {
    const v = await verifyFr(ctx, frc);
    if (v.agentConfig.length > 0) {
      return stopFr(run, frc, { condition: '6', evidence: `The branch changed the agent configuration:\n${v.agentConfig.join('\n')}`, needed: 'A person reverts or takes over the change.' });
    }
    if (v.findings.length > 0) {
      return fixRound(run, frc, state, {
        findings: [],
        scope: v.findings.filter((f) => f.source === 'scope').map((f) => f.message),
        quoted: v.findings.filter((f) => f.source !== 'scope').map((f) => ({ title: f.source, text: f.message })),
      });
    }
    return 'again';
  }

  // 6b. The stage local: an instance of exactly this commit and uat against it (ADR-004 §2.2).
  // Red is a finding for a fix round, as a red verify is. With a design, uat saves the screens'
  // images into an empty folder of the round, and one missing is a finding too (ADR-004 §2.8).
  if (hasStage(frc.profile, 'local') && state.uatLocal?.sha !== sha) {
    const screens = await screensOf(ctx, frc);
    const shots = screens.length > 0 ? await prepareShots(ctx, frc, state.fixRound) : undefined;
    // One activity for the whole cycle: the instance may take minutes to come up before `uat`.
    const c = await during(ctx, { fr: id, what: 'uat', limitSeconds: uatTimeoutMs(frc.profile) / 1000 }, () => runCycle(ctx, frc, shots ? { EGON_SHOTS: shots } : {}), (r) => r.ok);
    await downNotice(run, frc, c.down);
    if (!c.ok) {
      return fixRound(run, frc, state, { findings: [], scope: [], quoted: [{ title: `uat (stage local): ${c.summary}`, text: tail(c.output, 200) }] });
    }
    const missing = shots ? await missingShots(ctx, frc, shots, screens) : [];
    if (missing.length > 0) {
      return fixRound(run, frc, state, {
        findings: [],
        scope: [],
        quoted: [{ title: `uat (stage local): passed, but ${missing.length} image(s) of the screens are missing in EGON_SHOTS, as plain files`, text: missing.join('\n') }],
      });
    }
    updateFrState(repo, id, (s) => ({ ...s, uatLocal: { sha, at: ctx.now().toISOString(), round: state.fixRound, ...(screens.length > 0 ? { screens } : {}) } }));
    return 'again';
  }

  // 7. finalize: FR to done/, notes; the core's own commit counts as verified.
  if (state.finalized?.sha !== sha) {
    let f: Awaited<ReturnType<typeof finalize>>;
    try {
      f = await finalize(ctx, frc);
    } catch (error) {
      // A requirement that no longer fits the specs of the base (ADR-011 §2.5): stop 2.
      if (!(error instanceof SpecsNotApplied)) throw error;
      return stopFr(run, frc, {
        condition: '2',
        evidence: `The requirements do not fit the specs on ${frc.baseRef}:\n${error.problems.join('\n')}`,
        needed: 'A person adapts the FR to the specs as they are now (Spec: lines, names), or changes the specs.',
      });
    }
    // The core's own commit (the FR file, its notes, the specs) counts as verified and, with the
    // stage local, as tested: it changes nothing an instance runs.
    const at = ctx.now().toISOString();
    updateFrState(repo, id, (s) => ({ ...s, verified: { sha: f.sha, at }, finalized: { sha: f.sha, at }, ...(s.uatLocal?.sha === sha ? { uatLocal: { ...s.uatLocal, sha: f.sha, at } } : {}) }));
    // Built in conversation: the checkout's FR file goes once the base has this text (ADR-012 §2.2).
    if (state.conversation) await rememberHandedFile(ctx, repo, frc, state, f.sha);
    return 'again';
  }

  // 8. Review on exactly this commit; it carries over a catch-up that changed only FR files.
  if (state.reviewed?.sha !== sha) {
    if (state.reviewed?.clean && (await onlyFrFiles(ctx, frc, state.reviewed.sha, sha))) {
      saveReview(repo, id, sha, readReview(state.reviewed.file), ctx.now().toISOString());
      appendEvent(repo, ctx.now(), { event: 'review-carried', fr: id, detail: `${state.reviewed.sha.slice(0, 7)} -> ${sha.slice(0, 7)}` });
      return 'again';
    }
    return handle(run, frc, 'review', state.fixRound, await session(run, frc, 'review', state.fixRound, { kind: 'start', sessionId: run.deps.newId() }));
  }
  const review = readReview(state.reviewed.file);
  if (!review.clean) {
    const findings = roundFindings(review);
    if (state.fixRound < roundsAllowed(state, frc.profile.limits.fixRounds)) return fixRound(run, frc, state, { findings, scope: [], quoted: [] });
    // No round left: the commit goes to the PR with its review, and a person decides (ADR-004
    // §2.7, FR 0046). Nothing below runs for it: the question is open before the next look.
    const red = await prCommand(run, frc, state, review.title, sha);
    if (red) return fixRound(run, frc, state, { findings, scope: [], quoted: [red] });
    const lost = await publishReviewed(run, frc, state, review, sha);
    if (lost) return lost;
    return askFindings(run, frc, { sha, findings, actions: ['round', 'block'], round: state.fixRound });
  }

  // 9. pr, with the title from the review.
  if (state.prCheck?.sha !== sha || state.prCheck.title !== review.title) {
    const red = await prCommand(run, frc, state, review.title, sha);
    return red ? fixRound(run, frc, state, { findings: [], scope: [], quoted: [red] }) : 'again';
  }

  // 10. Push and PR, unless origin and the PR have this commit already.
  if (remoteSha !== sha || !state.pr) return (await publishReviewed(run, frc, state, review, sha)) ?? 'again';

  // 11. CI on exactly this commit.
  // The protection's required checks and the profile's (ADR-006 §2.1): each must come.
  const expected = requiredChecksOf(await baseProtection(gh, frc.profile.base), frc.profile);
  // A person re-runs red jobs (an answer to the core's question): their old runs count as not run.
  const rerun = state.rerun?.sha === sha ? state.rerun : undefined;
  const ci = await waitForChecks(ctx, gh, sha, {
    minutes: frc.profile.limits.ciMinutes,
    expected,
    expectChecks: expected.length > 0,
    sleep: run.deps.sleep,
    pollSeconds: run.deps.pollSeconds,
    doing: { fr: id, what: `wait for the checks of #${state.pr.number} at ${sha.slice(0, 7)}` },
    ...(rerun ? { stale: rerun.ids } : {}),
  });
  if (rerun && ci.verdict === 'timeout') {
    const left = ci.checks.filter((c) => c.id !== undefined && rerun.ids.includes(c.id)).map((c) => c.name);
    if (left.length > 0) return fail(run, id, `${left.join(', ')} on ${sha.slice(0, 7)} did not run again within limits.ci_minutes after the answer to re-run it; re-run the failed jobs on GitHub, then egon resume ${id}`);
  }
  if (state.rerun) {
    updateFrState(repo, id, (s) => {
      const { rerun: _done, ...rest } = s;
      return rest;
    });
  }
  if (ci.verdict === 'red') {
    const red = await redChecks(ctx, repo, gh, id, ci.checks.filter((c) => c.result === 'red'), state.verified?.sha === sha);
    // Egon asks rather than guess (Boris, 2026-12-14): a round without the log works blind, and
    // with the rounds used up a person decides, not a stop.
    // In conversation the person is there: the red check goes back to them as it is (ADR-012 §2.6).
    if (red.unread && !state.conversation) return askCi(run, frc, { why: 'unread', sha, red, round: state.fixRound });
    if (state.fixRound >= roundsAllowed(state, frc.profile.limits.fixRounds)) return askCi(run, frc, { why: 'rounds', sha, red, round: state.fixRound });
    return fixRound(run, frc, state, { findings: [], scope: [], quoted: red.quoted, ci: { sha } });
  }
  if (ci.verdict === 'no_result' || ci.verdict === 'timeout') {
    // A required check that never came on the head is named: the profile or the CI is wrong.
    const never = ci.verdict === 'timeout' ? expected.filter((name) => !ci.checks.some((c) => c.name === name)) : [];
    const which = never.length > 0 ? `: ${never.join(', ')} gave no result within limits.ci_minutes` : '';
    return fail(run, id, `CI on ${sha.slice(0, 7)} ended without a result (${ci.verdict})${which}; a person needs to start it again`);
  }

  // 11b. The stage remote: uat against the test system the CI/CD deployed exactly this commit to
  // (ADR-004 §2.2). Red is a fix round, and with the rounds used up a person's to decide (§2.7);
  // what the FR cannot fix is Failed.
  if (hasStage(frc.profile, 'remote')) {
    const known = state.uatRemote;
    if (known?.sha !== sha) {
      const r = await remoteUat(ctx, frc, gh, { sha, prNumber: state.pr.number, sleep: run.deps.sleep, pollSeconds: run.deps.pollSeconds, ...(run.deps.keychain ? { keychain: run.deps.keychain } : {}) });
      if (r.kind === 'failed') return fail(run, id, r.message);
      if (r.kind === 'deploy-red') return fixRound(run, frc, state, { findings: [], scope: [], quoted: [r.quoted] });
      const uatRemote = { sha, ok: r.ok, url: r.url, deployment: r.deployment.id, at: ctx.now().toISOString() };
      if (!r.ok && r.quoted && state.fixRound >= roundsAllowed(state, frc.profile.limits.fixRounds)) {
        return askUat(run, frc, uatRemote, { sha, url: r.url, deployment: r.deployment.id, environment: frc.profile.deployEnvironment, ended: r.ended, quoted: r.quoted, pr: state.pr.url, actions: ['again', 'round', 'block'], round: state.fixRound });
      }
      updateFrState(repo, id, (s) => ({ ...s, uatRemote }));
      if (!r.ok && r.quoted) return fixRound(run, frc, state, { findings: [], scope: [], quoted: [r.quoted] });
      return 'again';
    }
    // Back here with a red result for this very head: its fix round committed nothing. Only a
    // person has uat run on it again, by lifting Failed (core/commands/resume.ts) or in answer to
    // the core's question (answerUat).
    if (!known.ok) {
      return fail(run, id, `uat on the test system failed against ${known.url} for ${sha.slice(0, 7)}, and no new commit followed; if the cause is not in the code, put it right, then egon resume ${id} runs uat again on that commit`);
    }
  }

  // 12. Gate and merge.
  // Built in conversation, the FR is the text the person handed over (ADR-012 §2.2).
  const fr = state.conversation ? frc.fr : await readyFrAt(ctx, repo, frc.baseRef, frc.profile, id);
  const outcome = await merge(ctx, repo, gh, { kind: 'code', number: state.pr.number, head: sha, fr, profile: frc.profile, state, sleep: run.deps.sleep }, `Implements feature request ${id}.`);
  if (outcome.merged) return afterMerge(run, frc, outcome.sha, outcome.unprotected);
  // While the PR waits for a person, the owner checklist comes along: what it names for before
  // the merge must reach them before they merge (ADR-003 §2.3 no. 9).
  const checklist = ownerChecklist(fr);
  const waitingFor = (next: string) => ({ next: checklist ? `${run.deps.m.checklistBeforeMerge}; ${next}` : next, ...(checklist ? { detail: checklist } : {}) });
  const url = state.pr.url;
  const waits = async (need: PersonNeed): Promise<Driven> => {
    updateFrState(repo, id, (s) => ({ ...s, status: 'waiting_approval', needs: need.needs }), ctx.now());
    // Outside a watching run, an FR built in conversation goes on with `egon implement finish` (ADR-012 §2.7).
    const next = nextAfter(run, need, url, state.conversation && !run.watching ? id : undefined);
    await notify({ event: 'waiting_approval', needs: need.needs, fr: id, line: need.line, ...waitingFor(next) });
    return { next: false, end: 'waiting_approval', message: need.line, needs: need.needs };
  };
  if (outcome.waitingApproval) return waits(outcome.need);
  const gate = outcome.gate;
  // Behind the base: merge it in first and check again; that may resolve other reasons too
  // (the base changed the running FR's text, which the branch does not have yet).
  if (gate.reasons.some((r) => r.verdict === 'behind')) return catchUp(run, frc);
  switch (gate.verdict) {
    case 'behind':
      return catchUp(run, frc);
    case 'wait_checks':
      return 'again';
    case 'wait_approval': {
      // A push of egon dismissed an approval and GitHub asked nobody again: egon asks.
      if (gate.rerequest && gate.rerequest.length > 0) {
        try {
          await gh.requestReviewers(state.pr.number, gate.rerequest);
          appendEvent(repo, ctx.now(), { event: 'review-requested', fr: id, detail: gate.rerequest.join(', ') });
        } catch (error) {
          // The notice below still names who has to review; asking is a courtesy.
          appendEvent(repo, ctx.now(), { event: 'review-request-failed', fr: id, detail: errorText(error) });
        }
      }
      return outcome.need ? waits(outcome.need) : 'again';
    }
    case 'red':
      return 'again';
    default:
      return fail(run, id, `the merge gate refused (${gate.verdict}): ${gate.reasons.map((r) => r.message).join('; ')}`);
  }
}

/**
 * The profile's `pr` with the review's title, once per commit and title; what was red, or undefined
 * when it passed. A title `publish` would refuse is red here, whatever `pr` says of it or whether
 * the profile has one: refused only there, it would end every run on this FR the same way.
 */
async function prCommand(run: Run, frc: FrContext, state: FrState, title: string, sha: string): Promise<QuotedRecord | undefined> {
  const { ctx, repo, gh } = run;
  if (state.prCheck?.sha === sha && state.prCheck.title === title) return undefined;
  const failed = (red: QuotedRecord): QuotedRecord => {
    updateFrState(repo, frc.id, (s) => ({ ...s, prRed: red }));
    return red;
  };
  const problem = titleProblem(title);
  if (problem) return failed({ title: `pr: not run, ${problem}`, text: problem });
  if (frc.profile.commands.pr !== '') {
    const r = await execProfileCommand(ctx, frc, 'pr', {
      EGON_PR_TITLE: title,
      EGON_BASE_SHA: await mergeBase(ctx, frc.worktree, frc.baseRef),
      EGON_PR_AUTHOR: await gh.login(),
    });
    if (!r.ok) return failed({ title: `pr: ${r.ended}`, text: tail(r.output, 200) });
  }
  updateFrState(repo, frc.id, (s) => {
    const { prRed: _gone, ...rest } = s;
    return { ...rest, prCheck: { sha, title } };
  });
  return undefined;
}

/** Push and PR for the reviewed commit, with the review as a comment; an end only when the reservation is lost. */
async function publishReviewed(run: Run, frc: FrContext, state: FrState, review: ReviewDone, sha: string): Promise<Driven | undefined> {
  const { ctx, repo, gh } = run;
  // Merged by its own gate alone, the description says so (ADR-006 §2.1).
  const protection = isUnprotectedMerge(frc.profile.merge) ? await baseProtection(gh, frc.profile.base) : undefined;
  const unprotected = protection && !isProtectedForMerge(protection) ? { base: frc.profile.base, rules: protection.protected, checks: requiredChecksOf(protection, frc.profile) } : undefined;
  // Only onto this instance's own reservation (ADR-013 §2.4); the sessions took their time
  // since the look at the start. Failed here, not an unexpected end of the run: a person decides.
  const notMine = await reservationProblem(ctx, repo, gh, state);
  if (notMine) return failLost(run, state, notMine);
  await publish(ctx, frc, gh, { title: review.title, body: prBody(frc.fr, state, review, unprotected), comment: reviewComment(review, sha) });
  return undefined;
}

/** The next step of a pull request that waits for a person: what they do, and how egon goes on (FR 0053). */
function nextAfter(run: Run, need: PersonNeed, url: string, finish?: string): string {
  const { m } = run.deps;
  const text = need.needs === 'approval' ? m.afterApproval : need.review ? m.afterApprovalAndMerge : m.afterMerge;
  return text(url, run.watching, finish);
}

/** Whether only files under the features path changed between two commits. */
/**
 * Whether the review of `from` holds for `to` (ADR-006 §2.1): only files under the features
 * path changed, and the FR's own file only in its appended notes. A change to the FR text
 * itself (someone edited the running FR in ready/, and git carried it into done/ without a
 * conflict) needs a new review (Boris, 01.12.2026).
 */
async function onlyFrFiles(ctx: Ctx, frc: FrContext, from: string, to: string): Promise<boolean> {
  if (!(await ctx.git.ok(['merge-base', '--is-ancestor', from, to], { cwd: frc.worktree }))) return false;
  const changes = await changedPaths(ctx, frc.worktree, from, to);
  // FR files, the specs the core writes for this FR, and specs as the base has them: none of it
  // a session's (ADR-011 §2.5). A spec the branch itself changes is reviewed again.
  const owned = new Set(specPathsOf(frc.fr, frc.profile));
  const specs = frc.profile.paths.specs;
  for (const c of changes) {
    if (c.path.startsWith(`${frc.profile.paths.features}/`) || owned.has(c.path)) continue;
    if (specs === 'off' || !c.path.startsWith(`${specs}/`)) return false;
    if (!(await ctx.git.ok(['diff', '--quiet', frc.baseRef, to, '--', c.path], { cwd: frc.worktree }))) return false;
  }
  const name = frc.fr.path.split('/').pop() ?? '';
  for (const change of changes.filter((c) => c.path.split('/').pop() === name)) {
    const text = async (sha: string) => {
      const r = await ctx.git.run(['show', `${sha}:${change.path}`], { cwd: frc.worktree });
      return r.code === 0 ? (r.stdout.split(`\n## ${SECTION.implementationNotes}\n`)[0] ?? '') : undefined;
    };
    if ((await text(from)) !== (await text(to))) return false;
  }
  return true;
}

/** Full or follow-up (ADR-004 §2.7); for a full review the level and whether /security-review runs. */
async function reviewBriefMode(run: Run, frc: FrContext, state: FrState, base: string, sha: string): Promise<ReviewBriefMode> {
  const { ctx, repo } = run;
  // Only after a fix round: its build keeps lastRound, and saving a review drops it again.
  const mode: ReviewMode = state.lastRound
    ? await reviewMode(ctx, frc.worktree, frc.profile, base, state.reviewed?.sha, sha)
    : { kind: 'full', reason: state.reviewed ? 'no fix round since the last review' : 'no earlier review of this FR' };
  if (mode.kind === 'follow-up' && state.reviewed) {
    return { ...mode, last: readReview(state.reviewed.file), ...(state.lastRound ? { round: state.lastRound } : {}) };
  }
  const reason = mode.kind === 'full' ? mode.reason : 'no earlier review of this FR';
  const lines = await changedLines(ctx, frc.worktree, base, frc.profile);
  const chosen = reviewLevel(lines, frc.profile, state.reviewLevel);
  updateFrState(repo, frc.id, (s) => ({ ...s, reviewLevel: chosen }));
  const kept = chosen !== reviewLevel(lines, frc.profile, undefined);
  return {
    kind: 'full',
    reason,
    level: chosen,
    levelReason:
      frc.profile.review.codeReview !== 'auto'
        ? 'fixed in the profile'
        : `${lines} changed line(s) without ${frc.profile.paths.features}/ and the lockfiles${kept ? '; kept from an earlier round, it never sinks' : ''}`,
    security: await securityReview(ctx, frc.worktree, frc.profile, base, sha),
  };
}

/** Starts or resumes a session of an FR, with its brief. */
async function session(run: Run, frc: FrContext, kind: SessionKind, round: number, launch: SessionRequest<SessionKind>['launch']): Promise<SessionOutcome<SessionKind>> {
  const { ctx, repo } = run;
  const state = readFrState(repo, frc.id) as FrState;
  // Before clones (up to 0.7) the merge of a conflict round stayed open in the core's worktree;
  // it is opened in the clone now, so one left from then goes.
  if (kind === 'build' && state.conflict && (await ctx.git.run(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: frc.worktree })).code === 0) {
    await ctx.git.out(['merge', '--abort'], { cwd: frc.worktree });
  }
  const sha = await head(ctx, frc.worktree);
  const base = await mergeBase(ctx, frc.worktree, frc.baseRef);
  // The FR's screens (ADR-007 §2.4, §2.5): the build's from the base; the review compares the
  // images uat saved and the core checked on this commit, in that round's folder.
  const checked = kind === 'review' ? state.uatLocal?.screens : undefined;
  const screens = checked ?? (await screensOf(ctx, frc));
  const pairs = kind === 'review' && screens.length > 0 ? shotPairs(frc.profile, frc.id, state.uatLocal?.round ?? round, screens, frc.work) : [];
  const mode = kind === 'review' ? await reviewBriefMode(run, frc, state, base, sha) : undefined;
  // Set for a review only; the brief below asks the mode, so the type follows it.
  const brief =
    mode
      ? writeBrief(repo, {
          kind: 'review',
          id: frc.id,
          frPath: donePath(frc.fr, frc.profile),
          // Where the session works: its clone.
          worktree: frc.work,
          base: frc.profile.base,
          mode,
          head: sha,
          mergeBase: base,
          testsCommit: state.testsCommit ?? '',
          round,
          ...(state.prRed ? { pr: state.prRed } : {}),
          ...(state.conflicts && state.conflicts.length > 0 ? { conflicts: state.conflicts } : {}),
          ...(pairs.length > 0 ? { pairs } : {}),
        })
      : writeBrief(repo, {
          kind: 'build',
          id: frc.id,
          frPath: frc.fr.path,
          // Where the session works: its clone.
          worktree: frc.work,
          base: frc.profile.base,
          baseSha: state.baseSha,
          round,
          fixRounds: frc.profile.limits.fixRounds,
          // With the stage local, `egon exec uat` runs the whole cycle (ADR-004 §2.2).
          commands: (['setup', 'verify', 'pr', 'uat'] as const).filter((c) => frc.profile.commands[c] !== '' && (c !== 'uat' || hasStage(frc.profile, 'local'))),
          ...(hasStage(frc.profile, 'local') ? { uatTimeoutMs: uatTimeoutMs(frc.profile) } : {}),
          findings: state.next?.findings ?? [],
          scope: state.next?.scope ?? [],
          quoted: state.next?.quoted ?? [],
          ...(state.next?.conflict && state.conflict ? { conflict: { ...state.next.conflict, lockfileCommand: frc.profile.commands.setup !== '' } } : {}),
          ...(screens.length > 0 ? { design: designBrief(frc.profile, frc.id, screens, frc.work) } : {}),
        });
  const request: SessionRequest<SessionKind> = {
    kind,
    repo,
    profile: frc.profile,
    frc,
    round,
    brief,
    launch,
    ...(kind === 'review' ? { expect: { requirements: evidenceItems(frc.fr).map((i) => i.id), tests: testIds(frc.fr), screens: pairs.map((p) => p.image) } } : {}),
    // A full review runs both as its brief names them; a follow-up runs neither (ADR-004 §2.7).
    ...(mode?.kind === 'full' ? { skills: [{ name: 'code-review', args: `${mode.level} ${base}..${sha}` }, ...(mode.security.run ? [{ name: 'security-review' }] : [])] } : {}),
    // A conflict round: the merge waits open in the clone for the build session.
    ...(kind === 'build' && state.conflict ? { conflict: { pending: state.conflict, message: catchUpMessage(frc.profile.base, frc.id) } } : {}),
  };
  const out = await duringSession(ctx, kind, frc.profile, frc.id, () => runSession(ctx, run.start, request));
  // The lock is what holds against writing commands from a session (sessions.ts): it must
  // still be this run's.
  if (readLock(repo)?.pid !== process.pid) throw new Failure('the lock of the run was taken or removed while a session ran; the run stops');
  // Claude Code may have stopped the session's `egon exec uat` halfway, and a stopped command
  // has no time for its own `down` (live, 2026-12-11): the core runs it (ADR-004 §2.2).
  await downLeft(run, frc);
  return out;
}

/** What follows from a session's outcome. */
async function handle(run: Run, frc: FrContext, kind: SessionKind, round: number, out: SessionOutcome<SessionKind>): Promise<Driven | 'again'> {
  const { ctx, repo } = run;
  const id = frc.id;
  if (out.kind === 'stop') return stopFr(run, frc, out.stop);
  if (out.kind === 'failed') {
    // ADR-005 §2.3: once more, then Failed. A review that changed the tree never again.
    const failures = (readFrState(repo, id)?.sessions ?? []).filter((s) => s.kind === kind && s.round === round && s.outcome === 'failed').length;
    if (/moved HEAD|left changes|left fr\//.test(out.message) || failures >= 2) return fail(run, id, `${kind} session failed: ${out.message}`);
    // A continued build that ended without a status: the round falls back to a new session.
    const continued = kind === 'build' ? (readFrState(repo, id)?.sessions ?? []).filter((s) => s.kind === 'build' && s.round === round && s.outcome === 'failed').at(-1) : undefined;
    if (continued?.continues) appendEvent(repo, ctx.now(), { event: 'build-continue-failed', fr: id, detail: `round ${round}: ${continued.id} continued ${continued.continues}; a new session builds the round` });
    appendEvent(repo, ctx.now(), { event: 'session-restart', fr: id, detail: `${kind}: ${out.message}` });
    return 'again';
  }
  const status = out.status;
  // A fix round for red CI alone that ended without a commit: the person decides, never a guess
  // of the session's about the CI (Boris, 2026-12-14). Its stop goes along into the question.
  const ciRound = kind === 'build' && status.status !== 'question' ? readFrState(repo, id)?.next?.ci : undefined;
  const unchanged = ciRound !== undefined && (await head(ctx, frc.worktree)) === ciRound.sha ? ciRound : undefined;
  if (status.status === 'stop') {
    if (unchanged) return askCiAgain(run, frc, unchanged.sha, round, { stop: status.stop });
    return stopFr(run, frc, status.stop);
  }
  if (status.status === 'question' && readFrState(repo, id)?.conversation) {
    // In conversation a question of the review is a finding: its answer belongs in the FR (ADR-012 §2.5).
    const q = status.question;
    const text = [q.text, ...(q.context ? ['', q.context] : []), ...(q.options.length > 0 ? ['', `Options: ${q.options.join(' | ')}`] : [])].join('\n');
    return fixRound(run, frc, readFrState(repo, id) as FrState, { findings: [], scope: [], quoted: [{ title: `The ${kind} session asks; the answer belongs in the FR`, text }] });
  }
  if (status.status === 'question') {
    const now = ctx.now();
    updateFrState(
      repo,
      id,
      (s) => ({
        ...s,
        status: 'waiting_input',
        questions: [...s.questions, { session: out.sessionId, stage: s.stage, askedAt: now.toISOString(), text: status.question.text, context: status.question.context, options: status.question.options }],
      }),
      now,
    );
    return 'again';
  }
  if (kind === 'review') {
    const sha = await head(ctx, frc.worktree);
    saveReview(repo, id, sha, status.done as ReviewDone, ctx.now().toISOString());
  }
  if (kind === 'build') {
    updateFrState(
      repo,
      id,
      (s) => {
        // What the round was for stays, for a follow-up review (ADR-004 §2.7).
        const { next, ...rest } = s;
        // What it built goes into the PR description; a round's last word counts (ADR-011 §2.4).
        const summary = (status.done as BuildDone).summary;
        const built = [...(s.built ?? []).filter((b) => b.round !== round), { round, summary }];
        return { ...rest, ...(next ? { lastRound: next } : {}), built, stage: 'build', status: 'running' };
      },
      ctx.now(),
    );
    if (unchanged) return askCiAgain(run, frc, unchanged.sha, round, { summary: (status.done as BuildDone).summary });
  }
  return 'again';
}

/** After a CI round without a commit: the checks of that commit again, with their logs, then the question. */
async function askCiAgain(run: Run, frc: FrContext, sha: string, round: number, session: NonNullable<CiQuestion['session']>): Promise<'again'> {
  const { ctx, repo, gh } = run;
  const state = readFrState(repo, frc.id) as FrState;
  const checks = (await checksOf(gh, sha)).filter((c) => c.result === 'red');
  // Green since (someone re-ran it): nothing to ask, the CI step goes on.
  if (checks.length === 0) return 'again';
  const red = await redChecks(ctx, repo, gh, frc.id, checks, state.verified?.sha === sha);
  return askCi(run, frc, { why: 'unchanged', sha, red, round, session });
}

/**
 * Puts a red check egon cannot explain or fix alone to a person (ADR-008 §2.1): the question goes
 * over the channels with the run's link, the log's lines go to the PR (no log leaves the machine
 * over a channel, §2.2), and the PR stays open until the answer. Re-run is offered only for jobs
 * of GitHub Actions; egon never re-runs one itself (ADR-006 §2.7), a person does.
 */
async function askCi(run: Run, frc: FrContext, ask: { why: CiQuestion['why']; sha: string; red: RedChecks; round: number; session?: CiQuestion['session'] }): Promise<'again'> {
  const { ctx, repo, gh } = run;
  const m = run.deps.m;
  const state = readFrState(repo, frc.id) as FrState;
  // Re-run only when every red check is a job a person can re-run: another red one (a commit
  // status) would end the wait at once (code review).
  const rerunnable = ask.red.runIds.length > 0 && ask.red.runIds.length === ask.red.names.length;
  const actions: CiAction[] = [...(rerunnable ? (['rerun'] as const) : []), 'round', 'block'];
  const ci: CiQuestion = { why: ask.why, sha: ask.sha, checks: ask.red.quoted, runIds: ask.red.runIds, actions, round: ask.round, ...(ask.session ? { session: ask.session } : {}) };
  if (state.pr) await gh.call('POST', gh.path(`issues/${state.pr.number}/comments`), { body: ciComment(ci) }, [201]);
  const names = ask.red.names.join(', ') || 'no check';
  const runs = [...new Set(ask.red.quoted.map((q) => q.link).filter((l): l is string => l !== undefined))].join(' ') || '-';
  openCoreQuestion(run, frc.id, {
    text: m.ci.question(ask.why, names, ask.sha.slice(0, 7), ask.round, ask.session?.stop?.condition),
    context: m.ci.context(runs, state.pr?.url ?? '-'),
    options: actions.map((a) => m.ci.options[a]),
    ci,
  });
  appendEvent(repo, ctx.now(), { event: 'ci-question', fr: frc.id, detail: `${ask.why}: ${names} on ${ask.sha.slice(0, 7)}` });
  return 'again';
}

/** Opens a question of the core's own in the run state, with `also` in the same write; the next step sends it. */
function openCoreQuestion(run: Run, id: string, question: Pick<QuestionRecord, 'text' | 'context' | 'options' | 'ci' | 'uat' | 'findings'>, also: Pick<FrState, 'uatRemote'> = {}): void {
  const now = run.ctx.now();
  updateFrState(
    run.repo,
    id,
    (s) => {
      // What the round was for stays, for a follow-up review; a new round sets its own.
      const { next, ...rest } = s;
      return {
        ...rest,
        ...also,
        ...(next ? { lastRound: next } : {}),
        status: 'waiting_input',
        questions: [...s.questions, { session: CORE_QUESTION, stage: s.stage, askedAt: now.toISOString(), ...question }],
      };
    },
    now,
  );
}

/** What an answer to a question of the core's says: an option by its place, any other text a hint for one more round. */
function coreAnswer<A extends string>(options: readonly string[], actions: readonly A[], answer: ChannelAnswer): { readonly action: A | 'round'; readonly hint?: string } {
  const text = answer.text.trim();
  const index = options.indexOf(text);
  return index >= 0 ? { action: actions[index] ?? 'round' } : { action: 'round', hint: text };
}

/**
 * One more round in answer to a question of the core's, beyond limits.fix_rounds when they are
 * used up: the person granted it. `about` names what the question was about, for the hint's title.
 */
function answeredRound(run: Run, frc: FrContext, about: string, quoted: readonly QuotedRecord[], hint: string | undefined, answer: ChannelAnswer, channel: string, also: Partial<Pick<NextRound, 'ci' | 'findings'>> = {}): Promise<Driven | 'again'> {
  const state = updateFrState(run.repo, frc.id, (s) => (s.fixRound >= roundsAllowed(s, frc.profile.limits.fixRounds) ? { ...s, granted: (s.granted ?? 0) + 1 } : s));
  const by = answer.by ? `${channel}, ${answer.by}` : channel;
  const hinted = hint ? [{ title: `A hint from the person who answered egon's question about ${about} (${by})`, text: hint }] : [];
  return fixRound(run, frc, state, { findings: [], scope: [], quoted: [...quoted, ...hinted], ...also });
}

/**
 * Does what the person's answer says: a button by its action, any other text a hint for one more
 * fix round. Each answer is the person's decision, carried out by the core (Boris, 2026-12-14).
 */
async function answerCi(run: Run, frc: FrContext, ci: CiQuestion, options: readonly string[], answer: ChannelAnswer, channel: string): Promise<Driven | 'again'> {
  const { ctx, repo } = run;
  const { action, hint } = coreAnswer(options, ci.actions, answer);
  appendEvent(repo, ctx.now(), { event: 'ci-answer', fr: frc.id, detail: `${action}${hint ? ' with a hint' : ''}` });
  if (action === 'block') {
    return stopFr(run, frc, {
      condition: '12',
      evidence: ciEvidence(ci),
      needed: ci.session?.stop?.needed ?? 'A person finds out why the check is red, changes the FR or the project, then moves the FR back to ready/.',
    });
  }
  if (action === 'rerun') {
    updateFrState(repo, frc.id, (s) => ({ ...s, rerun: { sha: ci.sha, ids: ci.runIds, at: ctx.now().toISOString() } }));
    return 'again';
  }
  return answeredRound(run, frc, 'the red check', ci.checks, hint, answer, channel, { ci: { sha: ci.sha } });
}

/** What a person does about an FR blocked with a red remote uat. */
const UAT_NEEDED = 'A person finds out why uat is red on the test system, changes the FR or the project, then moves the FR back to ready/.';

/**
 * Puts a red `uat` on the test system to a person when no fix round is left (ADR-004 §2.7, FR
 * 0038): the test system may have been down for one run, and the FR's code may be fine. The
 * result and the question go into the run state in one write: a run that breaks here neither runs
 * `uat` a second time nor takes the red result for a round without a commit. The next step writes
 * the comment and sends the question.
 */
function askUat(run: Run, frc: FrContext, uatRemote: NonNullable<FrState['uatRemote']>, uat: UatQuestion): 'again' {
  const { ctx, repo } = run;
  const m = run.deps.m.uat;
  const short = uat.sha.slice(0, 7);
  openCoreQuestion(run, frc.id, { text: m.question(uat.url, short, uat.round), context: m.context(uat.pr), options: uat.actions.map((a) => m.options[a]), uat }, { uatRemote });
  appendEvent(repo, ctx.now(), { event: 'uat-question', fr: frc.id, detail: `${uat.ended} against ${uat.url} on ${short}` });
  return 'again';
}

/** What a person does about an FR blocked with findings left. */
const FINDINGS_NEEDED = 'A person looks at the findings and changes the FR or the code.';

/**
 * Puts findings of the review to a person when no fix round is left (ADR-004 §2.7, FR 0046): the
 * work is built and reviewed, and one decision may let it go on. The commit is published by now;
 * the question names how many findings there are and the PR that holds them, nothing of a finding
 * (ADR-008 §2.2). No answer accepts them: a person who does merges the PR by hand.
 */
function askFindings(run: Run, frc: FrContext, findings: FindingsQuestion): 'again' {
  const m = run.deps.m.findings;
  const count = openFindings(findings.findings).length;
  const short = findings.sha.slice(0, 7);
  openCoreQuestion(run, frc.id, {
    text: m.question(count, short, findings.round),
    context: m.context(readFrState(run.repo, frc.id)?.pr?.url ?? '-'),
    options: findings.actions.map((a) => m.options[a]),
    findings,
  });
  appendEvent(run.repo, run.ctx.now(), { event: 'findings-question', fr: frc.id, detail: `${count} on ${short} after ${findings.round} fix round(s)` });
  return 'again';
}

/** Does what the person's answer about findings says, as answerCi does for a red check. */
async function answerFindings(run: Run, frc: FrContext, q: FindingsQuestion, options: readonly string[], answer: ChannelAnswer, channel: string): Promise<Driven | 'again'> {
  const { action, hint } = coreAnswer<FindingsAction>(options, q.actions, answer);
  appendEvent(run.repo, run.ctx.now(), { event: 'findings-answer', fr: frc.id, detail: `${action}${hint ? ' with a hint' : ''}` });
  if (action === 'block') return stopFr(run, frc, { condition: '7', evidence: findingsEvidence(q), needed: FINDINGS_NEEDED });
  return answeredRound(run, frc, 'the findings of the review', [], hint, answer, channel, { findings: q.findings });
}

/**
 * For a question whose comment on the PR is still missing (a red remote uat, findings of the
 * review): writes the comment that says that egon asks, once; each call tries again until GitHub
 * takes it. A comment GitHub refuses is no reason not to ask. Only the first failure of a row is
 * logged.
 */
function askCommenter(run: Run, id: string, question: QuestionRecord, pr: number): (() => Promise<void>) | undefined {
  const { uat, findings } = question;
  if (uat && !uat.commented) return commenter(run, id, pr, 'uat-comment-failed', uatComment(uat), (q) => (q.uat ? { ...q, uat: { ...q.uat, commented: true } } : q));
  if (findings && !findings.commented) return commenter(run, id, pr, 'findings-comment-failed', findingsComment(findings), (q) => (q.findings ? { ...q, findings: { ...q.findings, commented: true } } : q));
  return undefined;
}

function commenter(run: Run, id: string, pr: number, failed: string, body: string, mark: (q: QuestionRecord) => QuestionRecord): () => Promise<void> {
  const { ctx, repo, gh } = run;
  let written = false;
  let failing = false;
  return async () => {
    if (written) return;
    try {
      await gh.call('POST', gh.path(`issues/${pr}/comments`), { body }, [201]);
    } catch (error) {
      if (error instanceof Stopping) throw error;
      if (!failing) appendEvent(repo, ctx.now(), { event: failed, fr: id, detail: `PR #${pr}: ${errorText(error)}` });
      failing = true;
      return;
    }
    written = true;
    updateFrState(repo, id, (s) => ({ ...s, questions: s.questions.map((q) => (!q.answer && !q.ended ? mark(q) : q)) }));
  };
}

/** Does what the person's answer about a red remote `uat` says, as answerCi does for a red check. */
async function answerUat(run: Run, frc: FrContext, uat: UatQuestion, options: readonly string[], answer: ChannelAnswer, channel: string): Promise<Driven | 'again'> {
  const { ctx, repo } = run;
  const { action, hint } = coreAnswer<UatAction>(options, uat.actions, answer);
  appendEvent(repo, ctx.now(), { event: 'uat-answer', fr: frc.id, detail: `${action}${hint ? ' with a hint' : ''}` });
  if (action === 'block') return stopFr(run, frc, { condition: '12', evidence: uatEvidence(uat), needed: UAT_NEEDED });
  if (action === 'again') {
    // Only the red result goes, as egon resume has it: the stage runs anew for the same commit.
    updateFrState(repo, frc.id, (s) => {
      const { uatRemote: _red, ...rest } = s;
      return rest;
    });
    return 'again';
  }
  return answeredRound(run, frc, 'the red uat', [uat.quoted], hint, answer, channel);
}

/** Findings send the FR back to build, unless the fix rounds are used up (stop 7). */
async function fixRound(run: Run, frc: FrContext, state: FrState, next: NextRound): Promise<Driven | 'again'> {
  if (state.fixRound >= roundsAllowed(state, frc.profile.limits.fixRounds)) {
    const evidence =
      [
        ...findingLines(next.findings),
        ...next.scope,
        // A red check with its link and last lines, not the title alone (2026-12-14). Only what
        // has a link: a CI log is on GitHub already, a local command's output goes into no file
        // of the repository.
        ...next.quoted.map((q) => (q.link ? quotedEvidence(q) : q.title)),
        ...(next.conflict ? [`merging the base at ${next.conflict.base.slice(0, 7)} conflicts in ${next.conflict.files.join(', ')}${next.conflict.lost ? ` (last round lost: ${next.conflict.lost})` : ''}`] : []),
      ].join('\n') || 'findings remain';
    return stopFr(run, frc, { condition: '7', evidence: `After ${state.fixRound} fix round(s):\n${evidence}`, needed: FINDINGS_NEEDED });
  }
  updateFrState(run.repo, frc.id, (s) => ({ ...s, fixRound: s.fixRound + 1, stage: 'build', status: 'running', next }), run.ctx.now());
  appendEvent(run.repo, run.ctx.now(), { event: 'fix-round', fr: frc.id, detail: String(state.fixRound + 1) });
  return 'again';
}

/**
 * Merges the base into the branch, never a rebase (ADR-006 §2.1). A conflict is a fix round:
 * the merge stays open for the build session, with the base commit fixed now; a conflict in
 * the FR folder is Failed, those files are the core's and the owner's (Boris, 01.12.2026).
 */
async function catchUp(run: Run, frc: FrContext): Promise<Driven | 'again'> {
  const { ctx, repo } = run;
  const state = readFrState(repo, frc.id) as FrState;
  const message = catchUpMessage(frc.profile.base, frc.id);
  const base = (await ctx.git.out(['rev-parse', frc.baseRef], { cwd: frc.worktree })).trim();
  const merged = await startMerge(ctx, frc.worktree, base, message, frc.profile.paths.features);
  const at = `${frc.baseRef} at ${base.slice(0, 7)}`;
  if (merged.kind === 'renamed') {
    return fail(run, frc.id, `merging ${at}: git treats a folder as renamed in the FR folder (${merged.frFolder.join(', ')}) and in the code (${merged.code.join(', ')}); a person needs to resolve it, since a merge without that detection would drop the conflict in the code`);
  }
  if (merged.kind === 'merged') {
    const rules = merged.directoryRenames ? '' : ' (without detection of renamed folders: the FR folder)';
    appendEvent(repo, ctx.now(), { event: 'caught-up', fr: frc.id, detail: `${at}: ${message}${rules}` });
    return 'again';
  }
  // Conflicts only in the specs the core writes: the base's side holds, and finalize applies the
  // FR's requirements to it again (ADR-011 §2.5). No session needed.
  const owned = new Set(specPathsOf(frc.fr, frc.profile));
  if (merged.files.every((f) => owned.has(f))) {
    for (const file of merged.files) {
      const theirs = await ctx.git.ok(['cat-file', '-e', `${base}:${file}`], { cwd: frc.worktree });
      if (theirs) await ctx.git.out(['checkout', '--theirs', '--', file], { cwd: frc.worktree });
      await ctx.git.out(theirs ? ['add', '--', file] : ['rm', '--quiet', '--', file], { cwd: frc.worktree });
    }
    await ctx.git.out(['commit', '--quiet', '--no-verify', '--no-edit'], { cwd: frc.worktree });
    appendEvent(repo, ctx.now(), { event: 'caught-up', fr: frc.id, detail: `${at}: ${message} (the specs from the base; finalize writes them again)` });
    return 'again';
  }
  // The core's worktree never keeps a merge open: the session resolves it in its clone, where
  // the build of the round opens it again (work.ts).
  await ctx.git.run(['merge', '--abort'], { cwd: frc.worktree });
  const inFrFolder = merged.files.filter((f) => f.startsWith(`${frc.profile.paths.features}/`));
  if (inFrFolder.length > 0) {
    return fail(run, frc.id, `merging ${at} conflicts in the FR folder (${inFrFolder.join(', ')}); a person needs to resolve it, since a session may not change the FR files`);
  }
  const lockfiles = merged.files.filter((f) => frc.profile.lockfiles.includes(f));
  const round = { findings: [], scope: [], quoted: [], conflict: { base, files: merged.files, lockfiles, ...(state.conflictLost ? { lost: state.conflictLost } : {}) } };
  if (state.fixRound >= roundsAllowed(state, frc.profile.limits.fixRounds)) return fixRound(run, frc, state, round);
  updateFrState(repo, frc.id, (s) => {
    const { conflictLost: _told, ...rest } = s;
    const rules = merged.directoryRenames ? {} : { directoryRenames: false as const };
    return { ...rest, conflict: { base, head: merged.head, files: merged.files, at: ctx.now().toISOString(), ...rules } };
  });
  appendEvent(repo, ctx.now(), { event: 'conflict', fr: frc.id, detail: `${at}: ${merged.files.join(', ')}` });
  return fixRound(run, frc, state, round);
}

/** After the build session of a conflict round: the merge commit holds, or the round is lost. */
async function settleConflict(run: Run, frc: FrContext, pending: PendingConflict): Promise<'again'> {
  const { ctx, repo } = run;
  // The merge was the session's to commit in its clone; the core sees only what it took.
  const problem = (await workMergeOpen(ctx, frc)) ? 'the merge is still open (no merge commit)' : await resolutionProblem(ctx, frc.worktree, pending);
  if (problem === undefined) {
    const done = await resolved(ctx, frc.worktree, pending);
    updateFrState(repo, frc.id, (s) => {
      const { conflict: _settled, ...rest } = s;
      return { ...rest, conflicts: [...(s.conflicts ?? []), done] };
    });
    appendEvent(repo, ctx.now(), { event: 'conflict-resolved', fr: frc.id, detail: `${done.merge.slice(0, 7)}: ${done.files.join(', ')}` });
    return 'again';
  }
  const dropped = await dropRound(ctx, frc.worktree, frc.id, pending);
  await resetWork(ctx, frc, pending.head);
  const at = ctx.now().toISOString();
  updateFrState(repo, frc.id, (s) => {
    const { conflict: _lost, ...rest } = s;
    return { ...rest, conflictLost: problem, ...(dropped ? { dropped: [...(s.dropped ?? []), { sha: dropped, at, reason: problem }] } : {}) };
  });
  appendEvent(repo, ctx.now(), { event: 'conflict-round-lost', fr: frc.id, detail: problem });
  const line = run.deps.m.conflictRoundLost(problem, dropped);
  await run.notify({ event: 'info', fr: frc.id, line, next: run.deps.m.queueGoesOn });
  return 'again';
}

/**
 * An FR built in conversation whose round has no hand-over yet (ADR-012 §2.4): the clone follows
 * the core (finalize, a catch-up) and a conflict round's merge waits open in it, for the person.
 */
async function waitForPerson(run: Run, frc: FrContext, state: FrState): Promise<Driven> {
  try {
    await followCore(run.ctx, frc);
    if (state.conflict) await openConflictMerge(run.ctx, frc, state.conflict, catchUpMessage(frc.profile.base, frc.id));
  } catch (error) {
    // The person may be at work in the clone: what cannot follow now, the next hand-over brings.
    if (!(error instanceof Failure)) throw error;
    appendEvent(run.repo, run.ctx.now(), { event: 'clone-not-followed', fr: frc.id, detail: errorText(error) });
  }
  const line = run.deps.m.conversationWaits(frc.id, state.fixRound);
  await run.notify({ event: 'info', fr: frc.id, line, next: run.deps.m.conversationNext(frc.id) });
  return { next: false, end: 'conversation', message: line };
}

/** A stop: block the FR (ADR-005 §2.2), then merge the blocking PR. */
async function stopFr(run: Run, frc: FrContext, stop: StopReport): Promise<Driven> {
  const { ctx, repo } = run;
  // In conversation a stop goes back to the person, never to blocked/ (ADR-012 §2.6, §2.8).
  const current = readFrState(repo, frc.id);
  if (current?.conversation) {
    appendEvent(repo, ctx.now(), { event: 'conversation-stop', fr: frc.id, detail: stop.condition });
    const back = await fixRound(run, frc, current, { findings: [], scope: [], quoted: [{ title: `Stop condition ${stop.condition} (ADR-005)`, text: `${stop.evidence}\n\nWhat it takes: ${stop.needed}` }] });
    if (back !== 'again') return back;
    return waitForPerson(run, await openFr(ctx, frc.id, repo), readFrState(repo, frc.id) as FrState);
  }
  // Before `down`, which may take minutes: a run cut off there carries the stop out too (FR 0043).
  recordStop(ctx, repo, frc.id, stop);
  const fr: Fr = await readyFrAt(ctx, repo, frc.baseRef, frc.profile, frc.id);
  await downLeft(run, frc);
  return carryOut(run, frc.profile, fr, stop);
}

/** Blocks the FR and goes on with the blocking PR. Said once the FR is blocked, whatever becomes of putting its own away. */
async function carryOut(run: Run, profile: Profile, fr: Fr, stop: StopReport): Promise<Driven> {
  await block(run.ctx, run.repo, run.gh, profile, fr, stop, (r) =>
    run.notify({
      event: 'stopped',
      fr: fr.id,
      line: run.deps.m.stopped(stop.condition, r.pr.number),
      next: run.deps.m.toGoOn(r.pr.url, stop.needed),
    }),
  );
  return driveBlock(run, fr.id);
}

/**
 * The blocking PR, looked at again while its gate only waits for checks or for GitHub: egon merges
 * it by itself after that, so nobody is told to (FR 0053). At most limits.ci_minutes long.
 */
async function driveBlock(run: Run, id: string): Promise<Driven> {
  const start = run.ctx.now().getTime();
  for (;;) {
    const looked = await lookAtBlock(run, id, start);
    if (looked !== 'again') return looked;
    await run.deps.sleep(run.deps.pollSeconds * 1000);
  }
}

/** One look at the blocking PR: CI, gate of kind blocking, merge, clean-up. */
async function lookAtBlock(run: Run, id: string, start: number): Promise<Driven | 'again'> {
  const { ctx, repo, gh } = run;
  const found = readBlockState(repo, id);
  if (!found) return NEXT;
  const state = readFrState(repo, id);
  // First what a cut left of the FR's own (FR 0043). Not while a stop is recorded and the run state
  // does not say `blocked`: no block of this FR came to its end yet, neither the one of this
  // blocking PR nor a person's --block after it (FR 0050).
  const unfinished = state?.stopping !== undefined && state.status !== 'blocked';
  const b = unfinished ? found : await putAway(ctx, repo, gh, id);
  if (!b.putAway && state?.pr) {
    // A person merged the FR's own PR before egon closed it: finished, not blocked (ADR-005 §2.2).
    const own = await gh.pr(state.pr.number);
    if (own.state === 'MERGED') {
      await unblock(ctx, repo, gh, id, b, `PR #${state.pr.number} of FR ${id} was merged; egon finishes the FR and drops its block.`);
      return goOnMerged(run, readFrState(repo, id) as FrState, own.mergeCommit?.oid ?? '');
    }
  }
  const pr = await gh.pr(b.pr.number);
  if (pr.state === 'MERGED') {
    await finishBlock(ctx, repo, gh, id);
    return NEXT;
  }
  // A recorded stop is carried out, never through the FR's worktree, which may be left on the kept
  // branch: the one of this blocking PR while that is open, whose last write was cut (FR 0050); or
  // one recorded since a person closed it, their --block, which was cut off: not asked again (FR 0043).
  if (state?.stopping && lastWriteCut(state, b) === (pr.state === 'OPEN')) {
    const problem = await reservationProblem(ctx, repo, gh, state);
    if (problem) return failLost(run, state, problem);
    const { profile } = await loadBaseProfile(ctx, repo);
    return carryOut(run, profile, await readyFrAt(ctx, repo, `origin/${profile.base}`, profile, id), state.stopping);
  }
  if (pr.state === 'CLOSED') {
    keepBlockNeed(run, id, undefined);
    const line = run.deps.m.blockingPrClosed(b.pr.number);
    await run.notify({ event: 'info', fr: id, line, next: run.deps.m.decideClosed(id, operationOf(repo) === 'autonomous'), closedPr: b.pr.number });
    return { next: false, end: 'closed', message: line };
  }
  const { profile } = await loadBaseProfile(ctx, repo);
  const expected = requiredChecksOf(await baseProtection(gh, profile.base), profile);
  const ci = await waitForChecks(ctx, gh, b.sha, { minutes: profile.limits.ciMinutes, expected, expectChecks: expected.length > 0, sleep: run.deps.sleep, pollSeconds: run.deps.pollSeconds, doing: { fr: id, what: `wait for the checks of #${b.pr.number} at ${b.sha.slice(0, 7)}` } });
  if (ci.verdict === 'red' || ci.verdict === 'no_result' || ci.verdict === 'timeout') {
    keepBlockNeed(run, id, undefined);
    const message = run.deps.m.blockingCi(b.pr.number, ci.verdict);
    await run.notify({ event: 'failed', fr: id, line: message, next: run.deps.m.personLooks(b.pr.url) });
    return { next: false, end: 'failed', message };
  }
  const fr = await readyFrAt(ctx, repo, `origin/${profile.base}`, profile, id);
  const outcome = await merge(ctx, repo, gh, { kind: 'blocking', number: b.pr.number, head: b.sha, fr, profile, sleep: run.deps.sleep }, `Blocks feature request ${id} (stop condition ${b.condition}).`);
  if (outcome.merged) {
    await finishBlock(ctx, repo, gh, id);
    return NEXT;
  }
  const { need } = outcome;
  const said = `the gate of the blocking PR says ${outcome.gate.verdict}: ${outcome.gate.reasons.map((r) => r.message).join('; ')}`;
  keepBlockNeed(run, id, need?.needs);
  if (!need) {
    if (ctx.now().getTime() - start < profile.limits.ciMinutes * 60_000) return 'again';
    await run.notify({ event: 'failed', fr: id, line: said, next: run.deps.m.personLooks(b.pr.url) });
    return { next: false, end: 'failed', message: said };
  }
  const line = outcome.waitingApproval ? need.line : said;
  // The link is the blocking PR's: the FR's own PR, where it had one, is closed.
  await run.notify({ event: 'waiting_approval', needs: need.needs, fr: id, line, next: nextAfter(run, need, b.pr.url), link: b.pr.url });
  return { next: false, end: 'waiting_approval', message: line, needs: need.needs };
}

/** What the blocking PR of an FR needs, in its run state while it waits; written only when it changed. */
function keepBlockNeed(run: Run, id: string, needs: Need | undefined): void {
  const state = readFrState(run.repo, id);
  if (!state || state.status !== 'blocked' || state.needs === needs) return;
  updateFrState(run.repo, id, ({ needs: _before, ...s }) => ({ ...s, ...(needs ? { needs } : {}) }));
}

/** After the merge, by the core or by hand: post_merge, finish, report, notice. */
async function afterMerge(run: Run, frc: FrContext, mergeSha: string, unprotected?: { readonly rules: boolean }): Promise<Driven> {
  const { ctx, repo, gh } = run;
  const id = frc.id;
  // post_merge once per merge: after a halt and `resume`, the FR is finished, not checked again.
  if (readFrState(repo, id)?.postMerged?.sha !== mergeSha) {
    const post = await postMerge(ctx, frc, gh, mergeSha, { sleep: run.deps.sleep, pollSeconds: run.deps.pollSeconds });
    updateFrState(repo, id, (s) => ({ ...s, postMerged: { sha: mergeSha, ok: post.ok } }));
    if (!post.ok) {
      await run.notify(haltNotice(run.deps.m, post.halt));
      return { next: false, end: 'halted', message: post.halt.reason };
    }
  }
  if (await hasWork(run, frc)) await downLeft(run, frc);
  const done = await finish(ctx, repo, gh, frc.profile, id);
  const merged = unprotected ? run.deps.m.mergedUnprotected(id, mergeSha.slice(0, 7), frc.profile.base, unprotected.rules) : run.deps.m.merged(id, mergeSha.slice(0, 7));
  await run.notify({
    event: 'merged',
    fr: id,
    line: done.kept ? `${merged}; ${run.deps.m.commitsKept(done.kept)}` : merged,
    // After a merge the run continues with the queue, watching or not; "nothing to do" was wrong
    // while it took the next FR (egon.works, 2026-12-02). `egon implement finish` drives one FR
    // and takes none after it.
    next: done.afterMerge ? run.deps.m.afterMergeBelow : run.conversation ? run.deps.m.nothingToDo : run.deps.m.queueGoesOn,
    ...(done.afterMerge ? { detail: done.afterMerge } : {}),
  });
  // Said here alone: the FR is complete, and no later look or run comes to it (ADR-005 §2.4).
  if (done.left) {
    const { worktree, clone } = done.left;
    await run.notify({
      event: 'info',
      fr: id,
      line: run.deps.m.leftWork(id, leftLine(done.left, run.deps.m.stayed)),
      next: run.deps.m.leftWorkNext(operationOf(repo) === 'autonomous'),
      stayed: { worktree: worktree !== undefined, clone: clone !== undefined, ...(clone?.command ? { command: clone.command } : {}) },
    });
  }
  return NEXT;
}

/**
 * Whether a merged FR still has the clone and the branch `down` runs on. Without one of them an
 * earlier finish, which ran `down` first, was cut off: a clone made anew only for `down` would stay
 * half made, and count as someone's changes (FR 0058).
 */
async function hasWork(run: Run, frc: FrContext): Promise<boolean> {
  return existsSync(join(frc.work, '.git')) && (await run.ctx.git.ok(['rev-parse', '--verify', '--quiet', `refs/heads/fr/${frc.id}`], { cwd: run.repo.main }));
}

/**
 * `down` wherever an instance of the stage local may be left (ADR-004 §2.2): at an FR's first
 * step in a run, after each of its sessions, before finish and block remove the worktree. It
 * needs the worktree; without one there is nothing it can run in (ADR-004 §2.2, open).
 */
async function downLeft(run: Run, frc: FrContext): Promise<void> {
  if (!hasStage(frc.profile, 'local') || !existsSync(frc.worktree)) return;
  try {
    await downNotice(run, frc, await downInstance(run.ctx, frc));
  } catch (error) {
    // A cleanup that cannot run (the clone went apart, origin unreadable) must not keep the
    // step it comes before from running, block and finish least of all: a notice, as when red.
    if (error instanceof Stopping) throw error;
    appendEvent(run.repo, run.ctx.now(), { event: 'down-failed', fr: frc.id, detail: errorText(error) });
    await run.notify({ event: 'info', fr: frc.id, line: run.deps.m.downRed(errorText(error)), next: run.deps.m.downNext });
  }
}

/** A red `down` is a notice, never a fix round; the result of `uat` stands (ADR-005 §2.3). */
async function downNotice(run: Run, frc: FrContext, down: ExecResult | undefined): Promise<void> {
  if (!down || down.ok) return;
  appendEvent(run.repo, run.ctx.now(), { event: 'down-failed', fr: frc.id, detail: `${down.ended}; log: ${down.log}` });
  await run.notify({ event: 'info', fr: frc.id, line: run.deps.m.downRed(down.ended), next: run.deps.m.downNext, detail: tail(down.output, 20) });
}

/** For `run`: the lock's holder before this run, when its process is gone. */
export function staleLock(repo: Repo, alive: (pid: number) => boolean): string | undefined {
  const held = readLock(repo);
  if (!held || alive(held.pid)) return undefined;
  return `'${held.command}', pid ${held.pid}, since ${held.since}`;
}

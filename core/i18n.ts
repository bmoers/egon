// What the core says to the person who runs it, in their language (Boris, 01.12.2026): the
// notices, the local page, desktop notifications and the labels on the terminal. The language
// comes from `language` in .claude/egon.local.md, else from the profile. Only the core's
// own frame is translated; technical detail (git and GitHub messages) and what sessions wrote
// stay as they are. Headings and keys in FR files are read by the core and stay English.

import type { BaseThen, NoticeLabel, Stayed, Waiting } from './channels.ts';
import { GITHUB_LOGIN } from './fr.ts';
import type { Overlap } from './queue.ts';
import type { ElsewhereFr } from './runstate.ts';
import type { Stage, Status } from './state.ts';
import type { ToolsNews, WaitedNews } from './tools.ts';

/** `claude 2.1.332 → 2.1.339, git …`: names and versions only, which may leave the machine. */
const updatedOf = (news: ToolsNews) => news.updated.map((u) => `${u.tool} ${u.from} → ${u.to}`).join(', ');
const failedOf = (news: ToolsNews) => [...new Set(news.failed.map((f) => f.tool))].join(', ');

/** Who was busy in a night that upgraded nothing: this project or not, and how many others, never a name. */
const busyEn = ({ own, others }: WaitedNews) => {
  if (own) return others === 0 ? 'this project was' : `this project and ${others === 1 ? 'one other' : `${others} others`} on this Mac were`;
  return others === 1 ? 'another project on this Mac was' : `${others} other projects on this Mac were`;
};
const busyDe = ({ own, others }: WaitedNews) => {
  if (own) return others === 0 ? 'dieses Projekt war' : `dieses Projekt und ${others === 1 ? 'ein weiteres' : `${others} weitere`} auf diesem Mac waren`;
  return others === 1 ? 'ein anderes Projekt auf diesem Mac war' : `${others} andere Projekte auf diesem Mac waren`;
};

export type Lang = 'en' | 'de';

export function langOf(code: string): Lang {
  return code.toLowerCase().startsWith('de') ? 'de' : 'en';
}

export interface Messages {
  readonly lang: Lang;
  // Terminal labels
  readonly next: string;
  readonly see: string;
  readonly context: string;
  readonly options: string;
  readonly answerBefore: (deadline: string) => string;
  // Notices of run
  readonly lockTakenOver: (holder: string) => string;
  readonly nothingToDo: string;
  /** egon run as an installed release that the base does not pin (FR 0013). */
  readonly pinMismatch: (base: string, pinned: string, running: string) => string;
  readonly selfUpdated: (to: string, from: string) => string;
  readonly selfUpdateFailed: (to: string, error: string) => string;
  readonly pinnedButOld: (running: string) => string;
  readonly restartsWithIt: string;
  /** The tools of an autonomous Mac (ADR-010 §2.10). */
  readonly toolsUpdated: (list: string) => string;
  readonly toolsFailed: (list: string, log: string) => string;
  /** The same, said again at every start while it stands: since that night (UTC). */
  readonly toolsFailedAt: (at: string, list: string, log: string) => string;
  /**
   * A night that upgraded nothing because a project stayed busy, with its time (UTC): two such
   * nights are often alike, and a run that watches leaves out a line it has just said.
   */
  readonly toolsWaited: (at: string, waited: WaitedNews) => string;
  readonly toolsMajor: (tool: string, version: string, running: string, owner: string) => string;
  readonly toolsNext: string;
  /** egon's Docker VM after its night (ADR-010 §2.12). */
  readonly vmPruneFailed: (steps: string, log: string) => string;
  readonly vmLow: (percent: number) => string;
  readonly claudeChecked: (version: string) => string;
  readonly claudeCheckFailed: (version: string, detail: string) => string;
  readonly claudeCheckNext: string;
  readonly gitChecked: (version: string) => string;
  readonly gitCheckFailed: (version: string, detail: string) => string;
  readonly gitCheckNext: string;
  readonly nodeRestart: (to: string, from: string) => string;
  /** This Mac is set up by egon host install below the level this egon needs (ADR-010 §2.11). */
  readonly hostBehind: (level: number, need: number) => string;
  readonly updateByHand: string;
  readonly updateThenRun: string;
  readonly seeStatus: string;
  readonly nothingToTake: string;
  readonly nothingToTakeWaiting: (waiting: string) => string;
  /** FRs in ready/ that egon does not take, with why (egon next shows the same). */
  readonly notTaken: (refused: string) => string;
  /** FRs in ready/ another person moved there, left to their egon (ADR-013 §2.3). */
  readonly leftToOthers: (others: readonly { readonly id: string; readonly by: string }[]) => string;
  readonly othersNext: string;
  readonly fixRefused: string;
  readonly moveToReady: string;
  /** While run watches: what the person can do, and that egon takes it on its own. */
  readonly watchingNext: string;
  /**
   * `verify` red on the base. While the run tries again by itself (`again`), the line leaves out
   * how it ended: it stays the same from try to try, so the person hears it once.
   */
  readonly baseRed: (ref: string, sha: string, ended: string, then: BaseThen, tries: number) => string;
  /** What comes next for a red base; `due`: from when the next run tries again (`run`). */
  readonly fixBase: (base: string, then: BaseThen, autonomous: boolean, due?: string) => string;
  readonly seeStatusRunAgain: string;
  /** Autonomous the run state is the core user's, in /var/egon (ADR-010): a person sees it so. */
  readonly hostStatus: string;
  readonly seeHostStatus: string;
  readonly seeHostStatusDaemon: string;
  readonly unexpected: (error: string) => string;
  readonly unexpectedStill: (since: string, error: string) => string;
  /** The same unexpected end so often in a row that its FR is Failed now (FR 0058). */
  readonly unexpectedFailed: (id: string, times: number, error: string) => string;
  /** The line of a state said again, with since when: in brackets, so no mark follows a command in it. */
  readonly unchangedSince: (line: string, since: string) => string;
  readonly conflictRoundLost: (reason: string, dropped: string | undefined) => string;
  readonly downRed: (ended: string) => string;
  readonly downNext: string;
  readonly notReserved: (reason: string) => string;
  /** FRs another instance reserved (ADR-013 §2.5), each with who holds it and since when, where its reservation says. */
  readonly reservedElsewhere: (frs: readonly ElsewhereFr[]) => string;
  /** FRs that wait for FRs reserved elsewhere whose `touches` overlap theirs (ADR-013 §2.6). */
  readonly waitsForElsewhere: (frs: readonly { readonly id: string; readonly with: readonly Overlap[] }[]) => string;
  /** One such FR in the line of a run with nothing to take: what it waits for. */
  readonly waitingElsewhere: (overlap: Overlap) => string;
  readonly overlapNext: string;
  /** Reservations elsewhere older than 24 hours without an open pull request (ADR-013 §2.7). */
  readonly leftBehind: (frs: readonly ElsewhereFr[]) => string;
  readonly leftBehindNext: string;
  /** A reservation that names this instance, without run state here (ADR-013 §2.5). */
  readonly reservedHereWithoutState: (frs: readonly ElsewhereFr[]) => string;
  /** An FR built in a person's conversation waits for its hand-over (ADR-012 §2.4). */
  readonly conversationWaits: (id: string, round: number) => string;
  readonly conversationNext: (id: string) => string;
  readonly queueGoesOn: string;
  readonly fixThenResume: (id: string, autonomous?: boolean) => string;
  /** The way on for an FR whose reservation is gone or someone else's now (ADR-013 §2.7). */
  readonly letGoHere: (id: string, conversation: boolean) => string;
  readonly stateMissing: (id: string) => string;
  readonly restoreOrDelete: string;
  readonly prClosed: (n: number) => string;
  readonly blockingPrClosed: (n: number) => string;
  /** A PR of an FR in ready/ was closed without a merge: the person's two ways (Boris, 2026-12-14). */
  readonly decideClosed: (id: string, autonomous: boolean) => string;
  /** The FR lies in done/ on the base, merged by a person: egon lets it go. */
  readonly releasedDone: (id: string, base: string, archive: string) => string;
  /**
   * A pull request that waits (FR 0053): for an approval, after which egon merges; for a person's
   * merge; for both. `watching`: run waits and looks again by itself; else the person starts it
   * again. `finish`: the ID of an FR built in conversation, outside a watching run (ADR-012 §2.7).
   */
  readonly afterApproval: (url: string, watching: boolean, finish?: string) => string;
  readonly afterMerge: (url: string, watching: boolean, finish?: string) => string;
  readonly afterApprovalAndMerge: (url: string, watching: boolean, finish?: string) => string;
  readonly stopped: (condition: string, pr: number) => string;
  readonly toGoOn: (url: string, needed: string) => string;
  readonly blockingCi: (n: number, verdict: string) => string;
  readonly personLooks: (url: string) => string;
  readonly fixBaseThenResume: string;
  /** After red checks on the base: the commands that re-run the failed jobs. */
  readonly rerunThenResume: (commands: string) => string;
  readonly merged: (id: string, sha: string) => string;
  /** A finished FR's working copies that stayed (ADR-005 §2.4): the words `leftLine` puts between their paths and changes. */
  readonly stayed: { readonly worktree: string; readonly clone: string; readonly changedBy: (command: string) => string };
  readonly leftWork: (id: string, folders: string) => string;
  /** Added to the line of `merged`: commits from a detached HEAD in the worktree, kept on a branch. */
  readonly commitsKept: (branch: string) => string;
  readonly leftWorkNext: (autonomous: boolean) => string;
  /**
   * Merged by the core on a base without protection with a required check (ADR-006 §2.1): its
   * own gate alone. `rules`: the base has rules or protection, but no required check.
   */
  readonly mergedUnprotected: (id: string, sha: string, base: string, rules: boolean) => string;
  /** After a local env file kept the run from taking an FR (FR 0021). */
  readonly localEnvNext: string;
  readonly localEnvNextHost: string;
  readonly localEnvIgnoreNext: string;
  /** The agent's wrapper keeps fewer names than needed (ADR-010 §2.13): install once more. */
  readonly agentExecNext: string;
  /** A profile name an autonomous agent cannot get (ADR-010 §2.13): the profile is the fix. */
  readonly agentNameNext: string;
  /** After the merge: the owner checklist's steps that are left. */
  readonly afterMergeBelow: string;
  /** While a PR waits for a person, before the merge. */
  readonly checklistBeforeMerge: string;
  readonly stillOpen: (text: string) => string;
  /**
   * The core's question about a red check (ADR-008 §2.1): the check, the commit and why egon asks;
   * the context names the run's link and the PR, where the log's lines are (no log leaves the
   * machine over a channel, §2.2). `stop`: the condition the build session reported.
   */
  readonly ci: {
    readonly question: (why: 'unread' | 'rounds' | 'unchanged', checks: string, sha: string, round: number, stop?: string) => string;
    readonly context: (runs: string, pr: string) => string;
    readonly options: { readonly rerun: string; readonly round: string; readonly block: string };
  };
  /**
   * The core's question about a red `uat` on the test system with the fix rounds used up (FR 0038):
   * egon's own text, never a line of the output (ADR-008 §2.2).
   */
  readonly uat: {
    readonly question: (url: string, sha: string, round: number) => string;
    readonly context: (pr: string) => string;
    readonly options: { readonly again: string; readonly round: string; readonly block: string };
  };
  /**
   * The core's question about findings of the review with the fix rounds used up (FR 0046): egon's
   * own text, nothing of a finding (ADR-008 §2.2); the context names the PR, where they are.
   */
  readonly findings: {
    readonly question: (count: number, sha: string, round: number) => string;
    readonly context: (pr: string) => string;
    readonly options: { readonly round: string; readonly block: string };
  };
  /** The run took an FR (started): the line on the terminal and the page, and how to follow it. */
  readonly started: (title: string) => string;
  readonly startedNext: (id: string) => string;
  /** The same as a desktop notification. */
  readonly startedEvent: (id: string, title: string) => string;
  /**
   * Telegram (ADR-008): what leaves the machine is catalog text, FR and PR link only; the FR's
   * title and the Mac's name for `started` and where the details lie (Boris, 2026-12-10); the
   * base branch's name and release tags where a run waits (Boris, 2026-12-15).
   */
  readonly tg: {
    /** `status`: the command that shows the details on the machine; `machine`: its name. */
    readonly notice: (event: NoticeLabel, fr?: string, status?: string, machine?: string) => string | undefined;
    /** The run on `machine` took an FR. */
    readonly started: (fr: string, title: string, machine: string) => string;
    /** A reminder: the same failure, or the same state that waits for a person, since then (UTC). */
    readonly sameSince: (since: string) => string;
    /** A PR of the FR was closed without a merge, the FR in ready/: the queue waits for the person's decision. */
    readonly closedPr: (fr: string, pr: number, machine: string, autonomous: boolean) => string;
    /** A finished FR's working copies stayed: which, and the profile's command that changed the clone last (FR 0058). */
    readonly stayed: (fr: string, stayed: Stayed, machine: string, autonomous: boolean) => string;
    /** The run takes no FR and waits: what for and until when; it has not failed. */
    readonly waiting: (w: Waiting, status?: string, machine?: string) => string;
    /**
     * Reservations of other instances that look left behind (ADR-013 §2.7): the FR, the instance's
     * name and the date go out, with the ways on and where the details are (FR 0029).
     */
    readonly leftBehind: (frs: readonly ElsewhereFr[], status?: string, machine?: string) => string;
    /** egon installed the pinned release itself (updated). */
    readonly updated: (release: string) => string;
    /** The tools of an autonomous Mac: tool names and versions only (ADR-010 §2.10). */
    readonly tools: (news: ToolsNews, machine?: string) => string | undefined;
    readonly question: (fr: string, stage: string) => string;
    readonly howToAnswer: (deadline: string, withOptions: boolean) => string;
    readonly loose: string;
    readonly alreadyAnswered: string;
    readonly taken: string;
    /** Once the core has taken the answer: what it took, and that the FR continues. */
    readonly accepted: (answer: string, fr: string) => string;
    readonly test: string;
    // A group (ADR-008 §2.2, 2026-12-09): answers by button only, from the people named.
    readonly howToAnswerGroup: (deadline: string, withOptions: boolean) => string;
    /** The button for an answer in the person's own words. */
    readonly ownAnswer: string;
    /** Shown to the person who pressed it, for a moment. */
    readonly writeBelow: string;
    /** The prompt; it starts with the name, which mentions the person. The ID closes it. */
    readonly prompt: (name: string, fr: string, id: string) => string;
    readonly placeholder: string;
    /** Shown only to someone not in people who pressed a button. */
    readonly onlyRegistered: string;
    readonly acceptedFrom: (name: string, answer: string, fr: string) => string;
    readonly alreadyAnsweredBy: (name: string) => string;
    /** The description of /open in Telegram's command menu. */
    readonly openCommand: string;
  };
  readonly answerInChannelBefore: (deadline: string) => string;
  // Desktop notifications: only an FR ID and what happened, never text from a session.
  readonly questionOpen: (id: string) => string;
  readonly event: (event: string, id: string | undefined) => string;
  readonly testNotification: string;
  /** Once per run, when notifications fail; the page and the terminal still have the text. */
  readonly notifyFailed: (reason: string) => string;
  readonly localPage: string;
  /** The local page (docs/design): labels, sentences and the formats of numbers and times. */
  readonly page: PageMessages;
}

/** A label for every status the page shows; never a status without one (docs/design/README.md). */
export type PageStatus = Status | 'waiting_merge' | 'halted' | 'idle' | 'passing' | 'failing' | 'answered' | 'expired';

export interface PageMessages {
  readonly title: (open: number, repo: string) => string;
  readonly locale: string;
  readonly status: Readonly<Record<PageStatus, string>>;
  readonly stage: Readonly<Record<Stage, string>>;
  readonly stageLabel: string;
  readonly stepDone: string;
  readonly stepCurrent: string;
  readonly stepFailed: string;
  readonly kind: Readonly<Record<NoticeLabel, string>>;
  readonly openQuestions: string;
  readonly openCount: (n: number) => string;
  readonly inProgress: string;
  readonly frCount: (n: number) => string;
  /** FRs another instance of egon builds (ADR-013 §2.5), as the run last saw them on origin. */
  readonly elsewhere: string;
  readonly elsewhereBy: (instance: string | undefined) => string;
  readonly elsewhereLost: string;
  readonly elsewhereSince: string;
  readonly elsewhereSeen: string;
  readonly notices: string;
  readonly newestFirst: string;
  readonly counter: (n: number) => string;
  readonly verifyOnBase: string;
  /** Followed by the branch in code. */
  readonly verifyOn: string;
  readonly notRunYet: string;
  readonly haltedSince: string;
  /** While run watches (ADR-002 §2.3). */
  readonly watchingSince: string;
  readonly nextLook: string;
  /** While run is at work; what it does stands below, in egon's English words (FR 0054). */
  readonly workingSince: string;
  /** The session that runs now on an FR card. */
  readonly session: (kind: string) => string;
  readonly effort: string;
  readonly since: string;
  readonly lastSteps: string;
  readonly follow: string;
  /** Title of the link from the FR ID to its file on GitHub. */
  readonly frFile: string;
  /** Read before the area of an FR in a monorepo (ADR-003 §2.3). */
  readonly area: string;
  readonly haltNext: string;
  /** Below the commands that re-run the failed jobs of red checks. */
  readonly haltNextRerun: string;
  readonly answerBefore: string;
  /** Minutes from now, already rounded up: "in 38 min", "in 1 h 58 min". */
  readonly inTime: (minutes: number) => string;
  readonly context: string;
  readonly lines: (n: number) => string;
  readonly chooseOne: string;
  readonly ownWords: string;
  readonly yourAnswer: string;
  readonly freeTextWins: string;
  readonly sendAnswer: string;
  readonly continuesWhenAnswered: (fr: string) => string;
  readonly answeredAt: string;
  readonly answeredIn: (channel: string) => string;
  readonly noAnswerBy: string;
  readonly expiredWhat: string;
  readonly expiredNext: string;
  readonly nextStep: string;
  readonly fixRound: (n: number, of: number | undefined) => string;
  /** Settled notices, folded (FR 0009). */
  readonly earlier: (n: number) => string;
  /** The button that ends a watching run's pause (FR 0007). */
  readonly lookAgain: string;
  /** The Review step of the stepper during a fix round (FR 0006). */
  readonly reviewInFixRound: (n: number, of: number | undefined) => string;
  readonly noFixRound: string;
  readonly noPr: string;
  readonly pr: (n: number) => string;
  /** The name of a link to an FR's file on GitHub. */
  readonly frOnGitHub: (id: string) => string;
  readonly tokens: string;
  /** Tokens a session read from the prompt cache, apart from the others. */
  readonly cacheReads: string;
  readonly cost: string;
  readonly costValue: (usd: string) => string;
  readonly duration: string;
  /** Whole minutes and seconds: "14 min 02 s", "1 h 02 min". */
  readonly durationValue: (seconds: number) => string;
  readonly failedSince: string;
  /** The title of a blocked FR's alert (FR 0001): the stop condition by its number. */
  readonly stoppedBy: (condition: string) => string;
  /** Before the link to the PR that moves a blocked FR to blocked/. */
  readonly blockingPr: string;
  readonly noQuestions: string;
  readonly noQuestionsText: string;
  readonly nothingInProgress: string;
  readonly nothingInProgressText: string;
  readonly noNotices: string;
  readonly noNoticesText: string;
  readonly servedOn: (host: string) => string;
  readonly runStarted: string;
  readonly hintTitle: string;
  readonly hintWhy: string;
  readonly hintStep1: string;
  readonly hintStep2: string;
  readonly hintNote: string;
  readonly notFoundTitle: string;
  readonly notFoundText: string;
  readonly backToDashboard: string;
}

const pad = (n: number): string => String(n).padStart(2, '0');

function durationParts(seconds: number, h: string, min: string, s: string): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours > 0 ? `${hours} ${h} ${pad(minutes)} ${min}` : `${minutes} ${min} ${pad(total % 60)} ${s}`;
}

/**
 * A deadline as a person reads it: weekday, date and time in this machine's time zone, with the
 * zone's name, since a message in a chat is read later and elsewhere (`Do 10.12. 17:08 MEZ`,
 * `Thu 10 Dec, 17:08 CET`). The run state keeps the ISO time; one that does not parse stays as it is.
 */
/**
 * The reservations a Telegram message names (FR 0029): at most this many, and an instance's name
 * only in the form of a GitHub login. A name may have dots (`mac-mini.2`), and Telegram makes a
 * link of anything that reads as a domain, with a preview its server fetches, even in plain text:
 * someone who can push a reservation could put a link into the person's chat from their own bot
 * (security review of FR 0029). The terminal and the page show every name as it is.
 */
const TG_LEFT_MAX = 10;
function tgLeft(frs: readonly ElsewhereFr[], hidden: string, locale: string): { readonly list: string; readonly more: number } {
  const named = frs.slice(0, TG_LEFT_MAX).map((f) => {
    const who = f.instance !== undefined && GITHUB_LOGIN.test(f.instance) ? f.instance : hidden;
    return `FR ${f.id} (${who}${f.since ? `, ${deadlineAt(f.since, locale)}` : ''})`;
  });
  return { list: named.join(', '), more: frs.length - named.length };
}

function deadlineAt(iso: string, locale: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const german = locale.startsWith('de');
  const parts = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: german ? 'numeric' : 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).formatToParts(at);
  if (!german) return parts.map((p) => p.value).join('');
  // German short, without the dot after the weekday and the commas Intl adds (Boris, 2026-12-10).
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday').replace(/\.$/, '')} ${part('day')}.${part('month')}. ${part('hour')}:${part('minute')} ${part('timeZoneName')}`;
}

/**
 * The command that lets an FR go here whose reservation is gone or someone else's (ADR-013 §2.7):
 * one built in a conversation is cancelled, also where it is in no folder of the base yet; any
 * other is released by resume.
 */
export function letGoCommand(id: string, conversation: boolean): string {
  return conversation ? `egon implement cancel ${id}` : `egon resume ${id} --rebuild`;
}

function inParts(minutes: number, h: string, min: string): string {
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes} ${min}`;
  return minutes % 60 === 0 ? `${hours} ${h}` : `${hours} ${h} ${minutes % 60} ${min}`;
}

const PAGE_EN: PageMessages = {
  title: (n, repo) => `${n > 0 ? `(${n}) ` : ''}egon · ${repo}`,
  locale: 'en-GB',
  status: {
    running: 'Running',
    idle: 'Watching',
    waiting_input: 'Waiting for input',
    waiting_approval: 'Waiting for approval',
    waiting_merge: 'Waiting for merge',
    failed: 'Failed',
    blocked: 'Blocked',
    complete: 'Complete',
    halted: 'Halted',
    passing: 'Passing',
    failing: 'Failing',
    answered: 'Answered',
    expired: 'Expired',
  },
  stage: { build: 'Build', review: 'Review', deploy: 'Deploy' },
  stageLabel: 'Stage',
  stepDone: ' (done)',
  stepCurrent: ' (current)',
  stepFailed: ' (failed)',
  kind: { question: 'Question', started: 'Started', waiting_approval: 'Needs approval', waiting_merge: 'Needs merge', waiting: 'Waiting', failed: 'Failed', merged: 'Merged', halted: 'Halted', stopped: 'Stopped', report: 'Report', info: 'Info', updated: 'Updated', tools: 'Tools' },
  openQuestions: 'Open questions',
  openCount: (n) => `${n} open, soonest deadline first`,
  inProgress: 'In progress',
  frCount: (n) => (n === 1 ? '1 FR' : `${n} FRs`),
  elsewhere: 'Built elsewhere',
  elsewhereBy: (instance) => (instance ? `Built by ${instance}` : 'Built by someone unknown'),
  elsewhereLost: 'Reserved under this instance\'s name, without run state here',
  elsewhereSince: 'reserved',
  elsewhereSeen: 'seen on origin',
  notices: 'Notices',
  newestFirst: 'newest first',
  counter: (n) => (n === 1 ? 'open question' : 'open questions'),
  verifyOnBase: 'verify on the base',
  verifyOn: 'verify on',
  notRunYet: 'not run yet',
  haltedSince: 'Halted since',
  watchingSince: 'Watching since',
  nextLook: 'next check of GitHub',
  workingSince: 'Working since',
  session: (kind) => `${kind} session`,
  effort: 'effort',
  since: 'since',
  lastSteps: 'Last steps',
  follow: 'Follow it in a terminal:',
  frFile: 'the FR on GitHub',
  area: 'Area',
  haltNext: 'Fix the base, then run egon resume',
  haltNextRerun: 'Fix the cause, re-run the failed jobs with the command above, then run egon resume; it looks at the checks again first.',
  answerBefore: 'Answer before',
  inTime: (m) => `in ${inParts(m, 'h', 'min')}`,
  context: 'Context',
  lines: (n) => (n === 1 ? '1 line' : `${n} lines`),
  chooseOne: 'Choose one',
  ownWords: 'Or answer in your own words',
  yourAnswer: 'Your answer',
  freeTextWins: 'Free text takes precedence over the selected option.',
  sendAnswer: 'Send answer',
  continuesWhenAnswered: (fr) => `egon continues FR ${fr} as soon as you answer.`,
  answeredAt: 'answered at',
  answeredIn: (c) => `answered in ${c}`,
  noAnswerBy: 'No answer by',
  expiredWhat: 'egon stops the FR with stop condition 11; it goes to blocked/.',
  expiredNext: 'Answer the question in the FR, then move it back to ready/.',
  nextStep: 'Next step',
  fixRound: (n, of) => (of === undefined ? `Fix round ${n}` : `Fix round ${n} of ${of}`),
  reviewInFixRound: (n, of) => (of === undefined ? `Review, fix round ${n}` : `Review, fix round ${n} of ${of}`),
  lookAgain: 'Look again now',
  earlier: (n) => `Earlier (${n})`,
  noFixRound: 'No fix round yet',
  noPr: 'No pull request yet',
  pr: (n) => `Pull request #${n}`,
  frOnGitHub: (id) => `FR ${id} on GitHub`,
  tokens: 'Tokens',
  cacheReads: 'Cache reads',
  cost: 'Cost',
  costValue: (usd) => `$${usd}`,
  duration: 'Duration',
  durationValue: (s) => durationParts(s, 'h', 'min', 's'),
  failedSince: 'Failed since',
  stoppedBy: (c) => `Stopped by condition ${c}`,
  blockingPr: 'Blocking PR',
  noQuestions: 'No open questions',
  noQuestionsText: 'egon asks here when it cannot decide alone. You can leave this tab open.',
  nothingInProgress: 'Nothing in progress',
  nothingInProgressText: 'egon shows an FR here as soon as it takes one.',
  noNotices: 'No notices yet',
  noNoticesText: 'What happens in this run appears here.',
  servedOn: (h) => `Served on ${h}`,
  runStarted: 'Run started',
  hintTitle: 'Open the link from your terminal',
  hintWhy: 'This page responds only to the browser that egon run opened. This browser has no session cookie yet.',
  hintStep1: 'Go to the terminal where egon run is running.',
  hintStep2: 'Open the link it printed. It looks like this:',
  hintNote: 'The link contains the key for this run only. Nothing leaves your machine.',
  notFoundTitle: 'This page does not exist',
  notFoundText: 'The run may have ended, or the address has a typo.',
  backToDashboard: 'Back to the dashboard',
};

const PAGE_DE: PageMessages = {
  title: PAGE_EN.title,
  locale: 'de-CH',
  status: {
    running: 'Läuft',
    idle: 'Wartet',
    waiting_input: 'Wartet auf Eingabe',
    waiting_approval: 'Wartet auf Freigabe',
    waiting_merge: 'Wartet auf Merge',
    failed: 'Fehlgeschlagen',
    blocked: 'Blockiert',
    complete: 'Abgeschlossen',
    halted: 'Angehalten',
    passing: 'Grün',
    failing: 'Rot',
    answered: 'Beantwortet',
    expired: 'Abgelaufen',
  },
  stage: { build: 'Bauen', review: 'Review', deploy: 'Deployment' },
  stageLabel: 'Phase',
  stepDone: ' (erledigt)',
  stepCurrent: ' (aktuell)',
  stepFailed: ' (fehlgeschlagen)',
  kind: { question: 'Frage', started: 'Gestartet', waiting_approval: 'Braucht Freigabe', waiting_merge: 'Braucht Merge', waiting: 'Wartet', failed: 'Fehlgeschlagen', merged: 'Gemergt', halted: 'Angehalten', stopped: 'Gestoppt', report: 'Bericht', info: 'Info', updated: 'Aktualisiert', tools: 'Werkzeuge' },
  openQuestions: 'Offene Fragen',
  openCount: (n) => `${n} offen, früheste Frist zuerst`,
  inProgress: 'In Arbeit',
  frCount: (n) => (n === 1 ? '1 FR' : `${n} FRs`),
  elsewhere: 'Anderswo in Arbeit',
  elsewhereBy: (instance) => (instance ? `Gebaut von ${instance}` : 'Gebaut von jemand Unbekanntem'),
  elsewhereLost: 'Unter dem Namen dieser Instanz reserviert, ohne Laufzustand hier',
  elsewhereSince: 'reserviert',
  elsewhereSeen: 'auf origin gesehen',
  notices: 'Meldungen',
  newestFirst: 'neueste zuerst',
  counter: (n) => (n === 1 ? 'offene Frage' : 'offene Fragen'),
  verifyOnBase: 'verify auf der Basis',
  verifyOn: 'verify auf',
  notRunYet: 'noch nicht gelaufen',
  haltedSince: 'Angehalten seit',
  watchingSince: 'Wartet seit',
  nextLook: 'nächster Blick auf GitHub',
  workingSince: 'Arbeitet seit',
  session: (kind) => `Session ${kind}`,
  effort: 'Effort',
  since: 'seit',
  lastSteps: 'Letzte Schritte',
  follow: 'Im Terminal mitlesen:',
  frFile: 'der FR auf GitHub',
  area: 'Bereich',
  haltNext: 'Die Basis reparieren, dann egon resume',
  haltNextRerun: 'Ursache beheben, die gescheiterten Jobs mit dem Befehl oben neu starten, dann egon resume; es prüft die Checks vorher noch einmal.',
  answerBefore: 'Antworten bis',
  inTime: (m) => `in ${inParts(m, 'Std.', 'Min.')}`,
  context: 'Kontext',
  lines: (n) => (n === 1 ? '1 Zeile' : `${n} Zeilen`),
  chooseOne: 'Eine Möglichkeit wählen',
  ownWords: 'Oder in eigenen Worten antworten',
  yourAnswer: 'Antwort',
  freeTextWins: 'Freitext hat Vorrang vor der Auswahl.',
  sendAnswer: 'Antwort senden',
  continuesWhenAnswered: (fr) => `egon setzt FR ${fr} fort, sobald die Antwort da ist.`,
  answeredAt: 'beantwortet um',
  answeredIn: (c) => `in ${c} beantwortet`,
  noAnswerBy: 'Keine Antwort bis',
  expiredWhat: 'egon stoppt den FR mit Stoppbedingung 11; er geht nach blocked/.',
  expiredNext: 'Die Frage im FR beantworten, dann den FR zurück nach ready/ legen.',
  nextStep: 'Nächster Schritt',
  fixRound: (n, of) => (of === undefined ? `Fix-Runde ${n}` : `Fix-Runde ${n} von ${of}`),
  reviewInFixRound: (n, of) => (of === undefined ? `Review, Fix-Runde ${n}` : `Review, Fix-Runde ${n} von ${of}`),
  lookAgain: 'Jetzt nachsehen',
  earlier: (n) => `Früher (${n})`,
  noFixRound: 'Noch keine Fix-Runde',
  noPr: 'Noch kein Pull Request',
  pr: (n) => `Pull Request #${n}`,
  frOnGitHub: (id) => `FR ${id} auf GitHub`,
  tokens: 'Tokens',
  cacheReads: 'Cache-Reads',
  cost: 'Kosten',
  costValue: (usd) => `${usd} USD`,
  duration: 'Dauer',
  durationValue: (s) => durationParts(s, 'Std.', 'Min.', 's'),
  failedSince: 'Fehlgeschlagen seit',
  stoppedBy: (c) => `Gestoppt durch Bedingung ${c}`,
  blockingPr: 'Blockierender PR',
  noQuestions: 'Keine offenen Fragen',
  noQuestionsText: 'egon fragt hier, wenn es allein nicht entscheiden kann. Der Tab darf offen bleiben.',
  nothingInProgress: 'Nichts in Arbeit',
  nothingInProgressText: 'egon zeigt hier einen FR, sobald es einen nimmt.',
  noNotices: 'Noch keine Meldungen',
  noNoticesText: 'Was in diesem Lauf geschieht, erscheint hier.',
  servedOn: (h) => `Ausgeliefert auf ${h}`,
  runStarted: 'Lauf gestartet um',
  hintTitle: 'Den Link aus dem Terminal öffnen',
  hintWhy: 'Diese Seite antwortet nur dem Browser, den egon run geöffnet hat. Dieser Browser hat noch kein Sitzungs-Cookie.',
  hintStep1: 'Zum Terminal wechseln, in dem egon run läuft.',
  hintStep2: 'Den Link öffnen, den es ausgegeben hat. Er sieht so aus:',
  hintNote: 'Der Link enthält den Schlüssel nur für diesen Lauf. Nichts verlässt den Rechner.',
  notFoundTitle: 'Diese Seite gibt es nicht',
  notFoundText: 'Vielleicht ist der Lauf zu Ende, oder die Adresse hat einen Tippfehler.',
  backToDashboard: 'Zurück zum Dashboard',
};

/** How egon goes on once the person has done `what`: by itself, by `egon run`, or by `finish` of this FR. */
const goesOnEn = (what: string, watching: boolean, finish?: string) =>
  finish ? `after the ${what}, in the conversation: egon implement finish ${finish}` : watching ? `egon is watching and continues after the ${what}` : `after the ${what}, start egon run again`;
/** `what` with its article, in the dative. */
const goesOnDe = (what: string, watching: boolean, finish?: string) =>
  finish ? `nach ${what}, in der Konversation: egon implement finish ${finish}` : watching ? `egon wartet und macht nach ${what} weiter` : `nach ${what} egon run neu starten`;

const EVENTS_DE: Record<string, string> = {
  started: 'gestartet',
  stopped: 'gestoppt',
  failed: 'fehlgeschlagen',
  halted: 'Warteschlange angehalten',
  waiting_approval: 'wartet auf Freigabe',
  waiting_merge: 'wartet auf Merge',
  waiting: 'wartet',
  merged: 'gemergt',
};

export const MESSAGES: Readonly<Record<Lang, Messages>> = {
  en: {
    lang: 'en',
    next: 'next',
    see: 'see',
    context: 'context',
    options: 'options',
    answerBefore: (d) => `answer before ${deadlineAt(d, PAGE_EN.locale)}`,
    lockTakenOver: (h) => `took over the lock of a process that no longer exists: ${h}`,
    nothingToDo: 'nothing to do',
    pinMismatch: (b, p, r) => `${b} pins egon ${p}; this run is egon ${r}`,
    selfUpdated: (to, from) => `egon follows the pin: installed ${to} (it was running ${from})`,
    selfUpdateFailed: (to, error) => `the pin requires egon ${to}, but installing it failed: ${error}`,
    pinnedButOld: (running) => `it is already installed, but this run is still on egon ${running}`,
    restartsWithIt: 'the daemon restarts with it within a few minutes',
    toolsUpdated: (list) => `egon's tools on this Mac were updated: ${list}`,
    toolsFailed: (list, log) => `the nightly update of egon's tools failed: ${list}; brew's output is in ${log}`,
    toolsFailedAt: (at, list, log) => `the nightly update of egon's tools failed (${at} UTC): ${list}; brew's output is in ${log}, and it tries again the next night`,
    toolsWaited: (at, w) => `the nightly update of egon's tools (${at} UTC) upgraded nothing and left ${w.tools.join(', ')} to the next night: it waited ${w.minutes} minutes, and ${busyEn(w)} still busy`,
    toolsMajor: (tool, version, running, owner) =>
      `${tool} ${version} is available; egon's tools stay on ${tool} ${running} until a person upgrades them. Once every project on this Mac supports it (engines in package.json, for example), run as ${owner}: brew upgrade ${tool}`,
    toolsNext: 'egon host list shows the tools and the last nightly update',
    vmPruneFailed: (steps, log) => `the nightly prune of egon's Docker VM failed for this project (${steps}); its output is in ${log}`,
    vmLow: (percent) => `egon's Docker VM has ${percent}% of its disk free after last night's prune, which also removed unused images and the build cache; to give it more, raise instance.disk in the profile and run egon host install --yes`,
    claudeChecked: (v) => `claude ${v} passed egon's check for new Claude Code versions`,
    claudeCheckFailed: (v, detail) => `claude ${v} failed egon's check for new Claude Code versions, so no FR continues: ${detail}`,
    claudeCheckNext: 'egon checks again every 30 minutes; meanwhile, a person can install another claude as the owner of Homebrew: brew upgrade --cask claude-code',
    gitChecked: (v) => `git ${v} passed egon's check for a new git`,
    gitCheckFailed: (v, detail) => `git ${v} failed egon's check for a new git, so no FR continues: ${detail}`,
    gitCheckNext: "egon checks again every 30 minutes; egon host do doctor tries the same fetch as the project's core user",
    nodeRestart: (to, from) => `Homebrew's node is ${to}, but this run uses ${from}: the run ends, and launchd restarts it on the new one`,
    hostBehind: (level, need) =>
      `egon host install must run once more on this Mac: it is set up at level ${level}, and this egon needs level ${need}. It keeps everything else. In your own terminal, in the project's checkout, run egon update first so that install also runs as this egon, then egon host install --yes`,
    updateByHand: 'egon host do update tries it manually; egon host do status shows the run',
    updateThenRun: 'egon update, then egon run',
    seeStatus: 'see egon status',
    nothingToTake: 'nothing to take',
    nothingToTakeWaiting: (w) => `nothing to take; waiting: ${w}`,
    notTaken: (r) => `not taken: ${r}`,
    leftToOthers: (others) => `left to whoever moved them to ready/: ${others.map((o) => `${o.id} is ${o.by}'s`).join(', ')}`,
    othersNext: 'their egon builds them, or one set to take: all',
    fixRefused: 'fix the FR and merge the fix; egon validate shows why',
    moveToReady: 'move an FR to ready/ and start egon run again',
    watchingNext: 'move an FR to ready/; egon is watching and takes it within a few minutes',
    baseRed: (ref, sha, ended, then, tries) =>
      then === 'again'
        ? `verify is red on ${ref} at ${sha}; no FR starts, and egon runs verify again by itself`
        : then === 'run'
          ? `verify is red on ${ref} at ${sha} (${ended}); no FR starts`
          : `verify stayed red on ${ref} at ${sha} in ${tries} tries (${ended}); no FR starts`,
    fixBase: (base, then, autonomous, due) =>
      then === 'again'
        ? `nothing to do yet: egon tries the same commit again; a new commit on ${base} is checked at once`
        : then === 'run'
          ? `egon run tries the same commit again from ${due}; a new commit on ${base} is checked at once`
          : `fix ${base}: a new commit there runs verify again; if the cause was on the machine, start over with ${autonomous ? 'egon host do resume --verify-base' : 'egon resume --verify-base'}`,
    seeStatusRunAgain: 'see egon status; start egon run again',
    hostStatus: 'egon host do status',
    seeHostStatus: 'see egon host do status',
    seeHostStatusDaemon: 'see egon host do status; the daemon starts egon run again',
    unexpected: (error) => `the run ended with an unexpected error: ${error}`,
    unexpectedFailed: (id, times, error) => `the run ended ${times} times in a row with the same unexpected error, so FR ${id} is Failed now: ${error}`,
    unexpectedStill: (since, error) => `the run has ended with the same unexpected error since ${since}: ${error}`,
    unchangedSince: (line, since) => `${line} (unchanged since ${since})`,
    conflictRoundLost: (reason, dropped) => `conflict round lost: ${reason}${dropped ? `; what the session tried: git show ${dropped}` : ''}`,
    downRed: (ended) => `down failed for the local instance (${ended}); the uat result stands`,
    downNext: 'the next down tries again; its log is in the run state',
    notReserved: (r) => `not reserved: ${r}`,
    reservedElsewhere: (frs) => frs.map((f) => `FR ${f.id} is built elsewhere: ${f.instance ?? 'by someone unknown'}${f.since ? `, since ${deadlineAt(f.since, PAGE_EN.locale)}` : ''}`).join('; '),
    waitsForElsewhere: (frs) => frs.map((f) => `FR ${f.id} waits for ${f.with.map((o) => `FR ${o.id}, built elsewhere: their touches overlap in ${o.entries.join(', ')}`).join('; and for ')}`).join('; '),
    waitingElsewhere: (o) => `${o.id} elsewhere (${o.entries.join(', ')})`,
    overlapNext: 'egon takes it once the FR elsewhere is merged or let go; a person who wants it built now names it: /egon:implement <id>',
    leftBehind: (frs) =>
      frs.map((f) => `FR ${f.id} was reserved by ${f.instance ?? 'someone unknown'} on ${f.since ? deadlineAt(f.since, PAGE_EN.locale) : 'an unknown day'}, more than 24 hours ago, and has no open pull request: nobody may be working on it`).join('; '),
    leftBehindNext: 'a person decides. On the machine that holds it: egon resume <id> --rebuild, or egon implement cancel <id>. If that machine is gone: delete fr/<id> on origin, and the FR is free',
    reservedHereWithoutState: (frs) =>
      `reserved on origin under this instance's name, but without run state here: ${frs.map((f) => `fr/${f.id}${f.since ? ` (since ${deadlineAt(f.since, PAGE_EN.locale)})` : ''}`).join(', ')}; the run state was lost, or another checkout has the same instance name. egon leaves ${frs.length === 1 ? 'it' : 'them'}`,
    conversationWaits: (id, round) => (round === 0 ? `FR ${id} is built in a conversation and waits for the person to hand it over` : `FR ${id} is built in a conversation and is back with the person (fix round ${round})`),
    conversationNext: (id) => `in the conversation: egon implement finish ${id}`,
    queueGoesOn: 'the run continues with the queue',
    fixThenResume: (id, autonomous) => `fix the cause, then egon ${autonomous ? 'host do ' : ''}resume ${id}`,
    letGoHere: (id, conversation) => `a person decides: ${letGoCommand(id, conversation)} lets the FR go here and keeps its commits on a branch`,
    stateMissing: (id) => `fr/${id} exists on origin, but the run state of FR ${id} is missing`,
    restoreOrDelete: 'a person decides: restore the run state, or delete the branch',
    prClosed: (n) => `PR #${n} was closed without a merge`,
    blockingPrClosed: (n) => `the blocking PR #${n} was closed without a merge`,
    decideClosed: (id, autonomous) => {
      const egon = autonomous ? 'egon host do resume' : 'egon resume';
      return `the queue is waiting for a person: ${egon} ${id} --rebuild rebuilds it from the base; ${egon} ${id} --block blocks it`;
    },
    releasedDone: (id, base, archive) => `FR ${id} is in done/ on ${base}: egon releases it (worktree and branches removed, run state kept as ${archive})`,
    afterApproval: (url, w, finish) => `${url}; ${goesOnEn('approval', w, finish)}`,
    afterMerge: (url, w, finish) => `${url}; a person merges it; ${goesOnEn('merge', w, finish)}`,
    afterApprovalAndMerge: (url, w, finish) => `${url}; approve it, then merge it; ${goesOnEn('merge', w, finish)}`,
    stopped: (c, pr) => `stop condition ${c}; the FR goes to blocked/ with PR #${pr}`,
    ci: {
      question: (why, checks, sha, round, stop) =>
        why === 'unread'
          ? `CI is red on ${sha} (${checks}), and egon could not read the log. How should egon continue?`
          : why === 'rounds'
            ? `CI is still red on ${sha} (${checks}) after ${round} fix round(s). How should egon continue?`
            : `CI is red on ${sha} (${checks}), and the build session of fix round ${round} changed nothing${stop ? ` and reported stop condition ${stop}` : ''}. How should egon continue?`,
      context: (runs, pr) => `Run: ${runs}. The log's lines and what egon tried: ${pr}. The PR stays open until you answer. If you reply instead of tapping a button, your reply is a hint for one more fix round.`,
      options: { rerun: 'Re-run: I start the job, egon waits', round: 'One more fix round', block: 'Block the FR' },
    },
    uat: {
      question: (url, sha, round) => `uat on the test system is still red against ${url} on ${sha} after ${round} fix round(s). How should egon continue?`,
      context: (pr) => `The lines of its output are in the comments of the PR: ${pr} (it stays open until you answer). If the cause is not in the code, put it right first, then let uat run again. If you reply instead of tapping a button, your reply is a hint for one more fix round.`,
      options: { again: 'Run uat again on the same commit', round: 'One more fix round', block: 'Block the FR' },
    },
    findings: {
      question: (count, sha, round) => `The review of ${sha} still has ${count} finding(s) that need a fix after ${round} fix round(s). How should egon continue?`,
      context: (pr) => `The findings are in the comments of the PR: ${pr} (it stays open until you answer, and egon does not merge it with open findings). If you accept the findings, merge the PR yourself. If you reply instead of tapping a button, your reply is a hint for one more fix round.`,
      options: { round: 'One more fix round', block: 'Block the FR' },
    },
    toGoOn: (url, needed) => `${url}; to continue: ${needed}`,
    blockingCi: (n, v) => `CI on the blocking PR #${n} is ${v}`,
    personLooks: (url) => `${url}; a person needs to look at it`,
    fixBaseThenResume: 'fix the base, then egon resume',
    rerunThenResume: (c) => `fix the cause, re-run the failed jobs (${c}), then egon resume`,
    merged: (id, sha) => `FR ${id} is merged (${sha})`,
    stayed: { worktree: 'the worktree', clone: "the agent's clone", changedBy: (command) => `the last command egon saw change it: ${command}` },
    commitsKept: (branch) => `commits someone made in its worktree, on no branch, are on the local branch ${branch} now`,
    leftWork: (id, folders) => `FR ${id} is finished; what has uncommitted changes stays: ${folders}`,
    leftWorkNext: (autonomous) => `${autonomous ? 'egon host do cleanup' : 'egon cleanup'} shows it, and removes it (--yes) once its changes are gone`,
    mergedUnprotected: (id, sha, base, rules) => `FR ${id} is merged (${sha}) by egon's own gate alone: ${base} has no protection${rules ? ' with a required check' : ''}`,
    localEnvNext: 'fix the file in your checkout, then start egon run again; egon doctor shows every problem',
    localEnvNextHost: 'fix the file in your checkout, then run sudo egon host env; egon checks again on its own',
    localEnvIgnoreNext: 'add the file to .gitignore through a pull request; once it is merged, egon takes FRs again',
    agentExecNext: "run egon host install --yes in your own terminal, in the project's checkout; egon checks again on its own",
    agentNameNext: "rename the name in the profile or leave it out, through a person's pull request; egon checks again on its own",
    afterMergeBelow: 'the steps below from the owner checklist are for a person, after the merge',
    checklistBeforeMerge: 'the owner checklist below is for a person; anything it lists for before the merge comes first',
    stillOpen: (t) => `still open: ${t}`,
    started: (title) => (title ? `work begins: ${title}` : 'work begins'),
    startedNext: (id) => `follow it with egon watch ${id}`,
    startedEvent: (id, title) => `FR ${id} started${title ? `: ${title}` : ''}`,
    tg: {
      sameSince: (since) => `Unchanged since ${since.slice(0, 16).replace('T', ' ')} UTC.`,
      stayed: (fr, { worktree, clone, command }, machine, autonomous) => {
        const what = worktree && clone ? "its worktree and the agent's clone have uncommitted changes and stay" : `${worktree ? 'its worktree' : "the agent's clone"} has uncommitted changes and stays`;
        return `FR ${fr} is finished, but ${what} on ${machine}.${clone && command ? ` The last command egon saw change the clone: ${command}.` : ''} To see what is left, and to remove it once its changes are gone: ${autonomous ? 'egon host do cleanup' : 'egon cleanup'}`;
      },
      closedPr: (fr, pr, machine, autonomous) => {
        const egon = autonomous ? 'egon host do resume' : 'egon resume';
        return `PR #${pr} of FR ${fr} was closed without a merge; the queue on ${machine} is waiting for you: ${egon} ${fr} --rebuild rebuilds it, ${egon} ${fr} --block blocks it.`;
      },
      leftBehind: (frs, status = 'egon status', machine = 'the machine') => {
        const one = frs.length === 1 ? frs[0]?.id : undefined;
        const id = one ?? '<id>';
        const { list, more } = tgLeft(frs, 'an instance whose name is not shown here', PAGE_EN.locale);
        return `Reserved more than 24 hours ago and without an open pull request: ${list}${more > 0 ? `, and ${more} more` : ''}. Nobody may be working on ${one ? 'it' : 'them'}. On the machine that holds ${one ? 'it' : 'one'}: egon resume ${id} --rebuild, or egon implement cancel ${id}. If that machine is gone: delete the branch fr/${id} on GitHub. Details on ${machine}: ${status}`;
      },
      waiting: (w, status = 'egon status', machine = 'the machine') => {
        const details = `Details on ${machine}: ${status}`;
        switch (w.for) {
          case 'base':
            return w.then === 'again'
              ? `verify is red on ${w.base}. egon runs verify again by itself, but starts no new FR until verify passes there. ${details}`
              : w.then === 'run'
                ? `verify is red on ${w.base}. egon starts no FR until verify passes there; the next egon run tries again. ${details}`
                : `verify is still red on ${w.base} after ${w.tries} tries. egon no longer runs it again by itself and starts no FR until a new commit on ${w.base} passes verify. ${details}`;
          case 'pin':
            return `${w.base} pins egon ${w.pinned}, and ${w.running} is running here. egon starts no FR until ${w.pinned} is installed. ${details}`;
          case 'install':
            return `egon could not install ${w.pinned} and keeps running ${w.running}. egon starts no FR until ${w.pinned} is installed. ${details}`;
          case 'local_env':
            return `A local env file is missing, cannot be read or has a name the profile does not allow. egon starts no FR until it is fixed. ${details}`;
          case 'ignore':
            return `A local env file is not in .gitignore. egon starts no FR until a pull request adds it there. ${details}`;
          case 'agent_exec':
            return `The agent's wrapper on this Mac cannot take every name egon passes. egon goes on with no FR until that is fixed. ${details}`;
          case 'failed_frs':
            return w.frs.length === 1
              ? `FR ${w.frs[0]} is Failed. egon starts no FR until it is resumed. ${details}`
              : `FR ${w.frs.join(', ')} are Failed. egon starts no FR until they are resumed. ${details}`;
        }
      },
      updated: (release) => `egon follows the pin and runs ${release} from now on.`,
      tools: (news, machine = 'the machine') => {
        const parts = [
          ...(news.updated.length > 0 ? [`egon's tools on this Mac were updated: ${updatedOf(news)}.`] : []),
          ...(news.failed.length > 0 ? [`The nightly update of egon's tools failed: ${failedOf(news)}.`] : []),
          ...(news.waited ? [`The nightly update of egon's tools upgraded nothing and left ${news.waited.tools.join(', ')} to the next night: it waited ${news.waited.minutes} minutes, and ${busyEn(news.waited)} still busy.`] : []),
          ...(news.majors ?? []).map((mj) => `${mj.tool} ${mj.version} is available; egon stays on ${mj.tool} ${mj.running} until a person upgrades it on this Mac.`),
          ...(news.check ? [news.check.tool === 'git' ? `git ${news.check.version} failed egon's check for a new git; no FR continues until it passes.` : `claude ${news.check.version} failed egon's check for new Claude Code versions; no FR continues until it passes.`] : []),
          ...(news.host ? [`egon host install --yes must run once more on this Mac, after egon update in the project's checkout (it is set up at level ${news.host.level}; this egon needs ${news.host.need}).`] : []),
          ...(news.vm && news.vm.failed.length > 0 ? [`The nightly prune of egon's Docker VM failed for this project: ${news.vm.failed.join(', ')}.`] : []),
          ...(news.vm?.freePercent !== undefined ? [`egon's Docker VM has ${news.vm.freePercent}% of its disk free after last night's prune.`] : []),
        ];
        if (parts.length === 0) return undefined;
        const look = news.failed.length > 0 || news.waited || (news.majors?.length ?? 0) > 0 || news.check || news.host || news.vm;
        return [...parts, ...(look ? [`Details on ${machine}: egon host list`] : [])].join(' ');
      },
      started: (fr, title, machine) => `egon is working on FR ${fr} on ${machine}${title ? `: ${title}` : '.'}`,
      notice: (event, fr, status = 'egon status', machine = 'the machine') => {
        const of = fr ? `FR ${fr}` : 'the run';
        switch (event) {
          case 'question':
            return `The question about ${of} is still open.`;
          case 'stopped':
            return `${of} stopped. Details on ${machine}: ${status}`;
          case 'waiting_approval':
            return `${of} is waiting for approval.`;
          case 'waiting_merge':
            return `${of} is waiting for a merge.`;
          case 'failed':
            return `${of} is Failed. Details on ${machine}: ${status}`;
          case 'merged':
            return `${of} is merged.`;
          case 'halted':
            return `The queue is halted. Details on ${machine}: ${status}`;
          case 'report':
            return `A report is ready on ${machine}.`;
          default:
            return undefined;
        }
      },
      question: (fr, stage) => `Question about FR ${fr} (${stage})`,
      howToAnswer: (d, withOptions) => `${withOptions ? 'Tap an option, or reply' : 'Reply'} to this message with your answer. Deadline: ${deadlineAt(d, PAGE_EN.locale)}`,
      loose: 'Not taken as an answer: reply to the question message, or tap one of its options.',
      alreadyAnswered: 'This question has already been answered or is no longer open.',
      taken: 'Answer received.',
      accepted: (a, fr) => `Answer accepted: ${a}. FR ${fr} continues.`,
      test: 'egon: test message. This channel works.',
      howToAnswerGroup: (d, withOptions) => `${withOptions ? 'Tap an option, or "Own answer…"' : 'Tap "Own answer…"'} to answer. Only one answer counts. Deadline: ${deadlineAt(d, PAGE_EN.locale)}`,
      ownAnswer: 'Own answer…',
      writeBelow: 'Reply to the next message.',
      prompt: (name, fr, id) => `${name}, your answer to the question about FR ${fr}: reply to this message. (${id})`,
      placeholder: 'Your answer',
      onlyRegistered: 'Only registered people can answer.',
      acceptedFrom: (name, a, fr) => `Answer from ${name} accepted: ${a}. FR ${fr} continues.`,
      alreadyAnsweredBy: (name) => `This question has already been answered by ${name}.`,
      openCommand: 'Show the open questions again',
    },
    answerInChannelBefore: (d) => `answer in a channel before ${deadlineAt(d, PAGE_EN.locale)}`,
    questionOpen: (id) => `a question about FR ${id} is open`,
    event: (e, id) => `${id ? `FR ${id}: ` : ''}${e === 'waiting_merge' ? 'waiting for merge' : e.replace('_', ' ')}`,
    testNotification: 'test notification from egon',
    notifyFailed: (reason) => `notifications are failing (${reason}); the page and this terminal still show everything; egon notify-test shows how to fix it`,
    localPage: 'local page',
    page: PAGE_EN,
  },
  de: {
    lang: 'de',
    next: 'weiter',
    see: 'siehe',
    context: 'Kontext',
    options: 'Optionen',
    answerBefore: (d) => `Antwort bis ${deadlineAt(d, PAGE_DE.locale)}`,
    lockTakenOver: (h) => `Lock eines beendeten Prozesses übernommen: ${h}`,
    nothingToDo: 'nichts zu tun',
    pinMismatch: (b, p, r) => `${b} pinnt egon ${p}; dieser Lauf ist egon ${r}`,
    selfUpdated: (to, from) => `egon folgt dem Pin: ${to} installiert (lief ${from})`,
    selfUpdateFailed: (to, error) => `der Pin verlangt egon ${to}, und die Installation schlug fehl: ${error}`,
    pinnedButOld: (running) => `sie ist schon installiert, aber dieser Lauf ist noch egon ${running}`,
    restartsWithIt: 'der Daemon startet in wenigen Minuten damit neu',
    toolsUpdated: (list) => `egons Werkzeuge auf diesem Mac sind aktualisiert: ${list}`,
    toolsFailed: (list, log) => `das nächtliche Update von egons Werkzeugen schlug fehl: ${list}; die Ausgabe von brew steht in ${log}`,
    toolsFailedAt: (at, list, log) => `das nächtliche Update von egons Werkzeugen schlug fehl (${at} UTC): ${list}; die Ausgabe von brew steht in ${log}, und die nächste Nacht versucht es wieder`,
    toolsWaited: (at, w) => `das nächtliche Update von egons Werkzeugen (${at} UTC) hat nichts aktualisiert und ${w.tools.join(', ')} für die nächste Nacht gelassen: es wartete ${w.minutes} Minuten, und ${busyDe(w)} noch beschäftigt`,
    toolsMajor: (tool, version, running, owner) =>
      `${tool} ${version} ist erschienen, und egons Werkzeuge bleiben bei ${tool} ${running}, bis eine Person es übernimmt: sobald jedes Projekt auf diesem Mac es annimmt (etwa engines in package.json), als ${owner}: brew upgrade ${tool}`,
    toolsNext: 'egon host list zeigt die Werkzeuge und ihre letzte Nacht',
    vmPruneFailed: (steps, log) => `das nächtliche Aufräumen von egons Docker-VM schlug für dieses Projekt fehl (${steps}); die Ausgabe steht in ${log}`,
    vmLow: (percent) => `egons Docker-VM hat nach dem Aufräumen der Nacht noch ${percent} % ihrer Platte frei, und es nahm auch ungenutzte Images und den Build-Cache; ein größeres instance.disk im Profil und egon host install --yes geben ihr mehr`,
    claudeChecked: (v) => `claude ${v} hat egons Prüfung eines neuen Claude Code bestanden`,
    claudeCheckFailed: (v, detail) => `claude ${v} hat egons Prüfung eines neuen Claude Code nicht bestanden, deshalb geht kein FR weiter: ${detail}`,
    claudeCheckNext: 'egon versucht es alle 30 Minuten wieder; bis dahin kann eine Person ein anderes claude nehmen, als Besitzer von Homebrew: brew upgrade --cask claude-code',
    gitChecked: (v) => `git ${v} hat egons Prüfung eines neuen git bestanden`,
    gitCheckFailed: (v, detail) => `git ${v} hat egons Prüfung eines neuen git nicht bestanden, deshalb geht kein FR weiter: ${detail}`,
    gitCheckNext: 'egon versucht es alle 30 Minuten wieder; egon host do doctor versucht denselben fetch als der Core-Benutzer des Projekts',
    nodeRestart: (to, from) => `Homebrews node ist ${to}, dieser Lauf ${from}: der Lauf endet, und launchd startet ihn auf dem neuen`,
    hostBehind: (level, need) =>
      `egon host install muss auf diesem Mac noch einmal laufen: er ist auf Stufe ${level} eingerichtet, und dieses egon braucht Stufe ${need}. In deinem eigenen Terminal, im Checkout des Projekts: zuerst egon update, damit install als dieses egon läuft, dann egon host install --yes; alles andere bleibt, wie es ist`,
    updateByHand: 'egon host do update versucht es von Hand; egon host do status zeigt den Lauf',
    updateThenRun: 'egon update, dann egon run',
    seeStatus: 'siehe egon status',
    nothingToTake: 'nichts zu nehmen',
    nothingToTakeWaiting: (w) => `nichts zu nehmen; wartet: ${w}`,
    notTaken: (r) => `nicht genommen: ${r}`,
    leftToOthers: (others) => `bleibt bei dem, der sie nach ready/ gebracht hat: ${others.map((o) => `${o.id} ist von ${o.by}`).join(', ')}`,
    othersNext: 'deren egon baut sie, oder eines mit take: all',
    fixRefused: 'den FR korrigieren und die Korrektur mergen; egon validate zeigt, warum',
    moveToReady: 'einen FR nach ready/ legen und egon run neu starten',
    watchingNext: 'einen FR nach ready/ legen; egon wartet und nimmt ihn in wenigen Minuten',
    baseRed: (ref, sha, ended, then, tries) =>
      then === 'again'
        ? `verify ist rot auf ${ref} bei ${sha}; kein FR startet, und egon prüft verify von selbst erneut`
        : then === 'run'
          ? `verify ist rot auf ${ref} bei ${sha} (${ended}); kein FR startet`
          : `verify blieb rot auf ${ref} bei ${sha} in ${tries} Versuchen (${ended}); kein FR startet`,
    fixBase: (base, then, autonomous, due) =>
      then === 'again'
        ? `noch nichts zu tun: egon prüft denselben Commit erneut; ein neuer Commit auf ${base} wird sofort geprüft`
        : then === 'run'
          ? `egon run prüft denselben Commit ab ${due} erneut; ein neuer Commit auf ${base} wird sofort geprüft`
          : `${base} reparieren: ein neuer Commit dort prüft verify neu; lag die Ursache an der Maschine, von vorn beginnen mit ${autonomous ? 'egon host do resume --verify-base' : 'egon resume --verify-base'}`,
    seeStatusRunAgain: 'siehe egon status; egon run neu starten',
    hostStatus: 'egon host do status',
    seeHostStatus: 'siehe egon host do status',
    seeHostStatusDaemon: 'siehe egon host do status; der Daemon startet egon run wieder',
    unexpected: (error) => `der Lauf endete mit einem unerwarteten Fehler: ${error}`,
    unexpectedFailed: (id, times, error) => `der Lauf endete ${times}-mal hintereinander mit demselben unerwarteten Fehler, deshalb ist FR ${id} jetzt Failed: ${error}`,
    unexpectedStill: (since, error) => `der Lauf endet seit ${since} mit demselben unerwarteten Fehler: ${error}`,
    unchangedSince: (line, since) => `${line} (unverändert seit ${since})`,
    conflictRoundLost: (reason, dropped) => `Konflikt-Runde verloren: ${reason}${dropped ? `; was die Session versucht hat: git show ${dropped}` : ''}`,
    downRed: (ended) => `down der lokalen Instanz ist fehlgeschlagen (${ended}); das Ergebnis von uat gilt`,
    downNext: 'das nächste down versucht es wieder; sein Log liegt im Laufzustand',
    notReserved: (r) => `nicht reserviert: ${r}`,
    reservedElsewhere: (frs) => frs.map((f) => `FR ${f.id} wird anderswo gebaut: ${f.instance ?? 'von jemand Unbekanntem'}${f.since ? `, seit ${deadlineAt(f.since, PAGE_DE.locale)}` : ''}`).join('; '),
    waitsForElsewhere: (frs) => frs.map((f) => `FR ${f.id} wartet auf ${f.with.map((o) => `FR ${o.id}, der anderswo gebaut wird: ihre touches überschneiden sich in ${o.entries.join(', ')}`).join('; und auf ')}`).join('; '),
    waitingElsewhere: (o) => `${o.id} anderswo (${o.entries.join(', ')})`,
    overlapNext: 'egon nimmt ihn, sobald der FR anderswo gemergt oder losgelassen ist; wer ihn jetzt gebaut haben will, nennt ihn: /egon:implement <id>',
    leftBehind: (frs) =>
      frs.map((f) => `FR ${f.id} wurde von ${f.instance ?? 'jemand Unbekanntem'} am ${f.since ? deadlineAt(f.since, PAGE_DE.locale) : 'unbekannten Tag'} reserviert, vor mehr als 24 Stunden, und hat keinen offenen Pull Request: vielleicht arbeitet niemand mehr daran`).join('; '),
    leftBehindNext: 'ein Mensch entscheidet. Auf dem Rechner, der ihn hält: egon resume <id> --rebuild oder egon implement cancel <id>. Gibt es den Rechner nicht mehr: fr/<id> auf origin löschen, dann ist der FR frei',
    reservedHereWithoutState: (frs) =>
      `auf origin unter dem Namen dieser Instanz reserviert, aber ohne Laufzustand hier: ${frs.map((f) => `fr/${f.id}${f.since ? ` (seit ${deadlineAt(f.since, PAGE_DE.locale)})` : ''}`).join(', ')}; der Laufzustand ging verloren, oder ein anderer Checkout trägt denselben Instanznamen. egon lässt ${frs.length === 1 ? 'ihn' : 'sie'}`,
    conversationWaits: (id, round) => (round === 0 ? `FR ${id} wird in einer Konversation gebaut und wartet auf die Übergabe durch die Person` : `FR ${id} wird in einer Konversation gebaut und ist zurück bei der Person (Fix-Runde ${round})`),
    conversationNext: (id) => `in der Konversation: egon implement finish ${id}`,
    queueGoesOn: 'der Lauf macht mit der Warteschlange weiter',
    fixThenResume: (id, autonomous) => `Ursache beheben, dann egon ${autonomous ? 'host do ' : ''}resume ${id}`,
    letGoHere: (id, conversation) => `ein Mensch entscheidet: ${letGoCommand(id, conversation)} lässt den FR hier los und behält seine Commits auf einem Branch`,
    stateMissing: (id) => `fr/${id} gibt es auf origin, aber der Laufzustand von FR ${id} fehlt`,
    restoreOrDelete: 'ein Mensch entscheidet: Laufzustand wiederherstellen oder den Branch löschen',
    prClosed: (n) => `PR #${n} wurde ohne Merge geschlossen`,
    blockingPrClosed: (n) => `der Blockier-PR #${n} wurde ohne Merge geschlossen`,
    decideClosed: (id, autonomous) => {
      const egon = autonomous ? 'egon host do resume' : 'egon resume';
      return `die Warteschlange wartet auf einen Menschen: ${egon} ${id} --rebuild baut ihn neu von der Basis, ${egon} ${id} --block blockiert ihn`;
    },
    releasedDone: (id, base, archive) => `FR ${id} liegt auf ${base} in done/: egon lässt ihn los (Worktree und Branches entfernt, Laufzustand aufbewahrt als ${archive})`,
    afterApproval: (url, w, finish) => `${url}; ${goesOnDe('der Freigabe', w, finish)}`,
    afterMerge: (url, w, finish) => `${url}; ein Mensch mergt ihn; ${goesOnDe('dem Merge', w, finish)}`,
    afterApprovalAndMerge: (url, w, finish) => `${url}; erst freigeben, dann mergen; ${goesOnDe('dem Merge', w, finish)}`,
    stopped: (c, pr) => `Stoppbedingung ${c}; der FR geht mit PR #${pr} nach blocked/`,
    ci: {
      question: (why, checks, sha, round, stop) =>
        why === 'unread'
          ? `CI ist rot auf ${sha} (${checks}), und egon konnte das Log nicht lesen. Wie soll egon weitermachen?`
          : why === 'rounds'
            ? `CI ist nach ${round} Fix-Runde(n) noch rot auf ${sha} (${checks}). Wie soll egon weitermachen?`
            : `CI ist rot auf ${sha} (${checks}), und die Build-Sitzung der Fix-Runde ${round} hat nichts geändert${stop ? ` und Stoppbedingung ${stop} gemeldet` : ''}. Wie soll egon weitermachen?`,
      context: (runs, pr) => `Lauf: ${runs}. Die Zeilen des Logs und was egon versucht hat: ${pr}. Der PR bleibt offen, bis du antwortest. Eine Antwort statt eines Buttons ist ein Hinweis für eine weitere Fix-Runde.`,
      options: { rerun: 'Neu starten: ich starte den Job, egon wartet', round: 'Noch eine Fix-Runde', block: 'FR blockieren' },
    },
    uat: {
      question: (url, sha, round) => `uat auf dem Testsystem ist nach ${round} Fix-Runde(n) noch rot gegen ${url} auf ${sha}. Wie soll egon weitermachen?`,
      context: (pr) => `Die Zeilen der Ausgabe stehen in den Kommentaren des PR: ${pr} (er bleibt offen, bis du antwortest). Liegt die Ursache nicht im Code, behebe sie zuerst und lass uat dann noch einmal laufen. Eine Antwort statt eines Buttons ist ein Hinweis für eine weitere Fix-Runde.`,
      options: { again: 'uat auf demselben Commit noch einmal laufen lassen', round: 'Noch eine Fix-Runde', block: 'FR blockieren' },
    },
    findings: {
      question: (count, sha, round) => `Das Review von ${sha} hat nach ${round} Fix-Runde(n) noch ${count} Befund(e), die einen Fix brauchen. Wie soll egon weitermachen?`,
      context: (pr) => `Die Befunde stehen in den Kommentaren des PR: ${pr} (er bleibt offen, bis du antwortest, und egon merged ihn mit offenen Befunden nicht). Akzeptierst du die Befunde, merge den PR selbst. Eine Antwort statt eines Buttons ist ein Hinweis für eine weitere Fix-Runde.`,
      options: { round: 'Noch eine Fix-Runde', block: 'FR blockieren' },
    },
    toGoOn: (url, needed) => `${url}; zum Weitermachen: ${needed}`,
    blockingCi: (n, v) => `CI auf dem Blockier-PR #${n} ist ${v}`,
    personLooks: (url) => `${url}; ein Mensch schaut nach`,
    fixBaseThenResume: 'Basis reparieren, dann egon resume',
    rerunThenResume: (c) => `Ursache beheben, die gescheiterten Jobs neu starten (${c}), dann egon resume`,
    merged: (id, sha) => `FR ${id} ist gemergt (${sha})`,
    stayed: { worktree: 'der Worktree', clone: 'der Klon des Agents', changedBy: (command) => `der letzte Befehl, bei dem egon eine Änderung daran sah: ${command}` },
    commitsKept: (branch) => `Commits, die jemand in seinem Worktree ohne Branch gemacht hat, liegen jetzt auf dem lokalen Branch ${branch}`,
    leftWork: (id, folders) => `FR ${id} ist abgeschlossen; was uncommittete Änderungen hat, bleibt: ${folders}`,
    leftWorkNext: (autonomous) => `${autonomous ? 'egon host do cleanup' : 'egon cleanup'} zeigt es und entfernt es (--yes), sobald die Änderungen weg sind`,
    mergedUnprotected: (id, sha, base, rules) => `FR ${id} ist gemergt (${sha}), allein durch egons eigenes Gate: ${base} hat keinen Schutz${rules ? ' mit einem Pflicht-Check' : ''}`,
    localEnvNext: 'die Datei in deinem Checkout korrigieren, dann wieder egon run; egon doctor zeigt jedes Problem',
    localEnvNextHost: 'die Datei in deinem Checkout korrigieren, dann sudo egon host env; egon schaut von selbst wieder nach',
    localEnvIgnoreNext: 'die Datei über einen Pull Request in .gitignore aufnehmen; sobald er gemergt ist, nimmt egon wieder FRs',
    agentExecNext: 'egon host install --yes in deinem eigenen Terminal ausführen, im Checkout des Projekts; egon schaut von selbst wieder nach',
    agentNameNext: 'den Namen im Profil umbenennen oder weglassen, über den Pull Request eines Menschen; egon schaut von selbst wieder nach',
    afterMergeBelow: 'die Schritte unten aus der Owner-Checkliste sind für nach dem Merge, für einen Menschen',
    checklistBeforeMerge: 'die Owner-Checkliste unten ist für einen Menschen: was sie vor dem Merge nennt, kommt zuerst',
    stillOpen: (t) => `noch offen: ${t}`,
    started: (title) => (title ? `Arbeit beginnt: ${title}` : 'Arbeit beginnt'),
    startedNext: (id) => `verfolgen mit egon watch ${id}`,
    startedEvent: (id, title) => `FR ${id} gestartet${title ? `: ${title}` : ''}`,
    tg: {
      sameSince: (since) => `Gleich seit ${since.slice(0, 16).replace('T', ' ')} UTC.`,
      stayed: (fr, { worktree, clone, command }, machine, autonomous) => {
        const what = worktree && clone ? 'sein Worktree und der Klon des Agents haben uncommittete Änderungen und bleiben' : `${worktree ? 'sein Worktree' : 'der Klon des Agents'} hat uncommittete Änderungen und bleibt`;
        return `FR ${fr} ist abgeschlossen, aber ${what} auf ${machine}.${clone && command ? ` Der letzte Befehl, bei dem egon eine Änderung am Klon sah: ${command}.` : ''} Ansehen, was übrig ist, und entfernen, sobald die Änderungen weg sind: ${autonomous ? 'egon host do cleanup' : 'egon cleanup'}`;
      },
      closedPr: (fr, pr, machine, autonomous) => {
        const egon = autonomous ? 'egon host do resume' : 'egon resume';
        return `PR #${pr} von FR ${fr} wurde ohne Merge geschlossen; die Warteschlange auf ${machine} wartet auf dich: ${egon} ${fr} --rebuild baut ihn neu, ${egon} ${fr} --block blockiert ihn.`;
      },
      leftBehind: (frs, status = 'egon status', machine = 'dem Rechner') => {
        const one = frs.length === 1 ? frs[0]?.id : undefined;
        const id = one ?? '<id>';
        const { list, more } = tgLeft(frs, 'eine Instanz, deren Name hier nicht steht', PAGE_DE.locale);
        return `Vor mehr als 24 Stunden reserviert und ohne offenen Pull Request: ${list}${more > 0 ? ` und ${more} weitere` : ''}. Vielleicht arbeitet niemand mehr daran. Auf dem Rechner, der ${one ? 'ihn' : 'einen'} hält: egon resume ${id} --rebuild oder egon implement cancel ${id}. Gibt es den Rechner nicht mehr: den Branch fr/${id} auf GitHub löschen. Details auf ${machine}: ${status}`;
      },
      waiting: (w, status = 'egon status', machine = 'dem Rechner') => {
        const details = `Details auf ${machine}: ${status}`;
        switch (w.for) {
          case 'base':
            return w.then === 'again'
              ? `verify ist auf ${w.base} rot. egon prüft verify von selbst erneut, startet aber so lange keinen neuen FR, bis verify dort besteht. ${details}`
              : w.then === 'run'
                ? `verify ist auf ${w.base} rot. egon startet keinen FR, bis verify dort besteht; der nächste egon run prüft erneut. ${details}`
                : `verify ist auf ${w.base} nach ${w.tries} Versuchen rot. egon prüft nicht mehr von selbst und startet keinen FR, bis ein neuer Commit auf ${w.base} verify besteht. ${details}`;
          case 'pin':
            return `${w.base} pinnt egon ${w.pinned}, hier läuft ${w.running}. egon startet keinen FR, bis ${w.pinned} installiert ist. ${details}`;
          case 'install':
            return `egon konnte ${w.pinned} nicht installieren und läuft weiter mit ${w.running}. egon startet keinen FR, bis ${w.pinned} installiert ist. ${details}`;
          case 'local_env':
            return `Eine lokale Env-Datei fehlt, ist nicht lesbar oder enthält einen Namen, den das Profil nicht zulässt. egon startet keinen FR, bis sie korrigiert ist. ${details}`;
          case 'ignore':
            return `Eine lokale Env-Datei steht nicht in .gitignore. egon startet keinen FR, bis ein Pull Request sie dort aufnimmt. ${details}`;
          case 'agent_exec':
            return `Der Wrapper des Agents auf diesem Mac kann nicht jeden Namen übernehmen, den egon weitergibt. egon macht mit keinem FR weiter, bis das behoben ist. ${details}`;
          case 'failed_frs':
            return w.frs.length === 1
              ? `FR ${w.frs[0]} ist Failed. egon startet keinen FR, bis er mit resume wieder freigegeben ist. ${details}`
              : `FR ${w.frs.join(', ')} sind Failed. egon startet keinen FR, bis sie mit resume wieder freigegeben sind. ${details}`;
        }
      },
      updated: (release) => `egon folgt dem Pin und läuft ab jetzt mit ${release}.`,
      tools: (news, machine = 'dem Rechner') => {
        const parts = [
          ...(news.updated.length > 0 ? [`egons Werkzeuge auf diesem Mac sind aktualisiert: ${updatedOf(news)}.`] : []),
          ...(news.failed.length > 0 ? [`Das nächtliche Update von egons Werkzeugen schlug fehl: ${failedOf(news)}.`] : []),
          ...(news.waited ? [`Das nächtliche Update von egons Werkzeugen hat nichts aktualisiert und ${news.waited.tools.join(', ')} für die nächste Nacht gelassen: Es wartete ${news.waited.minutes} Minuten, und ${busyDe(news.waited)} noch beschäftigt.`] : []),
          ...(news.majors ?? []).map((mj) => `${mj.tool} ${mj.version} ist erschienen; egon bleibt bei ${mj.tool} ${mj.running}, bis eine Person es auf diesem Mac übernimmt.`),
          ...(news.check ? [news.check.tool === 'git' ? `git ${news.check.version} hat egons Prüfung eines neuen git nicht bestanden; kein FR geht weiter, bis sie besteht.` : `claude ${news.check.version} hat egons Prüfung eines neuen Claude Code nicht bestanden; kein FR geht weiter, bis sie besteht.`] : []),
          ...(news.host ? [`egon host install --yes muss auf diesem Mac noch einmal laufen, nach egon update im Checkout des Projekts (eingerichtet auf Stufe ${news.host.level}, dieses egon braucht ${news.host.need}).`] : []),
          ...(news.vm && news.vm.failed.length > 0 ? [`Das nächtliche Aufräumen von egons Docker-VM schlug für dieses Projekt fehl: ${news.vm.failed.join(', ')}.`] : []),
          ...(news.vm?.freePercent !== undefined ? [`egons Docker-VM hat nach dem Aufräumen der Nacht noch ${news.vm.freePercent} % ihrer Platte frei.`] : []),
        ];
        if (parts.length === 0) return undefined;
        const look = news.failed.length > 0 || news.waited || (news.majors?.length ?? 0) > 0 || news.check || news.host || news.vm;
        return [...parts, ...(look ? [`Details auf ${machine}: egon host list`] : [])].join(' ');
      },
      started: (fr, title, machine) => `egon arbeitet auf ${machine} an FR ${fr}${title ? `: ${title}` : '.'}`,
      notice: (event, fr, status = 'egon status', machine = 'dem Rechner') => {
        const of = fr ? `FR ${fr}` : 'Der Lauf';
        switch (event) {
          case 'question':
            return `Die Frage zu ${fr ? `FR ${fr}` : 'einem FR'} ist noch offen.`;
          case 'stopped':
            return `${of} ist gestoppt. Details auf ${machine}: ${status}`;
          case 'waiting_approval':
            return `${of} wartet auf eine Freigabe.`;
          case 'waiting_merge':
            return `${of} wartet auf einen Merge.`;
          case 'failed':
            return `${of} ist Failed. Details auf ${machine}: ${status}`;
          case 'merged':
            return `${of} ist gemergt.`;
          case 'halted':
            return `Die Warteschlange ist angehalten. Details auf ${machine}: ${status}`;
          case 'report':
            return `Ein Bericht liegt auf ${machine} bereit.`;
          default:
            return undefined;
        }
      },
      question: (fr, stage) => `Frage zu FR ${fr} (${stage})`,
      howToAnswer: (d, withOptions) => `${withOptions ? 'Tippe eine Option an oder antworte' : 'Antworte'} auf diese Nachricht. Frist: ${deadlineAt(d, PAGE_DE.locale)}`,
      loose: 'Nicht als Antwort übernommen: Antworte auf die Nachricht mit der Frage oder tippe eine ihrer Optionen an.',
      alreadyAnswered: 'Diese Frage ist schon beantwortet oder nicht mehr offen.',
      taken: 'Antwort erhalten.',
      accepted: (a, fr) => `Antwort übernommen: ${a}. FR ${fr} geht weiter.`,
      test: 'egon: Testnachricht. Dieser Kanal funktioniert.',
      howToAnswerGroup: (d, withOptions) => `Zum Antworten ${withOptions ? 'eine Option oder „Eigene Antwort…“' : '„Eigene Antwort…“'} antippen. Nur eine Antwort zählt. Frist: ${deadlineAt(d, PAGE_DE.locale)}`,
      ownAnswer: 'Eigene Antwort…',
      writeBelow: 'Antworte auf die Nachricht, die jetzt kommt.',
      prompt: (name, fr, id) => `${name}, deine Antwort auf die Frage zu FR ${fr}: antworte auf diese Nachricht. (${id})`,
      placeholder: 'Deine Antwort',
      onlyRegistered: 'Nur registrierte Personen können antworten.',
      acceptedFrom: (name, a, fr) => `Antwort von ${name} übernommen: ${a}. FR ${fr} geht weiter.`,
      alreadyAnsweredBy: (name) => `Diese Frage ist schon beantwortet, von ${name}.`,
      openCommand: 'Zeigt die offenen Fragen nochmals',
    },
    answerInChannelBefore: (d) => `in einem Kanal antworten bis ${deadlineAt(d, PAGE_DE.locale)}`,
    questionOpen: (id) => `Frage zu FR ${id} offen`,
    event: (e, id) => `${id ? `FR ${id}: ` : ''}${EVENTS_DE[e] ?? e}`,
    testNotification: 'Testmeldung von egon',
    notifyFailed: (reason) => `Benachrichtigungen scheitern (${reason}); Seite und Terminal zeigen trotzdem alles; egon notify-test zeigt, wie man es behebt`,
    localPage: 'lokale Seite',
    page: PAGE_DE,
  },
};

export function messages(language: string): Messages {
  return MESSAGES[langOf(language)];
}

// Channels (ADR-008): the core is the postman. Sessions never talk to a messenger; the core
// sends notices and questions to every channel and takes the first valid answer. This is the
// interface and the waiting; the adapters are console, local and telegram.
import { createHash } from 'node:crypto';
import type { Ctx } from './context.ts';
import { MESSAGES, type Messages } from './i18n.ts';
import type { Repo } from './repo.ts';
import { appendEvent, type ElsewhereFr } from './runstate.ts';
import { readFrState, updateFrState, type Need, type QuestionEnd, type QuestionRecord, type Stage } from './state.ts';
import type { ToolsNews } from './tools.ts';

/** ADR-008 §2.3. */
/**
 * `waiting`: the run takes no FR and waits for something a notice names (`Notice.waiting`); it
 * has not failed (Boris, 2026-12-16: the local page titled these "Failed").
 */
export type NoticeEvent = 'question' | 'started' | 'stopped' | 'waiting_approval' | 'waiting' | 'failed' | 'merged' | 'halted' | 'report' | 'info' | 'updated' | 'tools';

/** The word a kind is shown by: a wait for a merge has its own, though its kind is `waiting_approval` (FR 0053). */
export type NoticeLabel = NoticeEvent | 'waiting_merge';

export function labelOf<K extends string>(kind: K, needs: Need | undefined): K | 'waiting_merge' {
  return kind === 'waiting_approval' && needs === 'merge' ? 'waiting_merge' : kind;
}

/**
 * How a red base goes on: `again`, the run watches and tries the same commit again by itself;
 * `run`, the run ends, and the next one tries again; `commit`, every try is used and only a new
 * commit on the base runs `verify` again.
 */
export type BaseThen = 'again' | 'run' | 'commit';

/**
 * Why a run takes no FR and waits, for a channel that leaves the machine (ADR-008 §2.2). It holds
 * only what may leave the machine: the base branch's name, release tags and FR IDs.
 */
export type Waiting =
  /** `verify` is red on the base (ADR-004 §2.4), after `tries` tries on this commit. */
  | { readonly for: 'base'; readonly base: string; readonly tries: number; readonly then: BaseThen }
  /** The base pins another release than the one that runs. */
  | { readonly for: 'pin'; readonly base: string; readonly pinned: string; readonly running: string }
  /** The daemon could not install the pinned release itself. */
  | { readonly for: 'install'; readonly pinned: string; readonly running: string }
  /** A local env file is missing, cannot be read or has a name the profile does not allow. */
  | { readonly for: 'local_env' }
  /** A local env file git does not ignore in a clone of the base. */
  | { readonly for: 'ignore' }
  /** The agent's wrapper keeps fewer names than this release and the profile need (ADR-010 §2.13). */
  | { readonly for: 'agent_exec' }
  /** FRs that are Failed and wait for `egon resume`. */
  | { readonly for: 'failed_frs'; readonly frs: readonly string[] };

/**
 * The kinds of a state that waits for a person: a run that lives on says them again every
 * notify_repeat minutes while the state lasts (ADR-008 §2.3), and the page shows them once.
 */
export const SAID_AGAIN: ReadonlySet<NoticeEvent> = new Set(['waiting_approval', 'halted']);

export interface Notice {
  readonly event: NoticeEvent;
  readonly fr?: string;
  /** With the event `waiting_approval`: what the pull request needs; absent, an approval (FR 0053). */
  readonly needs?: Need;
  /** One line: what happened. */
  readonly line: string;
  /** One line: how to continue (answer in the channel, a link, `egon resume`). */
  readonly next: string;
  /** Path of a report or block reason, when there is one. */
  readonly path?: string;
  /** More text, e.g. the owner checklist or the output of `report`. */
  readonly detail?: string;
  /**
   * The PR, when there is one; a channel that leaves the machine sends only this and the FR. For
   * `started`, the FR's file on GitHub.
   */
  readonly link?: string;
  /** The FR's title (started): one line from its front matter, may leave the machine (Boris, 2026-12-10). */
  readonly title?: string;
  /**
   * A repeat of a state that waits for a person, or a reminder of the same failure: since when
   * it lasts (a time, nothing more, may leave the machine).
   */
  readonly since?: string;
  /** The release egon installed itself (updated): a tag, may leave the machine. */
  readonly release?: string;
  /** The tools of an autonomous Mac (tools): names and versions, may leave the machine. */
  readonly tools?: ToolsNews;
  /**
   * An info about a PR closed without a merge, the FR in ready/ (Boris, 2026-12-14): the PR's
   * number, so that a channel that leaves the machine says it with the person's two ways.
   */
  readonly closedPr?: number;
  /**
   * With the event `waiting` (Boris, 2026-12-15): what the run waits for, so that a channel that
   * leaves the machine says that, not that the run failed.
   */
  readonly waiting?: Waiting;
  /**
   * An info about reservations of other instances that look left behind (ADR-013 §2.7, FR 0029):
   * each with its FR, its instance's name and its date, which may leave the machine, so that a
   * channel that does says it with the ways on.
   */
  readonly left?: readonly ElsewhereFr[];
  /**
   * An info about a finished FR's working copies that stayed because they have uncommitted changes
   * (ADR-005 §2.4, FR 0058): which, and the name of the profile's command that changed the clone
   * last, so that a channel that leaves the machine says it without a path or a file's name.
   */
  readonly stayed?: Stayed;
}

export interface Stayed {
  readonly worktree: boolean;
  readonly clone: boolean;
  readonly command?: string;
}

export interface AskedQuestion {
  /** Short and stable across runs: from FR, session and the time it was asked. */
  readonly id: string;
  /** Per channel, the message the question went out as. */
  readonly refs: Readonly<Record<string, string>>;
  readonly fr: string;
  readonly stage: Stage;
  readonly text: string;
  readonly context: string;
  readonly options: readonly string[];
  readonly askedAt: string;
  readonly deadline: string;
}

export interface ChannelAnswer {
  readonly text: string;
  /** The registered sender ID the answer came from; others never count. */
  readonly sender: string;
  /** Who answered, by the name the settings give them (a Telegram group's people). */
  readonly by?: string;
  readonly at: string;
}

export interface Channel {
  readonly name: string;
  /**
   * Whether an answer needs the message the question went out as (a reply to it): the core
   * keeps the reference in the run state and asks again while there is none.
   */
  readonly tracksMessages?: boolean;
  /**
   * `poll` waits for news itself (Long Polling); then the core adds no pause of its own, or an
   * answer would reach it late (a Telegram button press can only be confirmed for a short while).
   */
  readonly longPolls?: boolean;
  notify(notice: Notice): Promise<void>;
  /** Sends the question; returns a reference to the message when the channel has one. */
  ask(question: AskedQuestion): Promise<string | void>;
  /** The first valid answer from a registered sender, or undefined. */
  poll(question: AskedQuestion): Promise<ChannelAnswer | undefined>;
  /**
   * The answer this channel gave is in the run state now; the channel may let it go. `taken`:
   * it is the answer the core took, not a second one of the same round.
   */
  accepted?(question: AskedQuestion, taken: boolean): Promise<void>;
  /**
   * Tells the other channels that the question is closed: by which channel and with what answer,
   * or by GitHub, with what a person did there (endQuestion).
   */
  answered(question: AskedQuestion, by: string, answer: string): Promise<void>;
}

/** The ID of a question in a channel: eight hex characters, the same in every run. */
export function questionId(fr: string, session: string, askedAt: string): string {
  return createHash('sha256').update(`${fr}\n${session}\n${askedAt}`).digest('hex').slice(0, 8);
}

/** Notices on the terminal of the person who started `run`; it cannot answer. */
export class ConsoleChannel implements Channel {
  readonly name = 'console';
  readonly #ctx: Ctx;
  readonly #m: Messages;

  constructor(ctx: Ctx, m: Messages = MESSAGES.en) {
    this.#ctx = ctx;
    this.#m = m;
  }

  async notify(n: Notice): Promise<void> {
    const m = this.#m;
    this.#ctx.out.print(
      [`[${labelOf(n.event, n.needs)}]${n.fr ? ` FR ${n.fr}:` : ''} ${n.line}`, `  ${m.next}: ${n.next}`, ...(n.path ? [`  ${m.see}: ${n.path}`] : []), ...(n.detail ? [n.detail] : [])].join('\n'),
    );
  }

  async ask(q: AskedQuestion): Promise<void> {
    const m = this.#m;
    this.#ctx.out.print(
      [`[question] FR ${q.fr} (${q.stage}): ${q.text}`, ...(q.context ? [`  ${m.context}: ${q.context}`] : []), ...(q.options.length > 0 ? [`  ${m.options}: ${q.options.join(' | ')}`] : []), `  ${m.answerBefore(q.deadline)}`].join('\n'),
    );
  }

  async poll(): Promise<ChannelAnswer | undefined> {
    return undefined;
  }

  /** The answer that came over another channel: in the daemon's run.log too (live, 2026-12-04). */
  async answered(q: AskedQuestion, by: string, answer: string): Promise<void> {
    const text = answer.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
    this.#ctx.out.print(`[answered] FR ${q.fr}: ${text.length > 200 ? `${text.slice(0, 199)}…` : text} (${by})`);
  }
}

/** Sends a notice to every channel; a channel that fails is logged, the others still get it. */
export async function notifyAll(ctx: Ctx, repo: Repo, channels: readonly Channel[], given: Notice): Promise<void> {
  // The PR of the FR goes with every notice about it; channels that leave the machine send it.
  const pr = given.fr && !given.link ? readFrState(repo, given.fr)?.pr?.url : undefined;
  const notice: Notice = pr ? { ...given, link: pr } : given;
  appendEvent(repo, ctx.now(), {
    event: `notice:${notice.event}`,
    ...(notice.fr ? { fr: notice.fr } : {}),
    detail: notice.line,
    // The page of a later run shows it with its next step and link (FR 0003).
    ...(notice.next ? { next: notice.next } : {}),
    ...(notice.link ? { link: notice.link } : {}),
    // And shows a state said again once (ADR-008 §2.3).
    ...(notice.since ? { since: notice.since } : {}),
    ...(notice.needs ? { needs: notice.needs } : {}),
  });
  for (const channel of channels) {
    try {
      await channel.notify(notice);
    } catch (error) {
      appendEvent(repo, ctx.now(), { event: 'channel-failed', detail: `${channel.name}: ${(error as Error).message}` });
    }
  }
}

export interface WaitForAnswer {
  readonly sleep: (ms: number) => Promise<void>;
  readonly pollSeconds: number;
  /** Minutes between reminders while the question is open (notify_repeat). */
  readonly repeatMinutes: number;
  readonly m?: Messages;
  /** Asked each time the channels gave no answer; without it, only an answer or the deadline ends the wait. */
  readonly look?: () => Promise<Look>;
}

/**
 * Whether a question still stands, by a look elsewhere: `over` ends the wait, whatever the
 * deadline; `unknown` (the look failed) lets it go on, past the deadline too, until a look says.
 */
export type Look = 'open' | 'over' | 'unknown';

/** An answer; or none, at the deadline or because the question is `over` (Look). */
export type AnswerOutcome =
  | { readonly answered: true; readonly answer: ChannelAnswer; readonly channel: string }
  | { readonly answered: false; readonly over: boolean };

/**
 * Asks the open question of an FR (once: a new run waits on, it does not ask again) and waits
 * until an answer comes, the question is over (`wait.look`) or the deadline passes, which counts
 * from the first asking (ADR-008 §2.1). Only the core waits; no session runs meanwhile.
 */
export async function awaitAnswer(
  ctx: Ctx,
  repo: Repo,
  channels: readonly Channel[],
  question: QuestionRecord & { readonly fr: string },
  answerHours: number,
  wait: WaitForAnswer,
): Promise<AnswerOutcome> {
  let refs: Record<string, string> = { ...(question.refs ?? {}) };
  const asked = (): AskedQuestion => askedQuestion(question, refs, answerHours);
  const deadline = Date.parse(asked().deadline);
  const send = async (channel: Channel) => {
    try {
      const ref = await channel.ask(asked());
      if (typeof ref === 'string') {
        refs = { ...refs, [channel.name]: ref };
        setQuestion(repo, question, (q) => ({ ...q, refs }));
      }
    } catch (error) {
      appendEvent(repo, ctx.now(), { event: 'channel-failed', detail: `${channel.name}: ${(error as Error).message}` });
    }
  };
  if (!question.sentAt) {
    for (const channel of channels) await send(channel);
    setQuestion(repo, question, (q) => ({ ...q, sentAt: ctx.now().toISOString() }));
  }
  let reminded = ctx.now().getTime();
  const longPolling = channels.some((c) => c.longPolls);
  for (;;) {
    // A channel that answers by reply needs its message; a failed send is tried again.
    for (const channel of channels) if (channel.tracksMessages && refs[channel.name] === undefined) await send(channel);
    const q = asked();
    // Every channel at once: a quick one does not wait behind a long poll, nor the other way.
    const polled = await Promise.all(channels.map(async (channel) => ({ channel, answer: await channel.poll(q) })));
    const first = polled.find((p) => p.answer !== undefined);
    if (first?.answer) {
      const { channel, answer } = first;
      setQuestion(repo, question, (r) => ({ ...r, answer: { text: answer.text, sender: answer.sender, ...(answer.by ? { by: answer.by } : {}), channel: channel.name, at: answer.at } }));
      appendEvent(repo, ctx.now(), { event: 'answered', fr: question.fr, detail: `${channel.name}, ${answer.by ? `${answer.by} ` : ''}${answer.sender}` });
      // Only now, with the answer in the run state, may a channel let it go (telegram: offset);
      // a second answer in the same round is let go too, the question is closed.
      for (const p of polled) if (p.answer) await p.channel.accepted?.(q, p.channel === channel);
      const by = answer.by ? `${channel.name}, ${answer.by}` : channel.name;
      for (const other of channels) if (other !== channel) await other.answered(q, by, answer.text).catch(() => undefined);
      return { answered: true, answer, channel: channel.name };
    }
    const look = (await wait.look?.()) ?? 'open';
    if (look === 'over') return { answered: false, over: true };
    const now = ctx.now().getTime();
    if (now >= deadline && look === 'open') return { answered: false, over: false };
    if (now < deadline && now - reminded >= wait.repeatMinutes * 60_000) {
      reminded = now;
      const m = wait.m ?? MESSAGES.en;
      await notifyAll(ctx, repo, channels, { event: 'question', fr: question.fr, line: m.stillOpen(question.text), next: m.answerInChannelBefore(asked().deadline) });
    }
    if (!longPolling) await wait.sleep(wait.pollSeconds * 1000);
  }
}

/** What the channels are told of a question a person settled on GitHub, in egon's own words. */
const ENDED: Readonly<Record<QuestionEnd, string>> = {
  merged: 'The pull request was merged.',
  closed: 'The pull request was closed without a merge.',
};

/**
 * Ends the open question of an FR whose pull request a person merged or closed (ADR-008 §2.1):
 * first in the run state, then in every channel, as for an answer another channel took.
 */
export async function endQuestion(ctx: Ctx, repo: Repo, channels: readonly Channel[], question: QuestionRecord & { readonly fr: string }, why: QuestionEnd, answerHours: number): Promise<void> {
  setQuestion(repo, question, (q) => ({ ...q, ended: { at: ctx.now().toISOString(), why } }));
  appendEvent(repo, ctx.now(), { event: 'question-ended', fr: question.fr, detail: `GitHub: ${ENDED[why]}` });
  const asked = askedQuestion(question, question.refs ?? {}, answerHours);
  for (const channel of channels) await channel.answered(asked, 'GitHub', ENDED[why]).catch(() => undefined);
}

/** A question of the run state as the channels see it; the deadline counts from the asking. */
function askedQuestion(question: QuestionRecord & { readonly fr: string }, refs: Readonly<Record<string, string>>, answerHours: number): AskedQuestion {
  return {
    id: questionId(question.fr, question.session, question.askedAt),
    refs,
    fr: question.fr,
    stage: question.stage,
    text: question.text,
    context: question.context,
    options: question.options,
    askedAt: question.askedAt,
    deadline: new Date(Date.parse(question.askedAt) + answerHours * 3_600_000).toISOString(),
  };
}

function setQuestion(repo: Repo, question: QuestionRecord & { readonly fr: string }, change: (q: QuestionRecord) => QuestionRecord): void {
  if (!readFrState(repo, question.fr)) return;
  updateFrState(repo, question.fr, (s) => ({
    ...s,
    questions: s.questions.map((q) => (q.session === question.session && q.askedAt === question.askedAt ? change(q) : q)),
  }));
}

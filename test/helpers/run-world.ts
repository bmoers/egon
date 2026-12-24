// A repository, a simulated GitHub, a stub for claude and a channel, for tests of `run`.
import type { TestContext } from 'node:test';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AskedQuestion, Channel, ChannelAnswer, Notice } from '../../core/channels.ts';
import { GitHub } from '../../core/github/client.ts';
import { MESSAGES } from '../../core/i18n.ts';
import { locateRepo, type Repo } from '../../core/repo.ts';
import { runQueue, type RunDeps, type RunResult } from '../../core/run.ts';
import { withLock } from '../../core/runstate.ts';
import { readFrState } from '../../core/state.ts';
import type { Call } from './ctx.ts';
import { fakeRunner, result, testCtx } from './ctx.ts';
import { FakeGitHub } from './fake-github.ts';
import { frText, profileText } from './fr.ts';
import { makeRepo, type TestRepo } from './repo.ts';

export class FakeChannel implements Channel {
  readonly name = 'fake';
  readonly notices: Notice[] = [];
  readonly asked: AskedQuestion[] = [];
  /** What it was told of a question closed without an answer of its own. */
  readonly closed: { readonly fr: string; readonly by: string; readonly text: string }[] = [];
  /** The answer poll gives, or undefined; a function may throw to break the run. */
  answer: ((q: AskedQuestion) => ChannelAnswer | undefined) | undefined;

  async notify(n: Notice): Promise<void> {
    this.notices.push(n);
  }
  async ask(q: AskedQuestion): Promise<void> {
    this.asked.push(q);
  }
  async poll(q: AskedQuestion): Promise<ChannelAnswer | undefined> {
    return this.answer?.(q);
  }
  async answered(q: AskedQuestion, by: string, text: string): Promise<void> {
    this.closed.push({ fr: q.fr, by, text });
  }
  events(): string[] {
    return this.notices.map((n) => n.event);
  }
}

export interface SessionCall {
  readonly kind: 'build' | 'review' | 'pick' | 'resume';
  readonly prompt: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly n: number;
}

export type Script = (s: SessionCall) => Promise<unknown> | unknown;

export const REVIEW_CLEAN = {
  status: 'done',
  clean: true,
  title: 'feat: a small feature',
  evidence: [
    { requirement: '1', evidence: 'src/a.test.ts' },
    { requirement: '2', evidence: 'this result' },
  ],
  tests: [
    { id: 'T1', where: 'src/a.test.ts' },
    { id: 'T2', where: 'src/a.test.ts' },
  ],
  findings: [],
  triaged: [],
  weakening: [],
};

export function stream(sessionId: string, structured: unknown, over: Record<string, unknown> = {}): string {
  const init = { type: 'system', subtype: 'init', claude_code_version: '2.1.333', model: 'm', permissionMode: 'auto', apiKeySource: 'none', plugins: [{ name: 'egon', source: 'egon@inline' }], mcp_servers: [], skills: [], agents: [], slash_commands: [] };
  const res = { type: 'result', subtype: 'success', is_error: false, session_id: sessionId, result: 'ok', structured_output: structured, usage: { input_tokens: 1, output_tokens: 1 }, ...over };
  return `${JSON.stringify(init)}\n${JSON.stringify(res)}\n`;
}

/**
 * The Skill calls a full review's brief asks for, as a review session makes them: /code-review
 * with the level and the range, /security-review when it runs. The core checks them.
 */
export function briefSkills(brief: string): string {
  const target = /^- Target of \/code-review: (\S+)$/m.exec(brief)?.[1];
  const level = /^- Level of \/code-review: (\S+)/m.exec(brief)?.[1];
  if (!target || !level) return '';
  const call = (n: number, skill: string, args: string) => [
    JSON.stringify({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: `skill-${n}`, name: 'Skill', input: { skill, args } }] } }),
    JSON.stringify({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: `skill-${n}`, content: `report of /${skill}` }] } }),
  ];
  return [...call(1, 'code-review', `${level} ${target}`), ...(/^- \/security-review: runs$/m.test(brief) ? call(2, 'security-review', target) : []), ''].join('\n');
}

export interface World {
  readonly repo: TestRepo;
  readonly r: Repo;
  readonly fake: FakeGitHub;
  readonly channel: FakeChannel;
  /** The channels of a run; the fake one by default. */
  channels: Channel[];
  readonly ctx: ReturnType<typeof testCtx>;
  readonly calls: Call[];
  readonly sessions: SessionCall[];
  readonly clock: { t: number };
  script: Script;
  run(lockTakenOver?: string, extra?: Partial<RunDeps>): Promise<RunResult>;
  /** Commits in a worktree as a build session would. */
  build(cwd: string, files?: Record<string, string>, tests?: Record<string, string>): Promise<void>;
  /** Merges PR n the way a person would on GitHub. */
  mergeByHand(n: number): Promise<void>;
  /** A commit on origin's main from someone else. */
  pushToBase(files: Record<string, string>, message?: string): Promise<void>;
}

/** Green on the base, green with tests and code, red with tests but no code. */
export const VERIFY = 'commands:\n  verify: "test ! -e src/a.test.ts || test -f src/a.ts"';

export interface WorldOptions {
  readonly profile?: string;
  readonly frs?: Record<string, string>;
  /** Where the main checkout lies below the test's root (makeRepo); `host/o-r/repo` for autonomous. */
  readonly at?: string;
}

export async function makeWorld(t: TestContext, options: WorldOptions = {}): Promise<World> {
  const repo = await makeRepo(t, options.at ? { at: options.at } : {});
  repo.write({
    '.claude/egon.md': options.profile ?? profileText(VERIFY),
    ...(options.frs ?? { 'docs/features/ready/0001-a-small-feature.md': frText() }),
  });
  await repo.commit('docs: profile and FR');
  await repo.push();
  appendFileSync(join(repo.work, '.git', 'info', 'exclude'), '.egon/\n');

  const fake = new FakeGitHub(repo.origin, repo.env);
  fake.protection = { protected: true, requiredChecks: ['quality'] };
  fake.defaultChecks = [{ name: 'quality' }];
  const clock = { t: Date.parse('2026-12-01T09:00:00Z') };
  const sessions: SessionCall[] = [];

  const world: World = {
    repo,
    r: undefined as unknown as Repo,
    fake,
    channel: new FakeChannel(),
    channels: [],
    ctx: undefined as unknown as ReturnType<typeof testCtx>,
    calls: [],
    sessions,
    clock,
    script: (s) => defaultScript(world, s),
    async run(lockTakenOver, extra = {}) {
      const deps: RunDeps = {
        channels: world.channels,
        m: MESSAGES.en,
        sleep: async (ms) => {
          clock.t += ms;
        },
        pollSeconds: 60,
        // One pass, as before watching (Boris, 2026-12-02); watch tests turn it off.
        watchSeconds: 120,
        once: true,
        ...extra,
        newId: () => `00000000-0000-4000-8000-${String(sessions.length + 1).padStart(12, '0')}`,
        connect: async () => new GitHub(world.ctx, { owner: 'o', name: 'r' }, async () => undefined),
        readToken: async () => 'tok',
      };
      return withLock(world.r, 'run', world.ctx.now(), () => runQueue(world.ctx, world.r, deps, lockTakenOver));
    },
    async build(cwd, files = { 'src/a.ts': 'export const a = 1;\n' }, tests = { 'src/a.test.ts': 'test T1 and T2\n' }) {
      await commitIn(repo, cwd, tests, 'test: cover T1 and T2');
      await commitIn(repo, cwd, files, 'feat: add a');
    },
    async mergeByHand(n) {
      const pr = fake.prs[n - 1];
      const head = (await fake.refSha(`refs/heads/${pr?.head ?? ''}`)) ?? '';
      await fake.runner('gh', ['pr', 'merge', String(n), '--repo', 'o/r', '--squash', '--match-head-commit', head, '--subject', `${pr?.title ?? ''} (#${n})`, '--body-file', '-'], { input: 'merged by hand' });
    },
    async pushToBase(files, message = 'docs: elsewhere') {
      await repo.git.out(['checkout', '--quiet', 'main'], { cwd: repo.work });
      await repo.git.out(['pull', '--quiet', '--ff-only', 'origin', 'main'], { cwd: repo.work });
      repo.write(files);
      await repo.commit(message);
      await repo.push();
    },
  };
  const { runner, calls } = fakeRunner(async (call) => {
    const args = call.args;
    const prompt = args[1] ?? '';
    const sessionId = args[3] ?? '';
    const kind: SessionCall['kind'] = args[2] === '--resume' ? 'resume' : prompt.startsWith('/egon:review') ? 'review' : prompt.startsWith('/egon:pick') ? 'pick' : 'build';
    const s: SessionCall = { kind, prompt, sessionId, cwd: call.options.cwd ?? '', n: sessions.length + 1 };
    sessions.push(s);
    const out = await world.script(s);
    // A review session runs what its brief asks for, unless the script writes the stream itself.
    const id = call.options.env?.['EGON_FR'];
    const brief = id ? readFrState(world.r, id)?.sessions.find((r) => r.id === sessionId)?.brief : undefined;
    const skills = brief && existsSync(brief) ? briefSkills(readFileSync(brief, 'utf8')) : '';
    return result(typeof out === 'string' ? out : skills + stream(sessionId, out));
  });
  Object.assign(world, { calls });
  world.channels = [world.channel];
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner, claude: runner });
  Object.assign(ctx, { now: () => new Date(clock.t) });
  Object.assign(world, { ctx, r: await locateRepo(ctx) });
  return world;
}

async function commitIn(repo: TestRepo, cwd: string, files: Record<string, string>, message: string): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(cwd, path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
  await repo.git.out(['add', '-A', '--', ...Object.keys(files)], { cwd });
  if (await repo.git.ok(['diff', '--cached', '--quiet'], { cwd })) return;
  await repo.git.out(['commit', '--quiet', '-m', message], { cwd });
}

/** Builds when asked to build, reviews clean, picks the first candidate. */
export async function defaultScript(world: World, s: SessionCall): Promise<unknown> {
  if (s.kind === 'review') return REVIEW_CLEAN;
  if (s.kind === 'pick') return { status: 'done', id: '0001', reason: 'it unblocks 0002' };
  await world.build(s.cwd);
  return { status: 'done', summary: 'built a' };
}

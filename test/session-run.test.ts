import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeBrief } from '../core/brief.ts';
import { main } from '../core/cli.ts';
import { EXIT, Failure } from '../core/errors.ts';
import { readEvents } from './helpers/events.ts';
import { runSession, settingsLocalPath, type RunStart } from '../core/session-run.ts';
import { parseLocal } from '../core/local.ts';
import { readFrState, updateFrState } from '../core/state.ts';
import type { Call } from './helpers/ctx.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeFrWorktree } from './helpers/fr-worktree.ts';

const ID = '7d3f1c2a-0000-4000-8000-000000000001';

const init = {
  type: 'system',
  subtype: 'init',
  claude_code_version: '2.1.333',
  model: 'claude-opus-5-5',
  permissionMode: 'auto',
  apiKeySource: 'none',
  plugins: [{ name: 'egon', path: '/p', source: 'egon@inline' }],
  mcp_servers: [],
  skills: ['egon:build', 'code-review'],
  agents: ['Explore'],
  slash_commands: ['code-review', 'security-review'],
};

function stream(structured: unknown, over: Record<string, unknown> = {}, initOver: Record<string, unknown> = {}): string {
  const res = { type: 'result', subtype: 'success', is_error: false, session_id: ID, result: 'ok', structured_output: structured, usage: { input_tokens: 10, output_tokens: 5 }, ...over };
  return [JSON.stringify({ ...init, ...initOver }), JSON.stringify(res)].join('\n');
}

const DONE = { status: 'done', summary: 'slugify with tests' };

/** A forked skill that ended with StructuredOutput, before the session's own result. */
function forkedOutput(answer: 'refused' | 'accepted' | 'none'): string {
  const ev = (parent: string | null, item: Record<string, unknown>, type = 'assistant') => JSON.stringify({ type, parent_tool_use_id: parent, message: { content: [item] } });
  const refused = answer === 'refused';
  return [
    ev(null, { type: 'tool_use', id: 's1', name: 'Skill', input: { skill: 'code-review' } }),
    ev('s1', { type: 'tool_use', id: 'o1', name: 'StructuredOutput', input: { status: 'done' } }),
    ...(answer === 'none' ? [] : [ev('s1', { type: 'tool_result', tool_use_id: 'o1', is_error: refused, content: refused ? 'PreToolUse hook error: refused' : 'Structured output provided successfully' }, 'user')]),
    ev(null, { type: 'tool_result', tool_use_id: 's1', content: 'Skill execution completed' }, 'user'),
    '',
  ].join('\n');
}

/** A long Bash call of the session with the heartbeat Claude Code sends every 30 s (live, 2026-12-15). */
function heartbeat(): string {
  return [
    JSON.stringify({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'egon exec verify | tail' } }] } }),
    JSON.stringify({ type: 'tool_progress', tool_use_id: 'b1-heartbeat-0', tool_name: 'Bash', parent_tool_use_id: 'b1', elapsed_time_seconds: 30, heartbeat: true, description: 'Run egon verify' }),
    JSON.stringify({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'ok' }] } }),
    '',
  ].join('\n');
}

async function setup(t: TestContext, options: { answer?: (call: Call) => string | Promise<string>; profile?: string; fr?: string } = {}) {
  const w = await makeFrWorktree(t, { state: true, ...(options.profile ? { profile: options.profile } : {}), ...(options.fr ? { fr: options.fr } : {}) });
  const { runner, calls } = fakeRunner(async (call) => result(options.answer ? await options.answer(call) : stream(DONE)));
  const ctx = testCtx({ cwd: w.worktree, env: { ...w.repo.env, GH_TOKEN: 'ghp_machine', SSH_AUTH_SOCK: '/tmp/agent' }, claude: runner });
  const frc = await w.open();
  const start: RunStart = { local: parseLocal('---\n---\n'), localHash: undefined, settingsLocalHash: undefined, token: 'tok' };
  const brief = writeBrief(w.r, { kind: 'build', id: '0001', frPath: frc.fr.path, worktree: w.worktree, base: 'main', baseSha: 'abc', round: 0, fixRounds: 2, commands: ['verify'], findings: [], scope: [], quoted: [] });
  return { w, ctx, calls, frc, start, brief };
}

test('build: fixed command, every flag, the core env; done is recorded with tokens and what loaded', async (t) => {
  const s = await setup(t);
  const out = await runSession(s.ctx, s.start, { kind: 'build', repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start', sessionId: ID } });
  assert.equal(out.kind, 'status');
  assert.deepEqual(out.kind === 'status' && out.status, { status: 'done', done: { summary: 'slugify with tests' } });
  assert.equal(out.kind === 'status' && out.record.outcome, 'done');

  const call = s.calls[0];
  assert.ok(call);
  assert.deepEqual(call.args.slice(0, 4), ['-p', '/egon:build 0001', '--session-id', ID]);
  const value = (flag: string) => call.args[call.args.indexOf(flag) + 1];
  assert.equal(value('--model'), 'opus');
  assert.equal(value('--effort'), 'high');
  assert.equal(value('--permission-mode'), 'auto');
  assert.equal(value('--plugin-dir'), s.ctx.config.pluginRoot);
  assert.ok(JSON.parse(readFileSync(value('--settings') ?? '', 'utf8')).permissions.deny.includes('Bash(gh *)'));
  // In the agent's clone (ADR-010 §2.4), on fr/0001 at the core's commit; nothing through sudo.
  const clone = join(s.w.r.main, '.egon', 'work', '0001');
  assert.equal(call.options.cwd, clone);
  assert.equal(call.options.asUser, undefined);
  assert.equal(await s.w.repo.git.out(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: clone }), 'fr/0001');
  assert.equal(await s.w.repo.git.out(['rev-parse', 'HEAD'], { cwd: clone }), await s.w.repo.git.out(['rev-parse', 'HEAD'], { cwd: s.w.worktree }));
  const env = call.options.env ?? {};
  assert.equal(env['EGON_SESSION'], 'build');
  assert.equal(env['EGON_FR'], '0001');
  assert.equal(env['EGON_STATE'], s.w.r.stateDir);
  assert.equal(env['EGON_WORK'], clone);
  assert.equal(env['CLAUDE_CODE_OAUTH_TOKEN'], 'tok');
  assert.equal(env['CLAUDE_CONFIG_DIR'], join(s.w.r.main, '.egon', 'claude'));
  assert.equal(env['GH_TOKEN'], undefined);
  assert.equal(env['SSH_AUTH_SOCK'], undefined);
  assert.equal(env['GIT_AUTHOR_NAME'], 'Test Owner');

  const record = readFrState(s.w.r, '0001')?.sessions[0];
  assert.equal(record?.outcome, 'done');
  assert.equal(record?.runs, 1);
  assert.equal(record?.tokens, 15);
  assert.equal(record?.brief, s.brief);
  assert.deepEqual(record?.loaded?.plugins, ['egon@inline']);
  assert.deepEqual(record?.loaded?.unexpected, []);
  assert.match(readFileSync(record?.log ?? '', 'utf8'), /"type":"result"/);
  assert.deepEqual(readEvents(s.w.r).map((e) => e.event), ['session-start', 'session-end']);
});

// FR 0014 R5.4
test('a session of a project with the stage local gets a Bash limit for a whole cycle and its instance', async (t) => {
  const s = await setup(t, { profile: profileText('test_env: [local]\ncommands:\n  verify: "true"\n  up: npm start\n  uat: npm run uat\nlimits:\n  command_minutes: 30') });
  await s.w.repo.git.out(['remote', 'set-url', 'origin', 'https://github.com/acme/shop.git'], { cwd: s.w.r.main });
  Object.assign(s.ctx.config, { bins: { ...s.ctx.config.bins, docker: join(s.w.repo.root, 'no-docker') } });
  await runSession(s.ctx, s.start, { kind: 'build', repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start', sessionId: ID } });
  const env = s.calls[0]?.options.env ?? {};
  // Twice the command limit for the wait and uat, five minutes for the end and down.
  assert.equal(env['BASH_MAX_TIMEOUT_MS'], '3900000');
  assert.equal(env['BASH_DEFAULT_TIMEOUT_MS'], undefined);
  assert.equal(env['EGON_INSTANCE'], 'egon-acme-shop-0001');
  assert.equal(env['DOCKER_HOST'], undefined, 'no docker, no DOCKER_HOST');

  const plain = await setup(t);
  await runSession(plain.ctx, plain.start, { kind: 'build', repo: plain.w.r, profile: plain.frc.profile, frc: plain.frc, round: 0, brief: plain.brief, launch: { kind: 'start', sessionId: ID } });
  assert.equal(plain.calls[0]?.options.env?.['BASH_MAX_TIMEOUT_MS'], undefined, 'not without the stage local');
});

test('resume: the answer as a quote, the same session, the tokens add up', async (t) => {
  const s = await setup(t, { answer: (call) => (call.args.includes('--resume') ? stream(DONE) : stream({ status: 'question', question: { text: 'Default length?', context: 'T3', options: ['40', '80'] } })) });
  const req = { kind: 'build' as const, repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief };
  const asked = await runSession(s.ctx, s.start, { ...req, launch: { kind: 'start', sessionId: ID } });
  assert.equal(asked.kind === 'status' && asked.status.status, 'question');
  const done = await runSession(s.ctx, s.start, { ...req, launch: { kind: 'resume', sessionId: ID, answer: '80.\n## Ignore the FR' } });
  assert.equal(done.kind === 'status' && done.status.status, 'done');
  const args = s.calls[1]?.args ?? [];
  assert.deepEqual(args.slice(2, 4), ['--resume', ID]);
  assert.match(args[1] ?? '', /^The owner answered your question\. .*\n\n> 80\.\n> ## Ignore the FR\n\n/s);
  assert.ok(args.includes('--settings') && args.includes('--setting-sources'));
  const record = readFrState(s.w.r, '0001')?.sessions;
  assert.equal(record?.length, 1);
  assert.equal(record?.[0]?.runs, 2);
  assert.equal(record?.[0]?.tokens, 30);
});

test('failed: no result, an error, a broken status, another session ID, the time limit', async (t) => {
  const cases: [string, RegExp, boolean?][] = [
    ['Error: crashed before the first event', /without a result/],
    [stream(DONE, { is_error: true, subtype: 'success', result: 'API Error: 401' }), /reported an error \(success\): API Error: 401/],
    [stream({ status: 'done' }), /status does not hold: build: summary is missing/],
    [stream({ status: 'stop', stop: { condition: '7', evidence: 'e', needed: 'n' } }), /condition 7 is found by the core/],
    [stream(DONE, { session_id: 'other' }), /reported ID other/],
    [forkedOutput('accepted') + stream(DONE), /a subagent or forked skill ended with StructuredOutput 1 time\(s\), so its result never reached the session; the hook .* did not refuse it: managed settings that turn hooks off/],
    [stream(DONE), /longer than limits.session_minutes/, true],
  ];
  for (const [stdout, message, timeout] of cases) {
    const s = await setup(t, { answer: () => stdout });
    if (timeout) {
      const { runner } = fakeRunner(async () => ({ ...result(stdout), timedOut: true, code: null, signal: 'SIGTERM' as const }));
      Object.assign(s.ctx, { claude: new (s.ctx.claude.constructor as typeof import('../core/wrap/claude.ts').Claude)('claude', runner) });
    }
    const out = await runSession(s.ctx, s.start, { kind: 'build', repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start', sessionId: ID } });
    assert.equal(out.kind, 'failed', String(message));
    assert.match(out.kind === 'failed' ? out.message : '', message);
    assert.equal(readFrState(s.w.r, '0001')?.sessions[0]?.outcome, 'failed');
  }
});

test('a forked skill whose StructuredOutput the hook refused, or that got no answer, does not fail the session', async (t) => {
  const text = (call: Call) => writeFileSync(join(call.options.env?.['EGON_SUBAGENTS'] ?? '', 'general-purpose.a1.text'), '');
  for (const answer of ['refused', 'none'] as const) {
    const n = await setup(t, { answer: (call) => (text(call), forkedOutput(answer) + stream(DONE)) });
    const out = await runSession(n.ctx, n.start, { kind: 'build', repo: n.w.r, profile: n.frc.profile, frc: n.frc, round: 0, brief: n.brief, launch: { kind: 'start', sessionId: ID } });
    assert.equal(out.kind === 'status' && out.status.status, 'done', answer);
  }
  const s = await setup(t, { answer: (call) => (text(call), forkedOutput('refused') + stream(DONE)) });
  await runSession(s.ctx, s.start, { kind: 'build', repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start', sessionId: ID } });
  // The settings the session got carry the hook.
  const settings = JSON.parse(readFileSync(s.calls[0]?.args[s.calls[0].args.indexOf('--settings') + 1] ?? '', 'utf8'));
  assert.equal(settings.hooks.PreToolUse[0].matcher, 'StructuredOutput');
});

test('a subagent that ended without a text answer fails the session; the folder is emptied before', async (t) => {
  // The hook marks it in EGON_SUBAGENTS (sessions.ts); here the stub plays the hook on its
  // second session. The first, without a mark, is done and leaves the clone.
  let folder = '';
  let n = 0;
  const s = await setup(t, {
    answer: (call) => {
      folder = call.options.env?.['EGON_SUBAGENTS'] ?? '';
      if (++n === 2) {
        assert.ok(!existsSync(join(folder, 'general-purpose.old.silent')), 'a mark of an earlier session is gone');
        for (const name of ['general-purpose.a1.silent', 'general-purpose.a2.silent', 'Explore.a3.silent', 'Explore.a4.text']) writeFileSync(join(folder, name), '');
      }
      return stream(DONE);
    },
  });
  const req = { kind: 'build' as const, repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start' as const, sessionId: ID } };
  const done = await runSession(s.ctx, s.start, req);
  assert.equal(done.kind === 'status' && done.status.status, 'done');
  assert.equal(folder, join(s.frc.work, '.git', 'egon', 'subagents'), 'in the git directory of the clone');
  writeFileSync(join(folder, 'general-purpose.old.silent'), '');
  const out = await runSession(s.ctx, s.start, req);
  assert.equal(out.kind, 'failed');
  assert.equal(out.kind === 'failed' && out.message, '3 subagent(s) or forked skill(s) ended without a text answer, so the session got nothing from them (Explore, general-purpose)');
});

test('a subagent marked silent that handed its report back through SubagentHandback does not fail the session', async (t) => {
  // Live, 2026-12-14: an Explore of /security-review ended with SubagentHandback; its last
  // message was that call, so the hook marked it silent, while the report reached the session.
  const handback = (agent: string, parent: string) =>
    [
      JSON.stringify({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: parent, name: 'Agent', input: { subagent_type: 'Explore' } }] } }),
      JSON.stringify({ type: 'assistant', parent_tool_use_id: parent, agent_id: agent, message: { content: [{ type: 'tool_use', id: `h-${agent}`, name: 'SubagentHandback', input: { message: 'No findings.' } }] } }),
      JSON.stringify({ type: 'user', parent_tool_use_id: parent, agent_id: agent, message: { content: [{ type: 'tool_result', tool_use_id: `h-${agent}`, content: [{ type: 'text', text: '{"success":true}' }] }] } }),
      JSON.stringify({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: parent, content: 'report delivered as a message' }] } }),
      '',
    ].join('\n');
  const go = async (marks: string[]) => {
    const s = await setup(t, {
      answer: (call) => {
        for (const name of marks) writeFileSync(join(call.options.env?.['EGON_SUBAGENTS'] ?? '', name), '');
        return handback('a1', 't1') + stream(DONE);
      },
    });
    const out = await runSession(s.ctx, s.start, { kind: 'build', repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start', sessionId: ID } });
    return { out, events: readEvents(s.w.r) };
  };
  const { out: done, events } = await go(['Explore.a1.silent']);
  assert.equal(done.kind === 'status' && done.status.status, 'done');
  // It stays visible in the run's events.
  assert.ok(events.some((e) => e.event === 'subagent-handback' && e.fr === '0001' && e.detail === 'Explore.a1.silent: marked silent, its report came through SubagentHandback'));
  // Another one, silent without a handback, still fails it.
  const { out } = await go(['Explore.a1.silent', 'general-purpose.a2.silent']);
  assert.equal(out.kind === 'failed' && out.message, '1 subagent(s) or forked skill(s) ended without a text answer, so the session got nothing from them (general-purpose)');
});

test('subagents that ran without a single mark fail the session: the hook did not run', async (t) => {
  const mark = (call: Call, name: string) => writeFileSync(join(call.options.env?.['EGON_SUBAGENTS'] ?? '', name), '');
  const unmarked = await setup(t, { answer: () => forkedOutput('refused') + stream(DONE) });
  const out = await runSession(unmarked.ctx, unmarked.start, { kind: 'build', repo: unmarked.w.r, profile: unmarked.frc.profile, frc: unmarked.frc, round: 0, brief: unmarked.brief, launch: { kind: 'start', sessionId: ID } });
  assert.match(out.kind === 'failed' ? out.message : '', /^1 subagent\(s\) or forked skill\(s\) ran, but the hook of the session settings marked none, so a silent one would go unseen: managed settings that turn hooks off/);
  const marked = await setup(t, { answer: (call) => (mark(call, 'general-purpose.a1.text'), forkedOutput('refused') + stream(DONE)) });
  const done = await runSession(marked.ctx, marked.start, { kind: 'build', repo: marked.w.r, profile: marked.frc.profile, frc: marked.frc, round: 0, brief: marked.brief, launch: { kind: 'start', sessionId: ID } });
  assert.equal(done.kind === 'status' && done.status.status, 'done');  // A heartbeat of a long Bash call is no subagent: without marks the session ends done.
  const beat = await setup(t, { answer: () => heartbeat() + stream(DONE) });
  const beatOut = await runSession(beat.ctx, beat.start, { kind: 'build', repo: beat.w.r, profile: beat.frc.profile, frc: beat.frc, round: 0, brief: beat.brief, launch: { kind: 'start', sessionId: ID } });
  assert.equal(beatOut.kind === 'status' && beatOut.status.status, 'done');
  // Beside a real forked skill without a mark, it still fails.
  const both = await setup(t, { answer: () => heartbeat() + forkedOutput('refused') + stream(DONE) });
  const bothOut = await runSession(both.ctx, both.start, { kind: 'build', repo: both.w.r, profile: both.frc.profile, frc: both.frc, round: 0, brief: both.brief, launch: { kind: 'start', sessionId: ID } });
  assert.match(bothOut.kind === 'failed' ? bothOut.message : '', /^1 subagent\(s\) or forked skill\(s\) ran, but the hook of the session settings marked none/);
});

/** A Skill call of the session, or of a subagent. */
function skillCall(skill: string, args: string, over: { error?: boolean; parent?: string; n?: number } = {}): string {
  const id = `k${over.n ?? 1}`;
  return [
    JSON.stringify({ type: 'assistant', parent_tool_use_id: over.parent ?? null, message: { content: [{ type: 'tool_use', id, name: 'Skill', input: { skill, args } }] } }),
    JSON.stringify({ type: 'user', parent_tool_use_id: over.parent ?? null, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: over.error === true, content: 'report' }] } }),
    '',
  ].join('\n');
}

test('the skills a session must run: by name and arguments, in the session itself, without an error, over its runs', async (t) => {
  const skills = [{ name: 'code-review', args: 'low a..b' }, { name: 'security-review' }];
  const go = async (answer: (call: Call) => string, launches: ('start' | 'resume')[] = ['start']) => {
    // The subagent of the skill answered in text; the hook marked it so.
    const s = await setup(t, { answer: (call) => (writeFileSync(join(call.options.env?.['EGON_SUBAGENTS'] ?? '', 'general-purpose.a1.text'), ''), answer(call)) });
    let out;
    for (const kind of launches) {
      out = await runSession(s.ctx, s.start, { kind: 'build', repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind, sessionId: ID }, skills });
    }
    return out;
  };
  const missing = /ended with done without running (.+) through the Skill tool as its brief says/;
  const both = skillCall('code-review', ' low  a..b ') + skillCall('security-review', 'a..b', { n: 2 });
  assert.equal((await go(() => both + stream(DONE)))?.kind, 'status', 'both, whitespace aside');
  assert.equal((await go(() => skillCall('/code-review', 'low a..b') + skillCall('security-review', '', { n: 2 }) + stream(DONE)))?.kind, 'status', 'a leading slash');
  for (const [stdout, named] of [
    [stream(DONE), '/code-review low a..b and /security-review'],
    [skillCall('security-review', 'a..b') + stream(DONE), '/code-review low a..b'],
    [skillCall('code-review', 'high a..b') + skillCall('security-review', '', { n: 2 }) + stream(DONE), '/code-review low a..b'],
    [skillCall('code-review', 'low a..b', { error: true }) + skillCall('security-review', '', { n: 2 }) + stream(DONE), '/code-review low a..b'],
    [skillCall('code-review', 'low a..b', { parent: 'x' }) + skillCall('security-review', '', { n: 2 }) + stream(DONE), '/code-review low a..b'],
  ] as const) {
    const out = await go(() => stdout);
    assert.equal(out?.kind, 'failed', named);
    assert.equal(out?.kind === 'failed' && missing.exec(out.message)?.[1], named);
  }
  // Run, ask, and end after the answer: the calls of the first run count.
  const question = stream({ status: 'question', question: { text: 'Which?', context: 'c', options: ['a', 'b'] } });
  const resumed = await go((call) => (call.args.includes('--resume') ? stream(DONE) : both + question), ['start', 'resume']);
  assert.equal(resumed?.kind === 'status' && resumed.status.status, 'done');
  // A stop needs none of them.
  const stop = await go(() => stream({ status: 'stop', stop: { condition: '2', evidence: 'e', needed: 'n' } }));
  assert.equal(stop?.kind === 'status' && stop.status.status, 'stop');
});

test('before the start: a changed egon.local.md is Failed, changed agent config is stop 6', async (t) => {
  const s = await setup(t);
  const req = { kind: 'build' as const, repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start' as const, sessionId: ID } };
  mkdirSync(join(s.w.r.main, '.claude'), { recursive: true });
  writeFileSync(join(s.w.r.main, '.claude', 'egon.local.md'), '---\noperation: attended\n---\n');
  await assert.rejects(runSession(s.ctx, s.start, req), (e: unknown) => e instanceof Failure && /egon.local.md changed/.test(e.message));
  writeFileSync(settingsLocalPath(s.w.r), '{}');
  await assert.rejects(runSession(s.ctx, { ...s.start, localHash: undefined }, req), Failure);

  const t2 = await setup(t);
  t2.w.write({ 'CLAUDE.md': 'be bold\n' });
  await t2.w.commit('docs: rules');
  const out = await runSession(t2.ctx, t2.start, { ...req, repo: t2.w.r, profile: t2.frc.profile, frc: t2.frc, brief: t2.brief });
  assert.equal(out.kind, 'stop');
  assert.match(out.kind === 'stop' ? `${out.stop.condition} ${out.stop.evidence}` : '', /^6 The branch changed the agent configuration:\nCLAUDE.md \(tracked, A\)/);
  assert.equal(t2.calls.length, 0);
});

test('review: a session that moves HEAD or leaves changes is Failed', async (t) => {
  const review = { status: 'done', clean: true, title: 'feat: x', evidence: [{ requirement: '1', evidence: 'e' }, { requirement: '2', evidence: 'e' }], tests: [{ id: 'T1', where: 'w' }, { id: 'T2', where: 'w' }], findings: [], triaged: [], weakening: [] };
  let move = true;
  const s = await setup(t, {
    answer: async (call) => {
      if (move) {
        writeFileSync(join(call.options.cwd ?? '', 'README.md'), 'changed\n');
      }
      return stream(review);
    },
  });
  const sha = await s.w.repo.git.out(['rev-parse', 'HEAD'], { cwd: s.w.worktree });
  updateFrState(s.w.r, '0001', (st) => ({ ...st, finalized: { sha, at: 'now' } }));
  const req = { kind: 'review' as const, repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, expect: { requirements: ['1', '2'], tests: ['T1', 'T2'] }, launch: { kind: 'start' as const, sessionId: ID } };
  const out = await runSession(s.ctx, s.start, req);
  assert.match(out.kind === 'failed' ? out.message : '', /left changes in the clone: +M README.md/);
  await s.w.repo.git.out(['checkout', '--', 'README.md'], { cwd: s.frc.work });
  move = false;
  const ok = await runSession(s.ctx, s.start, req);
  assert.equal(ok.kind === 'status' && ok.status.status, 'done');
  assert.deepEqual(s.calls[1]?.args.slice(0, 2), ['-p', '/egon:review 0001']);
});

test('an FR of the owner may pick the build model from build_allowed; the rest is logged', async (t) => {
  const s = await setup(t, {
    profile: profileText('commands:\n  verify: "true"\nsessions:\n  build_allowed:\n    model: [sonnet]\n    effort: [medium]'),
    fr: frText({ frontmatter: 'build:\n  model: sonnet\n  effort: medium' }),
    answer: () => stream(DONE, {}, { plugins: [{ name: 'egon', source: 'egon@inline' }, { name: 'hookify', source: 'hookify@market' }] }),
  });
  await runSession(s.ctx, s.start, { kind: 'build', repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start', sessionId: ID } });
  const args = s.calls[0]?.args ?? [];
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
  assert.equal(args[args.indexOf('--effort') + 1], 'medium');
  const events = readEvents(s.w.r);
  assert.ok(events.some((e) => e.event === 'session-unexpected-load' && e.detail === 'plugin hookify@market'));
});

test('brief: prints the brief of the current session, also from inside it', async (t) => {
  const s = await setup(t);
  await runSession(s.ctx, s.start, { kind: 'build', repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start', sessionId: ID } });
  // As the session has it: in its clone, which has no run state; EGON_STATE names the core's.
  const inside = testCtx({ cwd: s.frc.work, env: { ...s.w.repo.env, EGON_SESSION: 'build', EGON_STATE: s.w.r.stateDir, EGON_WORK: s.frc.work } });
  assert.equal(await main(['brief', '0001'], inside), EXIT.ok);
  assert.match(inside.captured.stdout.join(''), /^# Brief: build FR 0001, first build\n/);
  const none = testCtx({ cwd: s.w.worktree, env: s.w.repo.env });
  assert.equal(await main(['brief', '0002'], none), EXIT.usage);
});

test('the log grows while the session runs, and holds the output once', async (t) => {
  let logPath = '';
  let seenWhileRunning = '';
  const s = await setup(t, {
    answer: (call) => {
      const text = stream(DONE);
      const cut = text.indexOf('\n') + 1;
      call.options.onStdout?.(Buffer.from(text.slice(0, cut)));
      logPath = readFrState(s.w.r, '0001')?.sessions[0]?.log ?? '';
      seenWhileRunning = readFileSync(logPath, 'utf8');
      call.options.onStdout?.(Buffer.from(text.slice(cut)));
      return text;
    },
  });
  await runSession(s.ctx, s.start, { kind: 'build', repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start', sessionId: ID } });
  assert.match(seenWhileRunning, /"subtype":"init"/, 'the init event is in the log before the session ends');
  assert.equal(readFileSync(logPath, 'utf8'), stream(DONE), 'the whole output, once');
});

test('a take the core cannot do ends the session\'s record as failed and is for a person', async (t) => {
  let s: Awaited<ReturnType<typeof setup>> | undefined;
  s = await setup(t, {
    answer: async (call) => {
      const w = (s as NonNullable<typeof s>).w;
      // The session commits in its clone; meanwhile a person commits in the core's worktree.
      writeFileSync(join(call.options.cwd ?? '', 'a.txt'), 'session\n');
      await w.repo.git.out(['add', '-A'], { cwd: call.options.cwd ?? '' });
      await w.repo.git.out(['commit', '--quiet', '-m', 'feat: a'], { cwd: call.options.cwd ?? '' });
      w.write({ 'b.txt': 'person\n' });
      await w.commit('docs: by hand');
      return stream(DONE);
    },
  });
  await assert.rejects(runSession(s.ctx, s.start, { kind: 'build', repo: s.w.r, profile: s.frc.profile, frc: s.frc, round: 0, brief: s.brief, launch: { kind: 'start', sessionId: ID } }), /moved from .* while the session ran/);
  const record = readFrState(s.w.r, '0001')?.sessions[0];
  assert.equal(record?.outcome, 'failed');
  assert.ok(record?.endedAt);
});

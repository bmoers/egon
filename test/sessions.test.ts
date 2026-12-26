import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commands } from '../core/cli.ts';
import {
  claudeArgs,
  DENY_RULES,
  hookNode,
  markId,
  parseStream,
  sessionConfigDir,
  sessionSettings,
  SUBAGENT_OUTPUT_HOOK,
  SUBAGENT_OUTPUT_REFUSAL,
  SUBAGENT_TEXT_HOOK,
  unexpectedLoad,
  WRITING_COMMANDS,
  type SessionInit,
} from '../core/sessions.ts';

const flags = {
  pluginDirs: ['/plugins/egon'],
  settingsFile: '/state/settings.json',
  permissionMode: 'auto' as const,
  model: 'opus',
  effort: 'high' as const,
  schema: { type: 'object' },
};

test('arguments: prompt first, every flag on start and on resume, isolated from the user', () => {
  const start = claudeArgs('/egon:build 0001', { kind: 'start', sessionId: 'u-1' }, flags);
  assert.deepEqual(start.slice(0, 4), ['-p', '/egon:build 0001', '--session-id', 'u-1']);
  const resume = claudeArgs('> the answer', { kind: 'resume', sessionId: 'u-1' }, flags);
  assert.deepEqual(resume.slice(2, 4), ['--resume', 'u-1']);
  for (const args of [start, resume]) {
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    assert.equal(value('--output-format'), 'stream-json');
    assert.ok(args.includes('--verbose'));
    assert.equal(value('--setting-sources'), 'project');
    assert.ok(args.includes('--strict-mcp-config'));
    assert.equal(value('--settings'), '/state/settings.json');
    assert.equal(value('--plugin-dir'), '/plugins/egon');
    assert.equal(value('--permission-mode'), 'auto');
    assert.equal(value('--model'), 'opus');
    assert.equal(value('--effort'), 'high');
    assert.equal(value('--json-schema'), '{"type":"object"}');
    assert.ok(!args.includes('--bare'));
  }
});

test('settings: deny rules for GitHub, the core\'s writing commands, and the config dir', () => {
  assert.equal(sessionConfigDir({ main: '/repo' } as Parameters<typeof sessionConfigDir>[0]), '/repo/.egon/claude');
  const deny = sessionSettings('/repo/.egon/claude/', '/plugins/egon/').permissions.deny;
  assert.deepEqual(deny.slice(0, DENY_RULES.length), [...DENY_RULES]);
  assert.ok(deny.includes('Bash(/plugins/egon/bin/egon merge *)'));
  assert.ok(deny.includes('Bash(egon merge *)'));
  assert.deepEqual(deny.slice(-2), ['Read(//repo/.egon/claude/**)', 'Edit(//repo/.egon/claude/**)']);
  // Exactly the commands that write.
  assert.deepEqual([...WRITING_COMMANDS].sort(), commands.filter((c) => c.writes).map((c) => c.name).sort());
});

test('settings: a hook refuses StructuredOutput in a subagent, through the shell as Claude Code runs it', () => {
  // A forked /code-review ended with StructuredOutput and its findings were lost (Claude Code
  // 2.1.340 on; CLAUDE.md, 2026-12-12). The hook refuses only a call that carries agent_id.
  const { hooks } = sessionSettings('/repo/.egon/claude', '/plugins/egon');
  assert.deepEqual(hooks.PreToolUse.map((h) => h.matcher), ['StructuredOutput']);
  const command = hooks.PreToolUse[0]?.hooks[0]?.command ?? '';
  // The core's own node, not a lookup on the PATH that a version manager's shim may answer.
  assert.equal(command, `'${hookNode()}' -e '${SUBAGENT_OUTPUT_HOOK}'`);
  assert.ok(!SUBAGENT_OUTPUT_HOOK.includes("'"), 'no single quote inside the quoted script');
  assert.equal(sessionSettings('/c', undefined, "/opt/my node/it's/node").hooks.PreToolUse[0]?.hooks[0]?.command.split(' -e ')[0], "'/opt/my node/it'\\''s/node'");
  const env = { PATH: '/usr/bin:/bin' };
  const hook = (input: Record<string, unknown>) => spawnSync('/bin/sh', ['-c', command], { input: JSON.stringify(input), env, encoding: 'utf8' });
  const call = { session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'StructuredOutput', tool_input: { report: "it's" } };
  const sub = hook({ ...call, agent_id: 'a1', agent_type: 'general-purpose' });
  assert.equal(sub.status, 2);
  assert.equal(sub.stderr, SUBAGENT_OUTPUT_REFUSAL);
  const own = hook(call);
  assert.equal(own.status, 0);
  assert.equal(own.stderr, '');
  assert.equal(own.stdout, '');
});

test('settings: a hook marks every subagent that ended without a text answer, by its type and ID', () => {
  // Without text, last_assistant_message was absent (live, 2026-12-12); a stop the hook blocked
  // did not make a forked skill go on, so the hook only marks, and the core reads the names.
  const { hooks } = sessionSettings('/repo/.egon/claude', '/plugins/egon');
  const command = hooks.SubagentStop[0]?.hooks[0]?.command ?? '';
  assert.equal(command, `'${hookNode()}' -e '${SUBAGENT_TEXT_HOOK}'`);
  assert.ok(!SUBAGENT_TEXT_HOOK.includes("'"), 'no single quote inside the quoted script');
  const dir = mkdtempSync(join(tmpdir(), 'egon-subagents-'));
  const stop = (input: Record<string, unknown>, env: Record<string, string> = { EGON_SUBAGENTS: dir }) =>
    spawnSync('/bin/sh', ['-c', command], { input: JSON.stringify({ session_id: 's', hook_event_name: 'SubagentStop', stop_hook_active: false, ...input }), env: { PATH: '/usr/bin:/bin', ...env }, encoding: 'utf8' });
  for (const [input, marked] of [
    [{ agent_id: 'a1', agent_type: 'general-purpose' }, 'general-purpose.a1.silent'],
    [{ agent_id: 'a2', agent_type: 'Explore', last_assistant_message: '  \n' }, 'Explore.a2.silent'],
    [{ agent_id: 'a3', agent_type: 'egon:x/../y', last_assistant_message: null }, 'egon-x----y.a3.silent'],
    [{ agent_id: 'a4', agent_type: 'general-purpose', last_assistant_message: 'list.js:7 — important — …' }, 'general-purpose.a4.text'],
  ] as const) {
    const r = stop(input);
    assert.equal(r.status, 0, JSON.stringify(input));
    assert.equal(r.stderr, '');
    assert.ok(existsSync(join(dir, marked)), marked);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['Explore.a2.silent', 'egon-x----y.a3.silent', 'general-purpose.a1.silent', 'general-purpose.a4.text']);
  assert.equal(readFileSync(join(dir, 'Explore.a2.silent'), 'utf8'), '', 'a name only, nothing of the session');
  // The core names an agent as the hook does (markId), to match a handback to its mark.
  for (const agentId of ['a6c3e18b00981317f', 'x/../y.z', 'ü ö', 'a'.repeat(70), '']) {
    const own = mkdtempSync(join(tmpdir(), 'egon-subagents-'));
    stop({ agent_id: agentId, agent_type: 'Explore' }, { EGON_SUBAGENTS: own });
    assert.deepEqual(readdirSync(own), [`Explore.${markId(agentId)}.silent`], agentId);
    rmSync(own, { recursive: true, force: true });
  }
  // Without the folder (a probe, doctor's session) it marks nothing and lets the stop pass.
  const none = stop({ agent_id: 'a5', agent_type: 'general-purpose' }, {});
  assert.equal(none.status, 0);
  assert.equal(readdirSync(dir).length, 4);
});

test('the hooks\' node: Homebrew\'s opt link while it leads to the same node, else the exact path', () => {
  // Homebrew removes the old version on an upgrade (man brew); the opt link moves on with it.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'egon-brew-')));
  const make = (formula: string, version: string) => {
    const dir = join(root, 'Cellar', formula, version, 'bin');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'node'), '');
    return join(dir, 'node');
  };
  const v24 = make('node', '24.3.0');
  const v26 = make('node', '26.15.0');
  const n22 = make('node@22', '22.18.0');
  mkdirSync(join(root, 'opt'));
  symlinkSync('../Cellar/node/24.3.0', join(root, 'opt', 'node'));
  symlinkSync('../Cellar/node@22/22.18.0', join(root, 'opt', 'node@22'));
  assert.equal(hookNode(v24), join(root, 'opt', 'node', 'bin', 'node'));
  assert.equal(hookNode(n22), join(root, 'opt', 'node@22', 'bin', 'node'));
  // The link leads to another version than the one that runs: the exact path.
  assert.equal(hookNode(v26), v26);
  // Not Homebrew's: as it is.
  assert.equal(hookNode('/Users/x/.nvm/versions/node/v24.19.0/bin/node'), '/Users/x/.nvm/versions/node/v24.19.0/bin/node');
  // No link: as it is.
  rmSync(join(root, 'opt', 'node@22'));
  assert.equal(hookNode(n22), n22);
});

test('build and review name a way to list tags that no deny rule blocks', () => {
  // egon.works FR 0010 (2026-12-06): `git tag --sort` inside a clone's command line was denied,
  // and the review took it for a denied clone and read another checkout instead.
  const list = "git for-each-ref --sort=-v:refname --format='%(refname:short)' refs/tags";
  const denies = (command: string) => DENY_RULES.some((rule) => command.startsWith(rule.slice('Bash('.length, -' *)'.length)));
  assert.ok(denies('git tag --sort=-v:refname'));
  assert.ok(!denies(list));
  for (const skill of ['build', 'review']) {
    const text = readFileSync(new URL(`../skills/${skill}/SKILL.md`, import.meta.url), 'utf8').replace(/\s+/g, ' ');
    assert.ok(text.includes(`\`${list}\``), `${skill} names ${list}`);
  }
});

test('FR 0055 R5: pick, build and review ask for a description of every command', () => {
  for (const skill of ['pick', 'build', 'review']) {
    const text = readFileSync(new URL(`../skills/${skill}/SKILL.md`, import.meta.url), 'utf8').replace(/\s+/g, ' ');
    assert.match(text, /every Bash command a `description`/, skill);
  }
});

const lines = (...events: unknown[]) => events.map((e) => JSON.stringify(e)).join('\n');

test('stream: init, tool calls and the result', () => {
  const out = parseStream(
    lines(
      {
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
      },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git push' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'Permission to use Bash has been denied.' }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/w/a.ts' } }] } },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'u-1',
        result: 'done',
        structured_output: { status: 'done' },
        total_cost_usd: 0.5,
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 1 },
        permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'git push' } }],
      },
    ),
  );
  assert.equal(out.init?.cliVersion, '2.1.333');
  assert.deepEqual(out.init?.plugins, [{ name: 'egon', source: 'egon@inline' }]);
  assert.equal(out.init?.autoMemory, undefined);
  assert.deepEqual(
    out.tools.map((t) => [t.tool, t.target, t.error]),
    [
      ['Bash', 'git push', true],
      ['Read', '/w/a.ts', false],
    ],
  );
  assert.deepEqual(out.result?.structured, { status: 'done' });
  assert.equal(out.result?.isError, false);
  assert.equal(out.result?.tokens, 116);
  assert.deepEqual(out.result?.denials, [{ tool: 'Bash', input: { command: 'git push' } }]);
});

test('stream: a subagent of the Agent tool whose last call handed its report back, by its ID as the mark has it', () => {
  // Live, 2026-12-14 (Claude Code 2.1.332): an Explore subagent of /security-review ended with
  // SubagentHandback, not with text; the report reached the session, the hook marked it silent.
  const call = (id: string, name: string, input: unknown, parent: string | null = null, agent?: string) => ({
    type: 'assistant',
    parent_tool_use_id: parent,
    ...(agent ? { agent_id: agent } : {}),
    message: { content: [{ type: 'tool_use', id, name, input }] },
  });
  const answer = (id: string, parent: string, text: string, isError = false) => ({
    type: 'user',
    parent_tool_use_id: parent,
    message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: [{ type: 'text', text }] }] },
  });
  const OK = '{"success":true,"message":"Report delivered to your caller."}';
  // An agent started by `start` (Agent, Task or Skill) whose calls are `then`.
  const agent = (n: string, start: string, then: (p: string, a: string) => unknown[], startError = false) => [
    call(`t${n}`, start, { prompt: 'p' }),
    ...then(`t${n}`, `ag/${n}`),
    { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: `t${n}`, is_error: startError, content: 'delivered as a message' }] } },
  ];
  const handback = (n: string, message = 'No findings.', text = OK, isError = false) => (p: string, a: string) => [call(`h${n}`, 'SubagentHandback', { message }, p, a), answer(`h${n}`, p, text, isError)];
  const out = parseStream(
    lines(
      ...agent('1', 'Agent', handback('1')),
      ...agent('2', 'Task', handback('2')),
      // Not handed back: a blank message, a refused call, an answer without success, none at all.
      ...agent('3', 'Agent', handback('3', '  \n')),
      ...agent('4', 'Agent', handback('4', 'x', OK, true)),
      ...agent('5', 'Agent', handback('5', 'x', '{"success":false,"message":"no caller"}')),
      ...agent('6', 'Agent', (p, a) => [call('h6', 'SubagentHandback', { message: 'x' }, p, a)]),
      // A handback that was not its last call: a note on the way.
      ...agent('7', 'Agent', (p, a) => [...handback('7')(p, a), call('r7', 'Read', { file_path: 'x' }, p, a), answer('r7', p, 'text')]),
      // A forked skill: the session gets only "Skill execution completed".
      ...agent('8', 'Skill', handback('8')),
      // The Agent call itself ended with an error.
      ...agent('9', 'Agent', handback('9'), true),
    ),
  );
  assert.deepEqual(out.handedBack, ['ag-1', 'ag-2']);
  assert.deepEqual(parseStream(lines({ type: 'assistant', message: { content: [] } })).handedBack, []);
});

test('stream: a call of a subagent or forked skill is marked by its parent_tool_use_id', () => {
  const out = parseStream(
    lines(
      { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 's1', name: 'Skill', input: { skill: 'code-review' } }] } },
      { type: 'assistant', parent_tool_use_id: 's1', message: { content: [{ type: 'tool_use', id: 'o1', name: 'StructuredOutput', input: { report: 'x' } }] } },
      { type: 'user', parent_tool_use_id: 's1', message: { content: [{ type: 'tool_result', tool_use_id: 'o1', content: 'Structured output provided successfully' }] } },
      { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 's1', content: 'Skill execution completed' }] } },
    ),
  );
  assert.deepEqual(
    out.tools.map((t) => [t.tool, t.subagent, t.error]),
    [
      ['Skill', false, false],
      ['StructuredOutput', true, false],
    ],
  );
  // A Skill call carries its skill and arguments; other calls none.
  assert.deepEqual(out.tools.map((t) => t.skill), [{ name: 'code-review', args: '' }, undefined]);
  assert.equal(out.subagentRuns, 1);
  assert.equal(parseStream(lines({ type: 'assistant', message: { content: [] } })).subagentRuns, 0);
  // The heartbeat of a long Bash call carries that call's ID as parent_tool_use_id; no subagent
  // ran (live, 2026-12-15, Claude Code 2.1.345).
  const heartbeat = parseStream(
    lines(
      { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'egon exec verify | tail' } }] } },
      { type: 'tool_progress', tool_use_id: 'b1-heartbeat-0', tool_name: 'Bash', parent_tool_use_id: 'b1', elapsed_time_seconds: 30, heartbeat: true, description: 'Run egon verify' },
      { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'ok' }] } },
    ),
  );
  assert.equal(heartbeat.subagentRuns, 0);
  assert.deepEqual(heartbeat.tools.map((t) => [t.tool, t.subagent, t.answered]), [['Bash', false, true]]);
});

test('stream: a missing is_error is an error; garbage and a missing result are no result', () => {
  assert.equal(parseStream(lines({ type: 'result', session_id: 'u', subtype: 'success' })).result?.isError, true);
  // A 401 reports subtype success: is_error decides.
  assert.equal(parseStream(lines({ type: 'result', session_id: 'u', subtype: 'success', is_error: true })).result?.isError, true);
  const broken = parseStream('Error: something died\n{"type":"system","subtype":"init"');
  assert.equal(broken.result, undefined);
  assert.equal(broken.init, undefined);
});

test('unexpected load: other plugins, prefixed skills and agents, MCP servers', () => {
  const init: SessionInit = {
    cliVersion: '2.1.333',
    model: 'm',
    permissionMode: 'auto',
    apiKeySource: 'none',
    plugins: [
      { name: 'egon', source: 'egon@inline' },
      { name: 'cc-plugin-verbs', source: 'cc-plugin-verbs@builtin' },
      { name: 'hookify', source: 'hookify@claude-plugins' },
    ],
    mcpServers: ['context7'],
    skills: ['code-review', 'egon:build', 'hookify:writing-rules'],
    agents: ['Explore', 'pr-review-toolkit:code-reviewer'],
    slashCommands: [],
    autoMemory: undefined,
  };
  assert.deepEqual(unexpectedLoad(init), [
    'plugin hookify@claude-plugins',
    'skill hookify:writing-rules',
    'agent pr-review-toolkit:code-reviewer',
    'MCP server context7',
  ]);
});


test('usage: modelUsage counts forked skills, summed over models; usage only as a fallback', () => {
  const both = parseStream(
    JSON.stringify({
      type: 'result',
      session_id: 'u',
      is_error: false,
      usage: { input_tokens: 10, cache_read_input_tokens: 86_721, cache_creation_input_tokens: 18_666, output_tokens: 2_695 },
      total_cost_usd: 0.1,
      modelUsage: {
        'claude-sonnet-5-5': { inputTokens: 16, cacheReadInputTokens: 126_255, cacheCreationInputTokens: 41_169, outputTokens: 4_420, costUSD: 0.18 },
        'claude-haiku-5-5': { inputTokens: 4, cacheReadInputTokens: 5, cacheCreationInputTokens: 6, outputTokens: 7, costUSD: 0.01 },
      },
    }),
  ).result;
  assert.deepEqual(both?.usage, { input: 20, cacheRead: 126_260, cacheWrite: 41_175, output: 4_427 });
  assert.equal(both?.tokens, 20 + 126_260 + 41_175 + 4_427);
  assert.equal(both?.costUsd?.toFixed(2), '0.19');
  const old = parseStream(JSON.stringify({ type: 'result', session_id: 'u', is_error: false, usage: { input_tokens: 1, output_tokens: 2 }, total_cost_usd: 0.5 })).result;
  assert.deepEqual(old?.usage, { input: 1, cacheRead: 0, cacheWrite: 0, output: 2 });
  assert.equal(old?.costUsd, 0.5);
});

test('a call reports its own time in duration_ms; a session sums it, the wait for an answer is not in it', () => {
  const lines = (o: object) => `${JSON.stringify(o)}\n`;
  assert.equal(parseStream(lines({ type: 'result', session_id: 'u', is_error: false, duration_ms: 11270 })).result?.durationMs, 11270);
  assert.equal(parseStream(lines({ type: 'result', session_id: 'u', is_error: false })).result?.durationMs, undefined);
});

test('several results: the answer comes from the one with structured_output, the totals from the last', () => {
  // Live, 2026-12-02 (egon.works FR 0002): a review started a subagent in the background, sent
  // its status, and when the subagent ended Claude Code went on and sent two more results.
  const models = (out: number) => ({ 'claude-opus-5-5': { inputTokens: 10, outputTokens: out, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 2.92 } });
  const out = parseStream(
    lines(
      { type: 'result', session_id: 'u', subtype: 'success', is_error: false, duration_ms: 175_648, structured_output: { status: 'done' }, modelUsage: models(36_450), result: 'review done' },
      { type: 'result', session_id: 'u', subtype: 'success', is_error: false, duration_ms: 15_976, modelUsage: models(36_450), result: 'the background check finished' },
      { type: 'result', session_id: 'u', subtype: 'success', is_error: false, duration_ms: 4, modelUsage: models(36_450), result: '' },
    ),
  );
  assert.deepEqual(out.result?.structured, { status: 'done' });
  assert.equal(out.result?.isError, false);
  assert.equal(out.result?.text, 'review done');
  assert.equal(out.result?.costUsd, 2.92, 'cumulative: not added up');
  assert.equal(out.result?.durationMs, 175_648 + 15_976 + 4, 'per result: added up');
  // A later result that carries its own answer wins, as with one result.
  const later = parseStream(lines({ type: 'result', session_id: 'u', is_error: false, structured_output: { status: 'stop' } }, { type: 'result', session_id: 'u', is_error: false, structured_output: { status: 'done' } }));
  assert.deepEqual(later.result?.structured, { status: 'done' });
});

test('claudeArgs: a model that is no model name never reaches the command line', () => {
  const bad = { ...flags, model: '--dangerously-skip-permissions' };
  assert.throws(() => claudeArgs('/egon:build 0001', { kind: 'start', sessionId: 'u-1' }, bad), /'--dangerously-skip-permissions' is not a model name; no session starts with it/);
});

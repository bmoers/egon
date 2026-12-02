// The local page with real data, to look at in a browser. Not part of `npm test`; nothing
// reaches GitHub, no session starts.
//
//   node test/live/dashboard.ts <sandbox> [--lang de] [--port 4317] [--halt]
//
// <sandbox> is a main checkout egon has run in; its run state (.git/egon) is only read. A temp
// repository gets a copy of it and the sandbox's origin URL (for owner/name; no fetch). Then:
//
// - the question of FR 0003 as the build session asked it, open again from now on, with the
//   deadline of its frozen profile; FR 0003 is back in build, waiting for input;
// - FR 0005 as the sandbox left it (review, waiting for approval, PR);
// - FR 0002 set to Failed the way run.ts does it (`setFailed`), with the core's message for CI
//   without a result; the sandbox had no real Failed. Marked as such on the terminal;
// - the notices of events.jsonl again, with the line they had and the next step run.ts gives
//   for that event;
// - with --halt, a halt as post_merge leaves it;
// - the FR titles from the sandbox's FR files where the run state is older than the title.
//
// It prints the URL with the key and serves until Ctrl-C.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Notice, NoticeEvent } from '../../core/channels.ts';
import { questionId } from '../../core/channels.ts';
import { createContext } from '../../core/context.ts';
import { readFr } from '../../core/fr.ts';
import { loadConfig } from '../../core/config.ts';
import { MESSAGES } from '../../core/i18n.ts';
import { LocalChannel } from '../../core/local-channel.ts';
import { frStates } from '../../core/run.ts';
import { parseProfile } from '../../core/profile.ts';
import { locateRepo } from '../../core/repo.ts';
import { setHalt } from '../../core/runstate.ts';
import { readFrState, readProfileSnapshot, updateFrState } from '../../core/state.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { lang: { type: 'string', default: 'en' }, port: { type: 'string' }, halt: { type: 'boolean', default: false } },
});
const sandbox = positionals[0];
if (!sandbox || !existsSync(join(sandbox, '.git', 'egon'))) {
  console.error('usage: node test/live/dashboard.ts <sandbox with .git/egon> [--lang de] [--port 4317] [--halt]');
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), 'egon-dashboard-'));
const ctx0 = createContext(loadConfig(process.env, work));
await ctx0.git.out(['init', '-q', '-b', 'main'], { cwd: work });
const origin = await ctx0.git.out(['remote', 'get-url', 'origin'], { cwd: sandbox });
await ctx0.git.out(['remote', 'add', 'origin', origin.trim()], { cwd: work });
const repo = await locateRepo(ctx0, work);
cpSync(join(sandbox, '.git', 'egon'), repo.stateDir, { recursive: true, filter: (src) => !src.endsWith('.lock') && !src.includes('/isolated') });

// Run states from before reserve kept the title: take it from the FR files of the sandbox.
const ready = join(sandbox, 'docs', 'features', 'ready');
for (const id of existsSync(ready) ? frStates(repo).map((s) => s.id) : []) {
  const file = readdirSync(ready).find((name) => name.startsWith(`${id}-`));
  const fr = file ? readFr(`docs/features/ready/${file}`, readFileSync(join(ready, file)), 'docs/features').fr : undefined;
  if (fr && !readFrState(repo, id)?.title) updateFrState(repo, id, (s) => ({ ...s, title: fr.meta.title }));
}

const ctx = createContext(loadConfig(process.env, work));
const m = values.lang === 'de' ? MESSAGES.de : MESSAGES.en;
const now = ctx.now();
const local = new LocalChannel(ctx, repo, { notify: 'off', m, ...(values.port ? { port: Number(values.port) } : {}) });
const keyUrl = await local.start();

// FR 0003: its real question, open again.
const q3 = readFrState(repo, '0003')?.questions[0];
if (q3) {
  const hours = parseProfile(readProfileSnapshot(repo, '0003')?.toString('utf8') ?? '---\n---\n').limits.answerHours;
  const askedAt = new Date(now.getTime() - 22 * 60_000).toISOString();
  updateFrState(repo, '0003', (s) => ({ ...s, stage: 'build', status: 'waiting_input', pr: undefined, fixRound: 0 }));
  await local.ask({
    id: questionId('0003', q3.session, askedAt),
    refs: {},
    fr: '0003',
    stage: q3.stage,
    text: q3.text,
    context: q3.context,
    options: q3.options,
    askedAt,
    deadline: new Date(Date.parse(askedAt) + hours * 3600_000).toISOString(),
  });
}

// FR 0002: Failed the way setFailed in run.ts writes it, with the core's message for CI.
const s2 = readFrState(repo, '0002');
if (s2) {
  const sha = s2.finalized?.sha ?? s2.baseSha;
  updateFrState(repo, '0002', (s) => ({
    ...s,
    stage: 'deploy',
    status: 'failed',
    failure: { at: new Date(now.getTime() - 6 * 60_000).toISOString(), message: `CI on ${sha.slice(0, 7)} ended without a result (timeout); a person starts it again` },
  }));
  console.log('FR 0002: Failed is set by this script (no real Failed in the sandbox)');
}

if (values.halt) setHalt(repo, { fr: '0001', reason: 'post_merge failed: the deploy command ended with exit 1', at: new Date(now.getTime() - 3 * 60_000).toISOString() });

// The notices of the sandbox again, oldest first, so the newest ends on top.
const events = readFileSync(join(repo.stateDir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { event: string; fr?: string; detail?: string });
for (const ev of events.filter((e) => e.event.startsWith('notice:'))) {
  const event = ev.event.slice('notice:'.length) as NoticeEvent;
  const pr = ev.fr ? readFrState(repo, ev.fr)?.pr?.url : undefined;
  const next = event === 'waiting_approval' && pr ? m.afterApproval(pr, true) : event === 'merged' ? m.queueGoesOn : '';
  const notice: Notice = { event, ...(ev.fr ? { fr: ev.fr } : {}), line: ev.detail ?? '', next, ...(pr ? { link: pr } : {}) };
  await local.notify(notice);
}
if (s2) await local.notify({ event: 'failed', fr: '0002', line: readFrState(repo, '0002')?.failure?.message ?? '', next: m.fixThenResume('0002') });

console.log(`state copy: ${repo.stateDir}`);
console.log(`${m.localPage}: ${keyUrl}`);
process.on('SIGINT', () => void local.close().then(() => process.exit(0)));

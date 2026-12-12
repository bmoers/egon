// The headers a pull request brings to main (ci.yml, on pull requests): every commit, and the
// title, which a squash merge makes the commit on main. The type decides the release
// (.releaserc.json), so a wrong one makes a wrong release (Boris, 2026-12-02). The rules of the
// core's own commit check (core/checks/commits.ts), plus how egon writes them: a lower-case
// scope and subject, no period (CLAUDE.md, Commits). No length limit (Boris, 2026-12-12): it
// decided nothing for a release, a squash merge adds ` (#<n>)` anyway, and a pushed commit too
// long for it could only be cut by a force push.
//   node dev/commit-headers.ts <base sha> <head sha>       the title comes in PR_TITLE
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { hasSkipMarker, isConventionalHeader } from '../core/checks/commits.ts';

/** What is wrong with one header; empty when nothing is. */
export function headerProblems(header: string): string[] {
  // A merge of the base into the branch, made by git or GitHub.
  if (/^Merge /.test(header)) return hasSkipMarker(header) ? ['a CI skip marker'] : [];
  const problems: string[] = [];
  const scope = /^[a-z]+\(([^)]*)\)/.exec(header)?.[1];
  if (!isConventionalHeader(header) || (scope !== undefined && !/^[a-z0-9-]+$/.test(scope))) {
    problems.push('not type(scope): subject with a known type and a lower-case scope');
  }
  const colon = header.indexOf(': ');
  if (colon !== -1 && /^[A-Z]/.test(header.slice(colon + 2))) problems.push('the subject starts with a capital letter');
  if (header.endsWith('.')) problems.push('the subject ends with a period');
  if (hasSkipMarker(header)) problems.push('a CI skip marker');
  return problems;
}

/** A workflow command's message: GitHub reads %, CR and LF as its own (docs: workflow commands). */
function escape(text: string): string {
  return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

function main(): void {
  const [base, head] = process.argv.slice(2);
  if (!base || !head) {
    console.error('usage: node dev/commit-headers.ts <base sha> <head sha>');
    process.exit(2);
  }
  const log = execFileSync('git', ['log', '--format=%H%x00%B%x01', `${base}..${head}`], { encoding: 'utf8' });
  const found: string[] = [];
  let count = 0;
  for (const record of log.split('\x01')) {
    const [sha = '', message = ''] = record.trim().split('\0');
    if (sha === '') continue;
    count += 1;
    const header = message.split('\n')[0] ?? '';
    const problems = headerProblems(header);
    // A skip marker in the body or a trailer skips the run of main just the same.
    if (hasSkipMarker(message) && !problems.includes('a CI skip marker')) problems.push('a CI skip marker');
    for (const problem of problems) found.push(`${sha.slice(0, 7)} '${header}': ${problem}`);
  }
  const title = process.env['PR_TITLE'];
  if (title !== undefined) for (const problem of headerProblems(title)) found.push(`the title '${title}': ${problem}`);
  if (found.length > 0) {
    for (const line of found) console.log(`::error::${escape(line)}`);
    process.exit(1);
  }
  console.log(`commit headers: ${count} commit(s)${title === undefined ? '' : ' and the title'} follow Conventional Commits`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

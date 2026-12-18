// Scope (ADR-004 §2.6): changed paths ⊆ touches, read from the FR file on the base; plus the
// move of the FR from ready/ to done/, the lockfiles when the FR names a new dependency, and
// the FR file byte-identical to the base up to the appended `## Implementation notes`.
import type { Fr } from '../fr.ts';
import { frPathIn, SECTION } from '../fr.ts';
import type { Profile } from '../profile.ts';
import { specPathsOf } from '../specs.ts';
import { covers, isAgentConfig } from '../touches.ts';
import type { Change } from './range.ts';

export interface ScopeViolation {
  readonly path: string;
  readonly reason: string;
}

/** Where finalize moves the FR: same file name and area, folder done/. */
export function donePath(fr: Fr, profile: Profile): string {
  return frPathIn(fr, profile.paths.features, 'done');
}

/**
 * Why `file` is not `base` plus exactly one appended section `## <title>`: one blank line, the
 * heading, text below it, nothing after (ADR-003 §2.3). Undefined when it is.
 */
export function appendedSectionProblem(base: Buffer, file: Buffer, title: string, requireText: boolean): string | undefined {
  if (file.length < base.length || !file.subarray(0, base.length).equals(base)) {
    return `the FR text differs from ready/ on the base; only ## ${title} may be appended`;
  }
  const suffix = file.subarray(base.length).toString('utf8');
  if (suffix === '' && !requireText) return undefined;
  const separator = base.length === 0 || base[base.length - 1] === 0x0a ? '\n' : '\n\n';
  const heading = `${separator}## ${title}\n`;
  if (!suffix.startsWith(heading)) {
    return `only one blank line and a section '## ${title}' may be appended to the FR`;
  }
  const text = suffix.slice(heading.length);
  if (/^## /m.test(text)) return `nothing may follow '## ${title}'`;
  if (requireText && text.trim() === '') return `the section '## ${title}' needs at least one line of text`;
  return undefined;
}

/** The FR file in done/: the base file, optionally with `## Implementation notes` appended. */
export function frFileProblem(base: Buffer, done: Buffer): string | undefined {
  return appendedSectionProblem(base, done, SECTION.implementationNotes, false);
}

export function scopeViolations(
  changes: readonly Change[],
  fr: Fr,
  profile: Profile,
  /** The FR file in done/ at the end of the branch, if it is there. */
  doneBytes: Buffer | undefined,
  /**
   * Whether the FR file lies at its path on the branch's merge base. An FR built in conversation
   * from a draft of the person's checkout alone is on no branch (ADR-012 §2.2): it comes to done/
   * new instead of being moved.
   */
  frOnBase = true,
): ScopeViolation[] {
  const violations: ScopeViolation[] = [];
  const done = donePath(fr, profile);
  const features = `${profile.paths.features}/`;
  const status = new Map(changes.map((c) => [c.path, c.status]));
  // The specs the FR names and their index are the core's to write in finalize (ADR-011 §2.5).
  const specs = new Set(specPathsOf(fr, profile));

  for (const { path, status: kind } of changes) {
    if (path === fr.path) {
      if (kind !== 'D' || !status.has(done)) {
        violations.push({ path, reason: 'the FR file in ready/ is changed; only the core moves it to done/' });
      }
      continue;
    }
    if (path === done) {
      if (kind !== 'A' || (frOnBase && status.get(fr.path) !== 'D')) {
        violations.push({ path, reason: 'the FR appears in done/ without being moved from ready/' });
        continue;
      }
      const problem = doneBytes ? frFileProblem(fr.bytes, doneBytes) : 'cannot be read';
      if (problem) violations.push({ path, reason: problem });
      continue;
    }
    if (specs.has(path)) continue;
    if (fr.meta.touches.some((entry) => covers(entry, path))) continue;
    if (fr.meta.hasNewDependencies && profile.lockfiles.includes(path)) continue;
    if (isAgentConfig(path)) {
      violations.push({ path, reason: 'agent configuration, which only a human changes (stop condition 6)' });
    } else if (path.startsWith(features)) {
      violations.push({ path, reason: 'another FR file; FRs change only through their own move' });
    } else {
      violations.push({ path, reason: 'outside touches' });
    }
  }
  return violations;
}

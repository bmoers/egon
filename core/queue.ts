// Which FR may be taken next (ADR-002 §2.3): serial; only FRs in ready/ whose depends_on all
// lie in done/; an FR is reserved while it lies in ready/ and fr/<id> exists on origin. One that
// another instance reserved is neither in progress here nor to be taken (ADR-013 §2.5).
import { sameLogin } from './fr.ts';
import type { FrSet } from './store.ts';
import { overlap, visiblePath } from './touches.ts';

/** An FR reserved elsewhere whose `touches` overlap another FR's, with the entries (ADR-013 §2.6). */
export interface Overlap {
  readonly id: string;
  readonly entries: readonly string[];
}

export interface QueueView {
  /** FRs in ready/ with fr/<id> on origin, open here: started. While there is one, nothing else is taken. */
  readonly inProgress: readonly string[];
  /** fr/<id> on origin, open here, whose FR is not in ready/ (left over, e.g. after a failed finish). */
  readonly leftovers: readonly string[];
  /** fr/<id> on origin that is not open here, its FR in ready/ or not (ADR-013 §2.5). */
  readonly elsewhere: readonly string[];
  /** Valid FRs in ready/ that another person moved there and this instance leaves to them (ADR-013 §2.3). */
  readonly others: readonly { readonly id: string; readonly by: string }[];
  /** Could be taken, in ID order. */
  readonly eligible: readonly string[];
  /** Valid, but waiting for FRs in depends_on to reach done/. */
  readonly waiting: readonly { readonly id: string; readonly on: readonly string[] }[];
  /**
   * Valid and free, but waiting for FRs reserved elsewhere whose `touches` overlap its own
   * (ADR-013 §2.6). Not taken by a run; a person who names one takes it all the same.
   */
  readonly overlapping: readonly { readonly id: string; readonly with: readonly Overlap[] }[];
  /** In ready/, but not taken because of problems; reported, not blocked (ADR-003 §2.3). */
  readonly refused: readonly { readonly id: string; readonly path: string; readonly problems: readonly string[] }[];
}

/**
 * An entry for people to read, in a terminal and in notices: it is another person's text, and an
 * FR elsewhere is compared with its problems too. Every control character (C0, DEL, C1) and line
 * separator is written out as `\uXXXX`.
 */
function shown(entry: string): string {
  return visiblePath(entry).replace(/[\u0080-\u009f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * The FRs reserved elsewhere that lie in ready/ on the base and whose `touches` overlap `touches`,
 * in ID order. One that is not in ready/ there (built from draft/ elsewhere) cannot be compared
 * and holds nothing (ADR-013 §2.6).
 */
export function overlapsElsewhere(set: FrSet, elsewhere: ReadonlySet<string>, touches: readonly string[]): Overlap[] {
  const found: Overlap[] = [];
  for (const fr of set.frs) {
    if (fr.status !== 'ready' || !elsewhere.has(fr.id)) continue;
    const entries = overlap(touches, fr.meta.touches).map(shown);
    if (entries.length > 0) found.push({ id: fr.id, entries });
  }
  return found.sort((a, b) => a.id.localeCompare(b.id));
}

/** What a person hears who names an FR that overlaps one built elsewhere: it is taken all the same. */
export function overlapNote(id: string, overlaps: readonly Overlap[]): string {
  const theirs = overlaps.map((o) => `FR ${o.id}, built elsewhere, in ${o.entries.join(', ')}`).join(' and ');
  return `FR ${id} overlaps ${theirs}: you named it, so it is taken here all the same; the one merged second catches up with the base.`;
}

/**
 * `mine`: the login of the instance's person with `take: mine`; an FR whose `ready_by` is another
 * login is then left to that person. Without it every valid FR counts (`take: all`, or a person
 * who names the FR themselves).
 */
export function queueView(set: FrSet, reserved: ReadonlySet<string>, elsewhere: ReadonlySet<string> = new Set(), mine?: string): QueueView {
  const done = new Set(set.frs.filter((fr) => fr.status === 'done').map((fr) => fr.id));
  const ready = set.frs.filter((fr) => fr.status === 'ready');
  const readyIds = new Set(ready.map((fr) => fr.id));

  const inProgress: string[] = [];
  const eligible: string[] = [];
  const waiting: { id: string; on: string[] }[] = [];
  const refused: { id: string; path: string; problems: readonly string[] }[] = [];
  const others: { id: string; by: string }[] = [];
  const overlapping: { id: string; with: Overlap[] }[] = [];

  for (const fr of ready) {
    if (elsewhere.has(fr.id)) continue;
    if (reserved.has(fr.id)) {
      inProgress.push(fr.id);
      continue;
    }
    // Whose it is comes first: someone else's FR is theirs with its problems too, which their own
    // egon reports to them (ADR-013 §2.3).
    if (mine !== undefined && fr.meta.readyBy !== undefined && !sameLogin(fr.meta.readyBy, mine)) {
      others.push({ id: fr.id, by: fr.meta.readyBy });
      continue;
    }
    const problems = set.problems.get(fr.path);
    if (problems && problems.length > 0) {
      refused.push({ id: fr.id, path: fr.path, problems });
      continue;
    }
    const missing = fr.meta.dependsOn.filter((dep) => !done.has(dep));
    if (missing.length > 0) {
      waiting.push({ id: fr.id, on: missing });
      continue;
    }
    // Free, but an FR built elsewhere may change the same files: it waits for that one, and the
    // run takes another (ADR-013 §2.6).
    const theirs = overlapsElsewhere(set, elsewhere, fr.meta.touches);
    if (theirs.length > 0) overlapping.push({ id: fr.id, with: theirs });
    else eligible.push(fr.id);
  }
  const leftovers = [...reserved].filter((id) => !readyIds.has(id) && !elsewhere.has(id)).sort();
  return { inProgress, leftovers, elsewhere: [...elsewhere].sort(), others, eligible, waiting, overlapping, refused };
}

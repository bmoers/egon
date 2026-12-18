// Which FR may be taken next (ADR-002 §2.3): serial; only FRs in ready/ whose depends_on all
// lie in done/; an FR is reserved while it lies in ready/ and fr/<id> exists on origin. One that
// another instance reserved is neither in progress here nor to be taken (ADR-013 §2.5).
import { sameLogin } from './fr.ts';
import type { FrSet } from './store.ts';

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
  /** In ready/, but not taken because of problems; reported, not blocked (ADR-003 §2.3). */
  readonly refused: readonly { readonly id: string; readonly path: string; readonly problems: readonly string[] }[];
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
    if (missing.length > 0) waiting.push({ id: fr.id, on: missing });
    else eligible.push(fr.id);
  }
  const leftovers = [...reserved].filter((id) => !readyIds.has(id) && !elsewhere.has(id)).sort();
  return { inProgress, leftovers, elsewhere: [...elsewhere].sort(), others, eligible, waiting, refused };
}

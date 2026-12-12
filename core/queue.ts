// Which FR may be taken next (ADR-002 §2.3): serial; only FRs in ready/ whose depends_on all
// lie in done/; an FR is reserved while it lies in ready/ and fr/<id> exists on origin.
import type { FrSet } from './store.ts';

export interface QueueView {
  /** FRs in ready/ with fr/<id> on origin: started. While there is one, nothing else is taken. */
  readonly inProgress: readonly string[];
  /** fr/<id> on origin whose FR is not in ready/ (left over, e.g. after a failed finish). */
  readonly leftovers: readonly string[];
  /** Could be taken, in ID order. */
  readonly eligible: readonly string[];
  /** Valid, but waiting for FRs in depends_on to reach done/. */
  readonly waiting: readonly { readonly id: string; readonly on: readonly string[] }[];
  /** In ready/, but not taken because of problems; reported, not blocked (ADR-003 §2.3). */
  readonly refused: readonly { readonly id: string; readonly path: string; readonly problems: readonly string[] }[];
}

export function queueView(set: FrSet, reserved: ReadonlySet<string>): QueueView {
  const done = new Set(set.frs.filter((fr) => fr.status === 'done').map((fr) => fr.id));
  const ready = set.frs.filter((fr) => fr.status === 'ready');
  const readyIds = new Set(ready.map((fr) => fr.id));

  const inProgress: string[] = [];
  const eligible: string[] = [];
  const waiting: { id: string; on: string[] }[] = [];
  const refused: { id: string; path: string; problems: readonly string[] }[] = [];

  for (const fr of ready) {
    if (reserved.has(fr.id)) {
      inProgress.push(fr.id);
      continue;
    }
    const problems = set.problems.get(fr.path);
    // Building and reviewing with the design come with FR 0018 (ADR-007 §2.6): until then the
    // core takes no FR with screens, however right they are.
    if (fr.meta.design === 'true') {
      refused.push({ id: fr.id, path: fr.path, problems: [...(problems ?? []), `${fr.path}: an FR with design is built from FR 0018 of egon on (ADR-007 §2.6)`] });
      continue;
    }
    if (problems && problems.length > 0) {
      refused.push({ id: fr.id, path: fr.path, problems });
      continue;
    }
    const missing = fr.meta.dependsOn.filter((dep) => !done.has(dep));
    if (missing.length > 0) waiting.push({ id: fr.id, on: missing });
    else eligible.push(fr.id);
  }
  const leftovers = [...reserved].filter((id) => !readyIds.has(id)).sort();
  return { inProgress, leftovers, eligible, waiting, refused };
}

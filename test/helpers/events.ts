// Reads the run state's event log in tests.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventEntry } from '../../core/runstate.ts';
import type { Repo } from '../../core/repo.ts';

export function readEvents(repo: Repo): (EventEntry & { at: string })[] {
  const path = join(repo.stateDir, 'events.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as EventEntry & { at: string });
}

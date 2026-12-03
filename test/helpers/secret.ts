// A secret as a file, the way ADR-010 §2.3 wants it: mode 0600 in a folder with mode 0700.
import type { TestContext } from 'node:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './ctx.ts';

export function secretsDir(t: TestContext): string {
  const dir = join(tempDir(t), 'secrets');
  mkdirSync(dir);
  chmodSync(dir, 0o700);
  return dir;
}

export function secretFile(dir: string, name: string, text: string, mode = 0o600): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
}

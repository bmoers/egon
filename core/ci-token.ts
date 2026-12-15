// The CI's token on a base without protection (FR 0020, ADR-006 §2.1): which workflows on the
// base run a branch's code, and whether each job's token may write the repository's contents.
// Nothing at GitHub stops a push to an unprotected base, so a test a build session wrote could
// push past egon's gate with such a token. GitHub (docs, "Workflow syntax", `permissions`, read
// 2026-12-12): the token starts with the repository's default, then the workflow's
// `permissions`, then the job's; only a pull request from a fork gets read only, and egon's
// branches are in the repository itself.
import type { Ctx } from './context.ts';
import type { Repo } from './repo.ts';
import { readAtRef } from './repo.ts';
import { isMap, parseYaml, type YamlValue } from './yaml.ts';

/** What a job's token may do with the contents: write, not write, or the repository's default. */
export type ContentsToken = 'write' | 'read' | 'default';

export interface WorkflowToken {
  /** The file on the base, `.github/workflows/<name>`. */
  readonly file: string;
  /** Whether it runs a branch's code (R1); when not, its jobs do not count. */
  readonly runsBranchCode: boolean;
  readonly jobs: readonly { readonly name: string; readonly token: ContentsToken }[];
}

/** A workflow GitHub would run that egon could not read; named, never guessed at. */
export interface UnreadableWorkflow {
  readonly file: string;
  readonly problem: string;
}

/**
 * Events whose run takes the branch's code (GitHub docs, "Events that trigger workflows"): a pull
 * request's merge commit, a review or review comment on it, and a branch being created, which
 * egon's push of `fr/<id>` does. Other events run the default branch, a tag, or what a person
 * starts.
 */
const BRANCH_EVENTS = ['pull_request', 'pull_request_review', 'pull_request_review_comment', 'create'] as const;

/**
 * R1: whether a workflow's `on` runs a branch's code: one of BRANCH_EVENTS, or `push` unless it
 * is limited to the base (`branches` is exactly the base) or to tags (`tags` or `tags-ignore`
 * without `branches` or `branches-ignore`). `on` may be a string, a list or a map, and a filter a
 * string or a list.
 */
export function runsBranchCode(on: YamlValue | undefined, base: string): boolean {
  const events = typeof on === 'string' ? { [on]: '' } : Array.isArray(on) ? Object.fromEntries(on.filter((e) => typeof e === 'string').map((e) => [e, ''])) : isMap(on) ? on : {};
  if (BRANCH_EVENTS.some((e) => e in events)) return true;
  if (!('push' in events)) return false;
  const push = events['push'];
  if (!isMap(push)) return true;
  const raw = push['branches'];
  const branches = typeof raw === 'string' ? [raw] : raw;
  if (Array.isArray(branches) && branches.length > 0 && branches.every((b) => b === base)) return false;
  const tagsOnly = ('tags' in push || 'tags-ignore' in push) && !('branches' in push) && !('branches-ignore' in push);
  return !tagsOnly;
}

/** R2: what a `permissions` value says about contents; undefined when the key is absent. */
export function contentsOf(permissions: YamlValue | undefined): Exclude<ContentsToken, 'default'> | undefined {
  if (permissions === undefined) return undefined;
  if (permissions === 'write-all') return 'write';
  if (isMap(permissions) && permissions['contents'] === 'write') return 'write';
  // `read-all`, `{}`, or a map without `contents: write`: naming any permission sets the rest to
  // none, so contents is read or none.
  return 'read';
}

/** R2: each job's token, from its own `permissions`, else the workflow's, else the default. */
export function workflowToken(file: string, text: string, base: string): WorkflowToken {
  const doc = parseYaml(text, file);
  const top = isMap(doc) ? doc : {};
  const jobs = isMap(top['jobs']) ? top['jobs'] : {};
  const workflow = contentsOf(top['permissions']);
  return {
    file,
    runsBranchCode: runsBranchCode(top['on'], base),
    jobs: Object.entries(jobs).map(([name, job]) => ({
      name,
      token: (isMap(job) ? contentsOf(job['permissions']) : undefined) ?? workflow ?? 'default',
    })),
  };
}

/**
 * The workflows on `ref`: the `.yml` and `.yaml` files directly in `.github/workflows/`. Only a
 * folder that is not on `ref` means none; a ref that is missing, or a file git cannot give, is
 * named as unreadable, never taken as no workflow.
 */
export async function readWorkflows(ctx: Ctx, repo: Repo, ref: string, base: string): Promise<{ workflows: WorkflowToken[]; unreadable: UnreadableWorkflow[] }> {
  const workflows: WorkflowToken[] = [];
  const unreadable: UnreadableWorkflow[] = [];
  if (!(await ctx.git.ok(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: repo.main }))) {
    return { workflows, unreadable: [{ file: '.github/workflows/', problem: `${ref} is not in this checkout; git fetch, then egon doctor` }] };
  }
  if (!(await ctx.git.ok(['cat-file', '-e', `${ref}:.github/workflows`], { cwd: repo.main }))) return { workflows, unreadable };
  const listed = await ctx.git.out(['ls-tree', '-z', '--name-only', `${ref}:.github/workflows`], { cwd: repo.main });
  for (const name of listed.split('\0').filter((n) => /\.ya?ml$/.test(n)).sort()) {
    const file = `.github/workflows/${name}`;
    const bytes = await readAtRef(ctx, repo, ref, file);
    if (!bytes) {
      unreadable.push({ file, problem: `git returned no content for it on ${ref}` });
      continue;
    }
    try {
      workflows.push(workflowToken(file, bytes.toString('utf8'), base));
    } catch (error) {
      unreadable.push({ file, problem: (error as Error).message });
    }
  }
  return { workflows, unreadable };
}

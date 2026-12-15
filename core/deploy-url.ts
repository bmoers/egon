// Where a test system may be (ADR-003 §2.2, ADR-004 §2.2): `deploy_url` in the profile is a list
// of origins, and the core runs the remote `uat` only against a deployment whose URL has one of
// them. The URL comes out of a deploy step that code of the branch can steer; `uat` writes, and
// must never run against production or someone else's host.

const LABEL = /^[a-z0-9-]+$/;
const WILD = /^[a-z0-9*-]*\*[a-z0-9*-]*$/;

/**
 * Why a `deploy_url` entry is no origin egon takes, or undefined: `https` only, no path, query
 * or user; `*` stands for characters within one label, never a dot; a label of `*` alone needs
 * three fixed labels after it, one with a fixed part two (`https://*.example.com` would match
 * `https://www.example.com`, and `https://*.vercel.app` every host of a shared suffix).
 */
export function deployUrlProblem(entry: string): string | undefined {
  const m = /^https:\/\/([^/?#@:]+)(?::([0-9]{1,5}))?$/.exec(entry);
  if (!m) return entry.startsWith('https://') ? 'must be an origin: https://host, without a path, a query or a user' : 'must start with https://';
  // A URL's origin leaves the default port out, so an entry with it would match nothing.
  if (m[2] === '443') return 'must leave out the default port :443';
  const labels = (m[1] ?? '').split('.');
  const wild = labels.map((l, i) => (l.includes('*') ? i : -1)).filter((i) => i >= 0);
  for (const [i, label] of labels.entries()) {
    if (label !== label.toLowerCase()) return 'must be lower case';
    if (!(wild.includes(i) ? WILD : LABEL).test(label)) return `has a label that is not a host label: '${label}'`;
  }
  if (wild.length > 1) return 'may have * in one label only';
  const at = wild[0];
  if (at !== undefined) {
    const after = labels.length - at - 1;
    // A label without a letter or digit of its own (`*`, `**`, `*-`) matches what `*` alone does.
    const alone = !/[a-z0-9]/.test(labels[at] ?? '');
    const needed = alone ? 3 : 2;
    if (after < needed) return `needs ${needed} fixed labels after ${alone ? 'a label of * alone' : 'a label with *'}`;
  }
  return undefined;
}

/** The origin of a URL as egon compares it, or undefined when it is no https URL. */
function originOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.username === '' && u.password === '' ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `url` has an origin one of the profile's `deploy_url` entries allows. */
export function deployUrlAllowed(url: string, patterns: readonly string[]): boolean {
  const origin = originOf(url);
  if (!origin) return false;
  return patterns.some((p) => {
    const re = new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]*')}$`);
    return re.test(origin);
  });
}

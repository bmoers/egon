// The secrets of `uat` out of everything the core takes from it (ADR-004 §2.2): the log, a brief,
// a notice, the comment on the PR. Every value is replaced by `[<NAME>]`, exactly, at the one
// place where the core reads the output, as core/wrap/http.ts does for the Telegram token; no
// model summarizes or anonymizes test output. What this does not catch (a hash, a screenshot) is
// why only accounts of a test system with test data qualify.

/** The fewest characters of a form worth replacing: shorter ones would hit ordinary text. */
const MIN_FORM = 8;

const B64 = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '');
const URL_SAFE = (b64: string) => b64.replace(/\+/g, '-').replace(/\//g, '_');

/**
 * The stretches of base64 that only `value` decides, for each of the three offsets at which it
 * may start inside a longer text, such as `base64("user:" + value)` in a Basic auth header. The
 * characters at either end that also carry a bit of a neighbouring byte are left out.
 */
function base64Cores(value: Buffer): string[] {
  const cores: string[] = [];
  for (const k of [0, 1, 2]) {
    const encoded = B64(Buffer.concat([Buffer.alloc(k), value]));
    const start = [0, 2, 3][k] ?? 0;
    const total = k + value.length;
    const end = Math.floor(total / 3) * 4 + (total % 3);
    cores.push(encoded.slice(start, end));
  }
  return cores;
}

/** Every form a value may take in the output of `uat`: plain, URL-encoded, JSON- and HTML-escaped, base64. */
export function formsOf(value: string): string[] {
  const bytes = Buffer.from(value, 'utf8');
  const uri = encodeURIComponent(value);
  const lower = (s: string) => s.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
  const html = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const forms = [
    value,
    uri,
    lower(uri),
    uri.replace(/%20/g, '+'),
    lower(uri.replace(/%20/g, '+')),
    encodeURI(value),
    lower(encodeURI(value)),
    // Inside a JSON string, as a test runner or a log of requests prints it.
    JSON.stringify(value).slice(1, -1),
    html,
    B64(bytes),
    URL_SAFE(B64(bytes)),
  ];
  for (const core of base64Cores(bytes)) forms.push(core, URL_SAFE(core));
  return [...new Set(forms)].filter((f) => f.length >= MIN_FORM || f === value);
}

/** A function that replaces every value of `secrets` in a text by `[<NAME>]`. */
export function redactor(secrets: Readonly<Record<string, string>>): (text: string) => string {
  // The longest first: a value inside a longer form of another must not break it up.
  const pairs = Object.entries(secrets)
    .filter(([, value]) => value !== '')
    .flatMap(([name, value]) => formsOf(value).map((form) => ({ form, mark: `[${name}]` })))
    .sort((a, b) => b.form.length - a.form.length);
  return (text) => pairs.reduce((out, { form, mark }) => out.split(form).join(mark), text);
}

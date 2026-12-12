// The design of one FR as `egon render` leaves it on the base: the design system and the FR's
// screens, every image for each viewport and theme of the default profile, and both manifests.
import { imageName, renderManifest } from '../../core/design.ts';
import { DEFAULT_DESIGN } from '../../core/profile.ts';
import { REQUIREMENTS_BODY } from './fr.ts';

const CSS: Readonly<Record<string, string>> = { 'tokens.css': ':root{--fg:#111}', 'components.css': '@import url("tokens.css");' };

/** An FR body with the scenarios R1.1 and R1.2 and no spec; its screen shows R1.2. */
export const DESIGN_BODY = REQUIREMENTS_BODY.replace('Spec: slugs, new', 'Spec: none');

/** The files below docs/design for FR `id` with one screen, by their path in the repository. */
export function designFiles(id: string, screen = 'empty'): Record<string, string> {
  const d = 'docs/design';
  const preview = '<link rel="stylesheet" href="components.css">';
  const html = `<link rel="stylesheet" href="../../system/components.css"><p>${screen}</p>`;
  const css = Object.entries(CSS).map(([n, t]) => [`system/${n}`, Buffer.from(t)] as const);
  const files: Record<string, string> = {
    [`${d}/system/README.md`]: 'from a style guide\n',
    [`${d}/system/preview.html`]: preview,
    [`${d}/system/MANIFEST.json`]: renderManifest(new Map([['system/preview.html', Buffer.from(preview)], ...css])),
    [`${d}/screens/${id}/${screen}.html`]: html,
    [`${d}/screens/${id}/README.md`]: `| File | Scenario |\n| --- | --- |\n| ${screen}.html | R1.2 |\n`,
    [`${d}/screens/${id}/MANIFEST.json`]: renderManifest(new Map([[`screens/${id}/${screen}.html`, Buffer.from(html)], ...css])),
  };
  for (const [n, t] of Object.entries(CSS)) files[`${d}/system/${n}`] = t;
  for (const v of DEFAULT_DESIGN.viewports) {
    for (const theme of DEFAULT_DESIGN.themes) {
      files[`${d}/system/preview/${imageName('preview.html', v, theme)}`] = 'png';
      files[`${d}/screens/${id}/${imageName(`${screen}.html`, v, theme)}`] = 'png';
    }
  }
  return files;
}

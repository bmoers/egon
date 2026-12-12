// egon render system | <id>: the images of the design system, or of an FR's screens, rendered
// from their HTML with the project's Playwright, and the manifest (core/render.ts, ADR-007 §2.1).
// For a person and /egon:design; refused in a session the core started, like every writing
// command. It takes no run lock: it touches no run state.
import { frIdArg, parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT, Refused } from '../errors.ts';
import { loadBaseProfile, locateRepo } from '../repo.ts';
import { projectChromium, render as renderDesign } from '../render.ts';

export const render: Command = {
  name: 'render',
  usage: 'render system|<id>',
  summary: "render the design system's preview, or an FR's screens, into images with the project's Playwright, without a network, and write the manifest",
  writes: true,
  async run(ctx, args) {
    const what = parse('render', args, {}, { min: 1, max: 1 }).positionals[0] ?? '';
    const target = what === 'system' ? ({ kind: 'system' } as const) : ({ kind: 'screens', id: frIdArg(what) } as const);
    const repo = await locateRepo(ctx);
    const { profile } = await loadBaseProfile(ctx, repo);
    if (profile.paths.design === 'off') throw new Refused('the profile has paths.design: off, so this project keeps no design');
    // Where the person is: a worktree of theirs renders into itself, as validate reads it there.
    const { chromium } = projectChromium(repo.top);
    const result = await renderDesign(chromium, repo.top, profile.paths.design, profile.design, target);
    for (const line of result.lines) ctx.out.print(line);
    return result.refused.length > 0 ? EXIT.refused : EXIT.ok;
  },
};

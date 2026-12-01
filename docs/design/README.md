egon is a Claude Code plugin that turns feature-request files into reviewed, merged code. It merges into people's main branch, so the brand has two jobs at once: playful 1980s neon, and a precise machine you can trust. This system splits those jobs into two registers that share one set of tokens.

## Principles

1. **Two registers, one set of tokens.** *Show* is the website egon.works: glow, sunset, grid, the illustration. *Work* is the local dashboard: dark, calm, readable for hours. Both use the same colours, type and spacing; only the amount of neon differs.
2. **Neon means something.** On the dashboard, saturated colour appears only for a status, for focus, and for the one thing that needs a person now. If everything glows, nothing does.
3. **The person comes first.** `waiting_input` and `waiting_approval` are the loudest things on any work surface: the only solid colour fills, the only 2px outlines, the only glow.
4. **Magenta is the brand, never a state.** `brand` carries no status and no action. Failed is `status-failed`, a warm red far from magenta.
5. **Never colour alone.** Every status has a label and its own icon shape. The system must work in greyscale.
6. **Plain technology.** The dashboard is HTML and one stylesheet under `default-src 'self'`. No script is required, no inline style, no data URI.

## When neon is allowed

| | Show (website) | Work (dashboard) |
|---|---|---|
| Glow | `glow-magenta`, `glow-cyan`, `glow-orange` in the hero and on one element per section | only `glow-attention`, on an open `waiting_input` question card |
| Gradients | `gradient-sunset` (the sun), `gradient-horizon` | only the 1px `gradient-horizon` rule under the header |
| Display face | hero, section headlines, docs h1 | only the wordmark and the 404 numeral |
| Illustration | hero, social cards | never |
| Motion | grid floor drift, hover transitions | only the pulse of the running icon |
| Magenta | wordmark, headline highlight, conductor tile | only ".works" in the lockup, if shown |

Docs pages belong to Show but behave like Work: no glow, no motion, one display headline.

## Don'ts

- Don't put glow (`text-shadow` or `box-shadow`) on body text, anywhere.
- Don't use magenta for errors, buttons, links or badges.
- Don't use a solid fill badge for anything but the two waiting statuses.
- Don't show a status without its label and icon.
- Don't use arrow or check characters in text. The fonts are subset; use the `chevron` and `check` icons.
- Don't set long text in Tilt Neon, and never below 24px.
- Don't add a second accent. Actions are cyan (`accent`), reading links are `link`.
- Don't animate anything on the dashboard except the running icon. `prefers-reduced-motion` turns that off too.
- Don't recolour or outline the mark, and don't use the illustration below 240px.

## Colour

Use semantic tokens in components; primitives (`ink-*`, `magenta-*`, `cyan-*` ...) only inside token definitions and in brand artwork. The first theme is `dark` and is the default; `light` follows `prefers-color-scheme` and can be forced with `data-theme` on the root element.

- Grounds: `bg` for the page, `surface` for cards and the header, `surface-raised` for inputs and choice rows, `surface-sunken` for preformatted text.
- Text: `text` and `text-muted` are legible on all four grounds. There is no third, paler text colour; use size and weight instead.
- Borders: `border` is decoration. Anything a person has to find (inputs, radios, secondary buttons) uses `border-strong`.
- Action: `accent` with `on-accent`. Focus is a solid 2px `focus` ring with a 2px offset, on every interactive element.
- Status: set one tone class (`tone-running`, `tone-waiting-input`, `tone-waiting-approval`, `tone-blocked`, `tone-failed`, `tone-complete`, `tone-neutral`). It provides `--tone` (text, icon, outline) and `--tone-bg` (tint). Text on the solid waiting fills is `on-status-fill`.
- The neutrals lean violet on purpose, toward the night sky of the illustration.

| Status | Token | Hue | Icon |
|---|---|---|---|
| running | `status-running` | cyan | arc with hand |
| waiting_input | `status-waiting-input` | orange, solid | question mark |
| waiting_approval | `status-waiting-approval` | yellow, solid | person |
| blocked, halted | `status-blocked` | violet | slashed circle, octagon |
| failed, expired | `status-failed` | vermilion red | crossed circle, clock |
| complete, done, merged | `status-complete` | green | checked circle, merge |
| idle, draft, ready, stopped, info | `status-neutral` | grey-violet | pause, pencil, dot, square, i |

## Type

- `display` is Tilt Neon: a monoline that looks like bent neon tube and stays legible. Wordmark and website headlines only (`display-hero`, `display-section`, `display-wordmark`).
- `sans` is IBM Plex Sans for all UI and reading text. Its figures are tabular by default; the stylesheet also sets `font-variant-numeric: tabular-nums`. Use `text-body` (15/24) on the dashboard and `text-prose` (17/28) in docs.
- `mono` is IBM Plex Mono for FR ids, commit SHAs, commands, logs and context (`mono-body`, `mono-strong`).
- Uppercase with `0.04em` tracking only in badges and small labels (`text-label`).
- All three are under the SIL Open Font License and self-hosted as Latin subsets including ä ö ü ß. Six files, 120 KB together.

## Space, shape, depth

- Spacing is a 4px scale. Cards pad with `space-4` (`space-5` from 640px); cards are `space-4` apart, sections `space-8`.
- Radii: `radius-sm` badges and inline code, `radius-md` controls, `radius-lg` cards, `radius-xl` website panels only.
- Borders do the separating. `elevation-1` is barely visible; `elevation-2` is for the website.
- Status meaning is carried by outline, tint and icon. Do not mark cards with a coloured stripe on one side.

## Motion

- `duration-fast` for colour changes on hover and focus, `duration-base` for the disclosure chevron and website reveals, `duration-pulse` for the running icon.
- Under `prefers-reduced-motion: reduce` all three become `0ms` and all animations are removed.

## Words

- English and German. Write the German string first when sizing a component; it is usually the longer one ("Wartet auf Freigabe", "Zusammenführung freigeben").
- Sentence case. Buttons start with a verb and say what happens: "Send answer", "Approve merge".
- A failure always names the next step for the person. Label it "Next step".
- Deadlines give the absolute time first, then the relative one: "Answer before 16:40 (in 38 min)".
- Write `FR-0042`, `a3f9c1e`, `main` and commands in mono. Write "egon" in lower case, also at the start of a sentence; the domain is "egon.works".
- The name of the site and the lockup is always "egon.works", with a dot. Never write "egon-works".
- No exclamation marks, no emoji.

## Iconography

One set, drawn for this system: 16px grid, 1.5px stroke, round caps, `currentColor`. See the Icons component for all names and `dashboard/icons.svg` for the sprite. Inline SVG with presentation attributes only, so the icons pass the Content Security Policy.

## Files

- `components/bundle.css` is the dashboard stylesheet (ship it as `egon.css`). It contains the tokens as CSS custom properties in a cascade layer, then the components.
- `website/site.css` adds the website on top of it.
- `tokens.json` is the source the pages of this system read; `tokens.dtcg.json` holds the same values in the W3C Design Tokens format.
- `dashboard/icons.svg` is the icon sprite.
- The specimen copy (commands, `egon.toml`, the stop conditions on the landing page) illustrates the layout. Check it against the product before publishing.

# Shipping the dashboard

How the dashboard meets its constraints, and what to copy into the plugin.

## Files to serve

| Path on 127.0.0.1 | Source in this system | Size |
|---|---|---|
| `/egon.css` | `components/bundle.css` with the `@font-face` block below put first | 22.7 KB |
| `/fonts/*.woff2` | `fonts/` (6 files) | 120.4 KB |
| `/favicon.svg`, `/favicon-32.png` | Logos: `egon-favicon.svg`, `favicon-32.png` | under 2 KB |
| `/favicon-notify.svg`, `/favicon-notify-32.png` | Logos: `egon-favicon-notify.svg`, `favicon-notify-32.png` | under 2 KB |
| `/icons.svg` (optional) | `dashboard/icons.svg` | 4 KB |

Budgets: CSS under 30 KB, fonts under 200 KB. Both hold with room to spare.

## The @font-face block

Put this at the top of `egon.css`. In this design system the same faces come from `tokens.json`, so `bundle.css` leaves them out.

```css
@font-face{font-family:"Tilt Neon";src:url(fonts/TiltNeon-Regular.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"IBM Plex Sans";src:url(fonts/IBMPlexSans-400.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"IBM Plex Sans";src:url(fonts/IBMPlexSans-500.woff2) format("woff2");font-weight:500;font-display:swap}
@font-face{font-family:"IBM Plex Sans";src:url(fonts/IBMPlexSans-600.woff2) format("woff2");font-weight:600;font-display:swap}
@font-face{font-family:"IBM Plex Mono";src:url(fonts/IBMPlexMono-400.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"IBM Plex Mono";src:url(fonts/IBMPlexMono-500.woff2) format("woff2");font-weight:500;font-display:swap}
```

Tilt Neon is only used by the wordmark and the 404 numeral. To save 20 KB, leave it out and link `egon-wordmark.svg` instead.

## Content Security Policy: `default-src 'self'`

- One external stylesheet. No `<style>`, no `style` attribute, no inline script, no `data:` URI anywhere in the component markup.
- Icons and the mark are inline SVG with presentation attributes (`fill`, `stroke`, `stroke-width`). The policy allows that; it would block a `style` attribute.
- State lives in classes and native elements: `<details>` for the context, radios for choices, `method="post"` forms. Everything works without JavaScript.
- A script may enhance (refresh the page, update the title count, swap the favicon) and must be a same-origin file.

## Head of every dashboard page

```html
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>(2) egon · invoice-api</title>
<link rel="stylesheet" href="/egon.css">
<link rel="icon" href="/favicon-notify.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-notify-32.png" sizes="32x32" type="image/png">
```

With no open questions the title has no count and the icons are `favicon.svg` and `favicon-32.png`.

## Themes

Dark is the default. The stylesheet switches to light under `prefers-color-scheme: light`. To force one, set `data-theme="dark"` or `data-theme="light"` on `<html>`; an attribute is not an inline style and passes the policy.

## Accessibility checks that are built in

- Text pairs hold 4.5:1, control borders and the focus ring 3:1, in both themes. See Contrast pairs.
- Focus is visible on every link, button, input, summary and choice row.
- `prefers-reduced-motion: reduce` removes the pulse and all transitions.
- The scrolling `<pre>` blocks have `tabindex="0"`.
- `lang` on `<html>` (or on a card) lets the browser hyphenate German correctly.

## Fonts and licences

Tilt Neon (The Tilt Project Authors) and IBM Plex Sans and Mono (IBM Corp.) are licensed under the SIL Open Font License 1.1. The files are the Latin subsets from Fontsource, unchanged. Ship the licence text with the plugin.

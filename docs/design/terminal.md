# Terminal colours

The palette mapped to the 16 ANSI colours, for egon's CLI output and for terminal blocks in the docs.

| # | ANSI name | Token | Hex |
|---|---|---|---|
| 0 | black | `ink-900` | #130e21 |
| 1 | red | `red-400` | #ff6352 |
| 2 | green | `green-300` | #4ee39b |
| 3 | yellow | `orange-400` | #ff9d1f |
| 4 | blue | `violet-500` | #8b5cf6 |
| 5 | magenta | `magenta-400` | #ff4fd4 |
| 6 | cyan | `cyan-400` | #22d6f5 |
| 7 | white | `ink-200` | #d3cde6 |
| 8 | bright black | `ink-400` | #9087b5 |
| 9 | bright red | `red-300` | #ff8a7a |
| 10 | bright green | `green-300` | #4ee39b |
| 11 | bright yellow | `yellow-300` | #ffe066 |
| 12 | bright blue | `violet-300` | #c4adff |
| 13 | bright magenta | `magenta-300` | #ff7ae0 |
| 14 | bright cyan | `cyan-300` | #67e8ff |
| 15 | bright white | `ink-50` | #f5f3fa |

Background `ink-975` #07050d, foreground `ink-200`, cursor `cyan-300`, selection `ink-700`.

## What the CLI prints in which colour

| Output | ANSI colour | Also |
|---|---|---|
| `egon` prefix, running | cyan (6) | |
| question, waiting_input | yellow (3) | bold |
| waiting_approval | bright yellow (11) | bold |
| blocked, halted | blue (4) | |
| failed | red (1) | |
| merged, complete | green (2) | |
| timestamps, secondary text | bright black (8) | |
| prompt marker | magenta (5) | brand only, never a status |

- Emit the ANSI indices, not 24-bit colours: the terminal belongs to the person and may be light. The hex values above are for the docs and for a terminal theme.
- Every status line starts with the status word, so the output reads without colour. Respect `NO_COLOR` and non-TTY output.

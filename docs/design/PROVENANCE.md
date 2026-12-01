# Provenance of the design system

State of the copy in this folder and in `assets/dashboard/`. An update is a deliberate diff:
fetch the files again, update the checksums here, reassemble `assets/dashboard/egon.css` (the
test `egon.css is the font block plus docs/design/bundle.css` checks it).

| Field   | Value                                                                    |
| ------- | ------------------------------------------------------------------------ |
| Source  | https://claude.ai/artifact/GzB2sRr1VMLgKvAepaz7ny (type "Design System") |
| Version | `1796156031-aa25`                                                        |
| Fetched | 2026-12-01, with the Artifact tool (`read` with `path`)                  |
| By      | Claude Opus 5.5 for Boris                                                |

The version asked for was `1796155137-45c1`; `read` returns only the current version. According
to `lastChange`, the change in between concerns only the illustration and the previews, not the
dashboard.

## Files

| Here                            | In the source                          | sha256                                                             |
| ------------------------------- | -------------------------------------- | ------------------------------------------------------------------ |
| `README.md`                     | `project/README.md`                    | `0cbd05d0236cbd6f727b55fbc1b43f57db1be5dcb96b986add1a0c5895c5f912` |
| `shipping.md`                   | `project/shipping.md`                  | `8460ea0ae10d3b22349dd498d8609ab39a8cb914be3737cc8e7eecf50856d820` |
| `contrast.md`                   | `project/contrast.md`                  | `7fefd6ccaca4ed88d5ddb238d622a84fd4b141a302e850f009f65eace9543b61` |
| `terminal.md`                   | `project/terminal.md`                  | `672b79ba3ce4d6054a5eecc99b3479388cbf1e50709ae36f6ea6a093f9d5fa5e` |
| `tokens.json`                   | `project/tokens.json`                  | `c665cba0ce89dd179994049a6cb95551a28576dfd9ca44a358bccfb81e47f3af` |
| `tokens.dtcg.json`              | `project/tokens.dtcg.json`             | `829d065c4c0a5678fb7d98bf33f8d19ef46b3bfd6feb40c5a138a9f9a571d08b` |
| `bundle.css`                    | `project/components/bundle.css`        | `eb0a8f0fdbf596a4445e6a541b651ffe1151e57b2ecd6433942981b6260b882c` |
| `icons.svg`                     | `project/dashboard/icons.svg`          | `15dace63a35e93621f21d9629872db4eb6bd42d52cb6f771ee0ff070281ad385` |
| `logos/egon-favicon.svg`        | Asset Logos `egon-favicon.svg`         | `fb2ee6722a3e7efe18d4467e09c1e71f3813420b17e90ba14e0c168f6d3dff02` |
| `logos/egon-favicon-notify.svg` | Asset Logos `egon-favicon-notify.svg`  | `a711a5e457b3618607b437979d4ba439dffe681d44c6d95df237374ce0b5db8e` |
| `logos/favicon-32.png`          | Asset Logos `favicon-32.png`           | `080a359b3077d33378a5a7f3c5900d2c4945225f124ee72ffda89300f79394ae` |
| `logos/favicon-notify-32.png`   | Asset Logos `favicon-notify-32.png`    | `434d9ad497b07db3d553c89353dc0756b0528e7330b8b7d6cd88800347572f63` |
| `licenses/OFL-IBMPlexMono.txt`  | `project/licenses/OFL-IBMPlexMono.txt` | `23b0a9d0c6d3f140a0b77e483c5cfa6bba574325ef5cb189ed9f2fec4884533f` |
| `licenses/OFL-IBMPlexSans.txt`  | `project/licenses/OFL-IBMPlexSans.txt` | `d0283623ef57e722fd0eb688a8041589670c608ab780cd3612d06ba6f153d3fd` |
| `licenses/OFL-TiltNeon.txt`     | `project/licenses/OFL-TiltNeon.txt`    | `e38b8c56c020b602948344ddaf4a16a8c582980599effa200cfffe24b1c40bc3` |

The fonts are only in the plugin (`assets/dashboard/fonts/`, with the three license texts):

| File                     | sha256                                                             |
| ------------------------ | ------------------------------------------------------------------ |
| `IBMPlexMono-400.woff2`  | `08949f728dc52d528e69b1667d15c89a5686a4ee9a296ff90983985f99c380f7` |
| `IBMPlexMono-500.woff2`  | `01d285447409c8a588692162439a038b8cbd7871309ee20267b0d2d91c6e8e22` |
| `IBMPlexSans-400.woff2`  | `3b646991d30055a93a4ecc499713d4347953a74a947ecab435ab72070cbdab0e` |
| `IBMPlexSans-500.woff2`  | `0717336fb31fcdcde4b8deb3675bb4a0f7f6d484864afcd6751ac29975962203` |
| `IBMPlexSans-600.woff2`  | `8960851d691c054ed38e259bdcf1a6190d157b4203ed5bb32c632a863fb8ec2f` |
| `TiltNeon-Regular.woff2` | `538a8fd6d7568ebeef52bbdd04b4352844f26d51974a80ae6ed8f8a25fbdd402` |

## In the plugin

`assets/dashboard/` holds what the channel `local` serves (`shipping.md`):

- `egon.css`: the `@font-face` block from `shipping.md`, then `bundle.css` unchanged (23.2 KB).
- `fonts/`: six Latin subsets, 120.4 KB, SIL Open Font License 1.1.
- `favicon.svg`, `favicon-32.png`, `favicon-notify.svg`, `favicon-notify-32.png`, `icons.svg`.
- `mark.svg`: the head as inline SVG from `components/Header/preview.html`, for the wordmark.
- `app.js`: egon's own code, not from the design system.

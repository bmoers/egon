# Vendored dependencies

A plugin has no install step, so the core's one runtime dependency ships in the repository
(ADR-002 §4).

| Package | Version | License | Source                                             | Kept                               |
| ------- | ------- | ------- | -------------------------------------------------- | ---------------------------------- |
| `yaml`  | 2.9.1   | ISC     | `https://registry.npmjs.org/yaml/-/yaml-2.9.1.tgz` | `dist/`, `LICENSE`, `package.json` |

Checksums of the tarball, as published in the npm registry and checked on 01.12.2026:

- sha1 `c16233fb31944e705cfefaff38795587f57588ce`
- sha512 `3NxN8+78OdzbT7C/WjGsyfPAtJaN3FNDsWxv7Y7mcDsT/oOmgW8BpyQQFFBnvZE3j9Y2Sdz1ULFLezL7Eb2yFw==`

`package.json` must stay: it declares `"type": "commonjs"`, without which Node would load
`dist/*.js` as ES modules under the plugin's own `"type": "module"`.

To update: `npm pack yaml@<version>`, compare both checksums with `npm view yaml@<version>
dist.shasum dist.integrity`, replace the three kept entries, update this table, run
`npm test` and `npm run typecheck` (once before: `npm run typecheck:install`).

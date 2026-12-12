# Viewer bundle sizes

Measured 2026-12-12 with a fresh `npm run build` (Vite 8.3.8), then `npm run size`
(`scripts/size-report.mjs`). Gzip is level 9; 1 kB = 1024 bytes.

| Page | Entry chunk | Entry raw | Entry gzip | Initial load (files) | Initial raw | Initial gzip |
|---|---|---|---|---|---|---|
| map.html | `main-*.js` | 712.9 kB | 225.8 kB | 8 | 1001.1 kB | 325.1 kB |
| 3d.html | `three-*.js` | 1858.7 kB | 550.4 kB | 7 | 2138.2 kB | 647.4 kB |

Initial load = the HTML, its entry script, module preloads, stylesheets and their static imports.
Chunks loaded later (geotiff decoders, the photo viewer, the 3D decoders in `decoders/`) are listed by
the script but not counted.

Largest other files: `index.module-*.js` 618.5 kB (157.7 kB gzip, loaded on demand),
`decoders/draco/draco_decoder.js` 500.5 kB (104.7 kB), `compare-*.js` 237.5 kB (82.6 kB, shared by both pages).

## Budgets

Set about 15% above the numbers above, at the top of `scripts/size-report.mjs`:

| Page | Entry raw | Entry gzip | Initial raw | Initial gzip |
|---|---|---|---|---|
| map.html | 820 kB | 260 kB | 1150 kB | 375 kB |
| 3d.html | 2140 kB | 635 kB | 2460 kB | 745 kB |

`npm run size` exits 1 when one is exceeded. Raise a budget on purpose, and update this file.

# Third-party notices

SiteFlyte's own code is licensed under the GNU Affero General Public License v3.0 only
(`LICENSE`). It is built on the work below. Each project keeps its own license and
copyright; the license names are as each project states them. The exact version of every
package, including the ones these pull in, is in the lockfiles (`app/pnpm-lock.yaml`,
`viewer/package-lock.json`, `converter/worker/package-lock.json`), and each package's full
license text ships inside the package (`node_modules/<name>/LICENSE` after an install).

Nothing here is a statement about the name "SiteFlyte" or its logo, which are not covered by
the code license.

## The app (`app/`)

| Package | License |
|---|---|
| React, React DOM | MIT |
| TanStack Start, TanStack Router | MIT |
| Astryx (`@astryxdesign/core`, `@astryxdesign/theme-neutral`) | MIT |
| Base UI (`@base-ui/react`) | MIT |
| Tailwind CSS, tw-animate-css | MIT |
| Drizzle ORM | Apache-2.0 |
| class-variance-authority | Apache-2.0 |
| cn | MIT |
| Leaflet | BSD-2-Clause |
| Lucide (`lucide-react`) | ISC |
| PDF.js (`pdfjs-dist`), with the decoders, color profile and character maps it ships (license files beside them in `wasm`, `iccs` and `cmaps`) | Apache-2.0; decoders BSD and MIT; color profile CC0-1.0; character maps BSD-3-Clause |
| Sonner | MIT |
| Zod | MIT |

Some of the app's interface components in `app/src/client/components/ui` are adapted from
shadcn/ui (MIT).

**Font.** The app's pages use Figtree, which comes with the Astryx neutral theme. Copyright
2022 The Figtree Project Authors (https://github.com/erikdkennedy/figtree), licensed under
the SIL Open Font License, Version 1.1. The license text is in
`app/node_modules/@astryxdesign/theme-neutral/fonts/figtree.LICENSE.txt`.

## The viewer (`viewer/`)

| Package | License |
|---|---|
| OpenLayers (`ol`) | BSD-2-Clause |
| Giro3D (`@giro3d/giro3d`) | MIT |
| three.js | MIT |
| 3DTilesRendererJS (`3d-tiles-renderer`) | Apache-2.0 |
| Photo Sphere Viewer (`@photo-sphere-viewer/*`) | MIT |
| geotiff.js | MIT |
| proj4js | MIT |
| Delaunator | ISC |
| copc.js | MIT |

Packages these bring into the built viewer that are not plain MIT: pako (MIT and Zlib),
zstddec (MIT and BSD-3-Clause), pbf (BSD-3-Clause), lerc (Apache-2.0), web-worker
(Apache-2.0), robust-predicates (Unlicense), xml-utils (CC0-1.0), earcut and quickselect
(ISC).

**Decoders shipped with the viewer.** `viewer/vite.config.js` copies these files out of
the packages above so a browser loads them from the copy it opened, not from a public CDN:

| Files | From | License |
|---|---|---|
| `decoders/laz-perf/laz-perf.wasm` | laz-perf (Hobu, Inc.) | Apache-2.0 |
| `decoders/draco/*` | Draco (Google), as distributed with three.js | Apache-2.0 |
| `decoders/basis/*` | Basis Universal (Binomial LLC), as distributed with three.js | Apache-2.0 |

## The converter Worker (`converter/worker/`)

It has no run-time packages of its own. Its build and test tools (Wrangler, TypeScript,
Vitest, the Cloudflare Workers types) are not part of a deployed copy.

## Inside the converter's container image (`converter/container/`)

The image is built by `converter/container/Dockerfile`. SiteFlyte's Python code in it runs
these as separate programs:

| Software | Version | What it does here | License |
|---|---|---|---|
| Miniforge base image (`condaforge/miniforge3`) | pinned by digest | conda and the base system | BSD-3-Clause; the Ubuntu base under its own licenses |
| Python | 3.12 | runs the converter | PSF-2.0 |
| GDAL | 3.12.3 | orthomosaic and elevation conversion | MIT |
| PROJ | as GDAL requires | coordinate systems | MIT |
| PDAL | 2.10.0 | reads point cloud headers | BSD-3-Clause |
| untwine | 1.5.1 | builds the web point cloud (COPC) | GPL-3.0 |
| Obj2Tiles | 1.9.0 | turns a textured mesh into 3D Tiles | AGPL-3.0 |
| .NET runtime (inside the Obj2Tiles download) | as shipped | runs Obj2Tiles | MIT |
| ICU (`libicu`) | Ubuntu package | needed by .NET | Unicode License |
| curl, unzip | Ubuntu packages | used once, while the image is built | curl license; Info-ZIP license |

GDAL, PDAL and untwine are installed from conda-forge, which brings in many more libraries
(GEOS, libtiff, libgeotiff, laz-perf, zstd and others), each under its own license. For the
full list in a built image, run:

```sh
docker run --rm <image> conda list -n geo
```

Obj2Tiles is downloaded from its own release page while the image is built and is checked
against a fixed SHA-256. Its source: https://github.com/OpenDroneMap/Obj2Tiles

## Map data and services

These are services a running copy talks to, not code in this repository. Their terms apply
to whoever runs the copy.

- **OpenStreetMap.** The sites map uses tiles from `tile.openstreetmap.org`. Map data is
  © OpenStreetMap contributors, under the Open Database License
  (https://www.openstreetmap.org/copyright). The tile servers have a usage policy
  (https://operations.osmfoundation.org/policies/tiles/); a busy copy should use its own
  tile provider.
- **Esri basemaps.** Offered only when the copy sets its own `ESRI_KEY`. Use is under your
  own agreement with Esri.
- **USGS The National Map.** United States basemaps from `basemap.nationalmap.gov`, a
  public service of the U.S. Geological Survey.

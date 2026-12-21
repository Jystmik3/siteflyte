# DXF drawings and project coordinates: design

Date: 2026-12-21. Linear: WET-31 (this is its first part). Approach A, chosen by Michael.

## Why

Engineers hand pilots CAD drawings (DXF) of the site: civil plans, site plans, utilities. Today SiteFlyte only takes plans as PDF, PNG or JPG, placed by hand (drag, scale, rotate). Every DXF so far went through Claude on Michael's desktop (`~\.claude\skills\civil-plans-to-grid`), then into a site by hand.

The hard part is not reading the file; it is where the drawing belongs. Drawings arrive in:

- **Ground coordinates:** state plane times about 1.0003 from 0,0 (Denver engineers; Holly Hills, ES50). Lands about 850 to 1,000 ft east and 450 to 560 ft north of the site.
- **Modified state plane:** scaled about some base point, shifted, or truncated, often with the parameters not stated.
- **Local assumed grids, usually 5000,5000:** the norm Michael sees. No factor fixes these.

New pilots know nothing about grid, ground, scale factors or localization. They cannot be asked for a factor or a coordinate system. Pilots like Rami (Michigan) will meet all of the above.

How the points usually arrive (Michael, 2026-12-21): the surveyor sends a **CSV of their control points** and a **PDF showing where they are**. Michael shoots those points with his own equipment, which gives a second CSV in state plane. Matching the two lists is where he finds out whether the surveyor's coordinates are state plane or a modified state plane.

Michael's own practice, which this design follows: he takes the surveyed points he is given, shoots them with RTK in state plane, processes the flight in state plane, and leaves the flight there. Localizing the flight instead makes the base map shift so nothing lines up with reality.

## The idea

The flight, the map and SiteFlyte stay in the site's coordinate system (state plane grid, set by the first flight). The **drawing** is moved onto it, by fitting a shift, rotation and scale from **pairs of points**: the same physical point in the drawing's coordinates and in the site's. With three or more pairs, the leftover error at each point shows whether the fit is good and which point is bad. This one method handles ground, modified state plane with unknown parameters, and local grids alike, and the pilot never sees the words "scale factor".

## Goals

1. On a site's Manage page, an admin uploads a `.dxf` and gets it onto the map, correctly placed, without knowing what coordinate system it is in.
2. Point pairs come from, in order of preference:
   - **the surveyor's control CSV matched by name to the pilot's shots CSV** (the usual case). This can be done on its own, before any drawing is uploaded, and its first answer is plain: "The surveyor's points are in state plane: drawings should line up as they are" or "The surveyor's points are in modified state plane (or a local grid): drawings will be moved onto the site";
   - pairs picked by hand: click a spot on the drawing, then the same spot on the ortho (building corners, curb returns, manholes). Labeled "lined up by eye".
3. Before anything is saved, the page shows each pair's error in feet (horizontal), the fit's scale and rotation in plain words, and a preview of the drawing over the ortho.
4. The fit is saved on the **site** as its "project coordinates". Every later drawing on that site uses it automatically. A drawing can still be fitted on its own if it comes from a different system (e.g. survey vs civil).
5. A drawing that already lands on the flight (already in the site's grid) is detected and placed with no fit.
6. On the map, the drawing is linework, sharp at any zoom, with per-layer show/hide and the opacity control plans already have. Everyone who can see plans can see it; only admins upload, fit and delete.
7. The original DXF is kept and downloadable by admins, like plan originals today.

## Non-goals (this step)

- Surfaces (3DFACE TINs), cut/fill, volumes against design. Next step (WET-31), likely in the converter.
- Drawings in 3D.
- Showing or exporting coordinates in project coordinates (readouts, point exports). Worth doing later; not here.
- Reading DWG. A DWG gets a message: open it in CAD and Save As DXF.
- Localizing flights. Flights stay in the site's system.
- Measuring or snapping to drawing linework.
- Reading control points out of the drawing itself. Not how points arrive in practice (they come as a CSV); add later only if drawings with points turn up.

## Anti-goals (would make it a failure even if it works)

- Asking a pilot for a scale factor, base point, EPSG code or "ground/grid" choice as the way in. Those words may appear only in a details line for people who know them.
- Silently placing a drawing somewhere wrong. If the fit is poor, or a drawing does not land on the site, say so in plain words before saving.
- Shifting the flight or the base map to suit a drawing.
- Trusting the DXF's units flag (`$INSUNITS`). Holly Hills said inches and was feet. Scale comes from the fit.
- Claiming survey accuracy. Planning use; never "survey-grade".

## Constraints

- Works in the existing app (Cloudflare Worker, TanStack Start, D1, R2) and viewer (OpenLayers 10, proj4 2.23 already in `viewer/package.json`). No new server-side processing for this step.
- The heavy step runs in the browser at upload, as plan overlays already do (`app/src/client/lib/overlay.ts`, `OverlaysSection.tsx`, served by `app/src/server/overlays.ts`, drawn by `viewer/overlays.js`).
- **Where each step happens (Claude's call, from the builder check):** upload, parsing and the layer list happen on the Manage page, as plans are uploaded today. Lining up happens in the **map viewer's placing mode**, which `OverlaysSection` already opens (`/viewer/map?...&place=<id>`) and which already has OpenLayers, proj4, the ortho, and "Match points" (`fitPairs` in `viewer/overlays.js`: least-squares shift/rotate/scale, a miss in feet per pair, the worst one marked). Extend that mode for DXF plans (pairs from point lists as well as clicks) rather than building a second map in the app.
- One request must stay under Cloudflare's 100 MB; existing uploads use 95 MB limits and `uploadPieces` for larger files.
- Real drawings are messy (seen Dec 14 to 19): 80% no-plot layers (`*NPLT*`), stray survey points at 0,0, pieces at absurd elevations (+/-12,146 ft), lines drawn at elevation 0, missing xrefs, Civil 3D objects lost on export, OLE frames and tables. The Holly Hills surface file is 1.1 million lines (about 30k 3DFACEs).
- The site's system is in `site.json` (`proj4`, `units`, `crs`; `viewer/crs.js`). A site with no system (no flight converted yet) cannot take a DXF: say so.
- US spelling, imperial units, feet on screen.

## Approaches considered

- **A. In the browser on the Manage page (chosen).** The page reads the DXF and the shots CSV, pairs points, fits, previews over the ortho, and saves linework already transformed to the site's system plus the original. Instant feedback while pairing, which must be interactive anyway; follows how plans work today.
- **B. In the converter.** Copes better with huge files and could reuse the Python desktop script, but the pilot waits for a job and still needs an interactive page to pair points. Kept for surfaces later.
- **C. Rasterize the drawing and reuse image overlays.** Least work; blurry up close, no layers, no future measuring or snapping.

## How it behaves

### Upload and read

The Plan overlays section on the Manage page accepts `.dxf` beside PDF/PNG/JPG (`.dwg` gets the Save As DXF message). The browser parses it and shows:

- the layers, each with a count of what is on it, a color swatch and an on/off box. Layers that are off or frozen in the drawing, `Defpoints`, non-plotting layers and names containing `NPLT` start **off**;
- a short list of what was left out (e.g. "6 tables, 2 embedded images, 1 surface (30,000 triangles): not shown yet") and anything suspicious ("12 points at 0,0 removed", "xref `x-base` not included: bind xrefs or ask the engineer").

Entities drawn: LINE, LWPOLYLINE, POLYLINE (2D/3D, as 2D), ARC, CIRCLE, ELLIPSE, SPLINE (as a fitted polyline), POINT, TEXT/MTEXT (as labels), INSERT (blocks expanded, nested, with their transforms), HATCH as its outline only, DIMENSION via its block if present. Skipped and listed: 3DFACE/surfaces, OLE frames, tables, proxies and unknown types. Elevation is ignored for drawing. Strays are pieces far from the main cluster of the drawing (e.g. survey points at 0,0, pieces at absurd elevations), found by a rule that works for local grids as well as state plane (`plans.py` `is_stray` assumes state plane coordinates in the millions, so it cannot be reused as is).

Layers switched off at upload are **kept**, hidden by default for everyone; admins and viewers can turn them back on in the layer list (Claude's call). The drawing's layer choices are saved with it so it can be rebuilt from the original DXF if the site's project coordinates change. If the kept linework would be too large to store or load well, the page says so and offers to leave the off layers out.

### Does it already fit?

The page compares the drawing's extent with the site's flight extent. If they overlap well, it offers "This drawing is already in the site's coordinates" with the preview, and no fit. If the site already has project coordinates, it applies them and shows the preview; if that lands on the flight, done. Otherwise it goes to "Line it up".

### Line it up (project coordinates)

The site's project coordinates are set in a **Project coordinates** section on the Manage page, with or without a drawing: load the surveyor's CSV and your shots CSV, see the pairs, the errors and the verdict; "See on map" shows both sets of points over the ortho as a check. When a drawing does not land on the site and the site has no project coordinates yet, the drawing step sends the pilot there, or to click-to-match on the map if there are no shared points.

Shown as a step, in plain words: "This drawing uses its own coordinates. Match a few points to put it on the site."

- **Surveyor's points:** a CSV of the surveyor's control points (PNEZD or PENZD, comma or tab, with or without a header; the page shows the first rows and the column it took for each, with a way to swap northing and easting).
- **Site points:** a CSV of the pilot's shots in the site's system. Must read the Emlid Flow export as seen (`Name,Code,...,Easting,Northing,Elevation,...`), headerless N,E,Z or P,N,E,Z,D, and a Pix4D GCP/marks export. Same preview of columns. When the file has longitude and latitude (Emlid does), the page checks the shots really are in the site's system and says so if not.
- **Pairing:** automatic by name (case and leading zeros ignored), editable; unpaired points listed. The pilot can also add a pair by clicking a spot on the drawing preview and the same spot on the ortho.
- **Fit:** 2D similarity (shift, rotation, one scale), least squares over all pairs. With 2 pairs it fits exactly and says "Add a third point to check the fit". With 3 or more it shows each pair's horizontal error in feet, flags any over 0.2 ft, and lets the pilot switch a pair off and see the fit update. Height difference per pair is shown for information only.
- **In plain words**, with details folded away: "Scale 1.00028 (the drawing is about 3 ft longer per 10,000 ft than the site's coordinates), rotated 0.00°, moved 912 ft." A scale far from 1 (e.g. 0.3048 or 3.2808) gets "the drawing looks like it is in meters" (or feet).
- **Preview** over the current ortho, with the paired points marked, before Save.

On Save, the fit (pairs, parameters, how it was made, who, when, residuals) becomes the site's project coordinates, unless the pilot chose "only for this drawing".

**Weak fits (Claude's call):** a fit from points matched by eye, or from only 2 pairs, can still become the site's project coordinates, because a drawing set with no control points (Holly Hills) needs one fit for all its sheets. But the site's record keeps how it was made, and every later drawing placed by a weak fit stops at the preview with "Lined up by eye: check it against the ortho before saving" instead of landing silently. A fit from 3 or more coordinate pairs, all under 0.2 ft, applies without that stop.

Changing the site's project coordinates later asks whether to re-place drawings that used the old fit; re-placing rebuilds them from their original DXF and saved layer choices.

### On the map

The viewer's plan list shows a DXF plan like any other, with show/hide and opacity, plus its layers (show/hide each, remembered in the browser like the opacity). Linework is drawn in each layer's color, adjusted if it would be unreadable on the ortho (e.g. white or black lines). Text labels show from a zoom level where they are readable. Share links that can see plans can see it.

## Data

Builder's call on the exact shape; requirements:

- The site gets a record of its project coordinates (the pairs and fitted parameters, timestamps, who set it), and its history is not lost when it changes.
- A DXF plan records which fit placed it (site project coordinates, its own fit, or none) so it can be re-placed.
- The transformed linework is stored once, in the site's coordinate system (not lon/lat), by layer, in a compact form the viewer can load; the viewer projects it with proj4 as it does other site data. Files are immutable once ready, like plan tiles: a changed fit produces a new linework file.
- Same access rules as plan overlays (`overlays.ts`): admins write, viewers read, 30-day restore on delete, per-site limits.

## Left to the builder

- The DXF parsing library or own parser, provided it handles the entity list above, nested blocks and large files without freezing the page (a worker thread is expected for big files).
- Storage format for linework, table and column names, whether DXF plans extend the `overlays` table or get their own.
- The exact similarity-fit math and how residuals are computed; the extent test for "already fits".
- Rendering approach in OpenLayers and label decluttering.
- Test fixtures: anonymized or synthetic drawings; real client drawings stay out of the repo.

## Test data available (Michael's machine, not for the repo)

- `Downloads\C-SITE.dxf` (ES50, ground, no factor, derived K 0.999674; had 10 stray points at 0,0 and pieces at bad elevations).
- `Downloads\x241240.CIV-csite.dxf`, `d241240.CIV-fgrd.dxf`, `d241240.CIV-util.dxf` (Holly Hills, ground, factor 0.99972323 from the drawing note; fgrd and util about 80% no-plot).
- `Documents\SiteFlyte\Holly Hills surface.dxf` (surface only; should report "surface not shown yet").
- Shot CSVs: `Downloads\bear excavation.csv` (Emlid, 9 RTK shots on Holly Hills), `Downloads\20261117es50 gutterline.csv`.
- No surveyor control CSV yet; synthetic ones (state plane points scaled, shifted and rotated) can stand in.

## Open with Michael

- A real pair of files (surveyor's control CSV and Michael's shots of those points) from a modified state plane or 5000,5000 job, for testing the CSV reader and the fit. Synthetic pairs are enough to build with.

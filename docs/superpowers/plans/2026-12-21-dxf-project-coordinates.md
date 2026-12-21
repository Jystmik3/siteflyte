# DXF drawings and project coordinates: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admins put an engineer's DXF on a site's map in the right place without knowing its coordinate system, by fitting the surveyor's control points to the pilot's state plane shots once per site ("project coordinates"), with click-to-match on the map as the fallback.

**Architecture:** The browser on the Manage page parses the DXF (in a Web Worker), flattens it to linework in *drawing* coordinates, and uploads it as a new kind of plan overlay (`kind = 'dxf'`) with a placement that is a 2D similarity from drawing coordinates to the site's coordinate system. The site's project coordinates are a separate, versioned record fitted from two point CSVs; the server refits from the pairs it is sent. The viewer draws DXF plans as OpenLayers vector layers, projecting each vertex drawing → site system (similarity) → map (proj4), and lines up unplaced drawings by click-to-match.

**Tech Stack:** TanStack Start app on a Cloudflare Worker (D1 via Drizzle, R2), React, Vitest; viewer in plain JS with OpenLayers 10 and proj4 2.23, `node --test`. New dependencies: `dxf-parser` (MIT) and `proj4` in `app/`.

**Spec:** `docs/superpowers/specs/2026-12-21-dxf-import-project-coordinates-design.md` (read it first). Linear: WET-75.

## Decision that departs from the spec's wording

The spec asks for linework "stored once, in the site's coordinate system". This plan stores linework in **drawing coordinates** and keeps the placement (a similarity) on the row. Reason: re-placing drawings when the site's project coordinates change, and click-to-match, then only change the row (no re-parsing, no new file), and the stored file still never changes (immutable, as the spec requires). The viewer applies the similarity exactly, then proj4, so placement is as exact as storing transformed coordinates.

## Global Constraints

- US spelling, imperial units on screen (feet); site units come from `sites.crs_unit` (`ftUS` | `ft` | `m`), feet factors as in `viewer/crs.js` (`ftUS`/`ft` → 1, `m` → 1/0.3048).
- Never "survey-grade". Never "beta" in any text a user reads.
- Never ask the pilot for a scale factor, base point, EPSG code or "ground/grid" choice. Those words may appear only in a folded "Details" line.
- Never trust `$INSUNITS`. Scale comes from the fit.
- Error threshold: a pair is flagged over **0.2 ft** horizontal error.
- A fit is **strong** only if it is from coordinate pairs (not by eye), has **3 or more** active pairs, and every active pair's error is **≤ 0.2 ft**. Anything else is **weak**.
- Plans per site stay capped at 100 (DXF plans count). Upload limits stay 95 MB per request (`LIMITS` in `app/src/server/overlays.ts`).
- Admins write; viewers (staff and share links that see plans) read only ready, placed plans that do not need a check. Public links see no plans (unchanged).
- Real client drawings and CSVs stay out of the repo. Tests use synthetic data.
- A site with no coordinate system (`crs_proj4` null) refuses DXF plans and project coordinates with the existing message text "This site has no coordinate system on record, so its data cannot be placed on the map. It is set when a flight is converted."

## Review Focus

1. **Northing and easting swapped** in one CSV (PENZD vs PNEZD): the fit is wildly off; the page should notice that swapping makes it fit and offer the swap. Test in Task 2 (`suggestSwap`).
2. **Point names that differ in form** (`CP-01` vs `cp1`, `101` vs `0101`): pair them; list the ones that don't pair, never pair two to one. Test in Task 2 (`pairPoints`).
3. **Drawing in meters on a feet site** (scale near 3.2808 or 0.3048): say "the drawing looks like it is in meters (or feet)". Test in Task 2 (`describeFit`).
4. **A DXF with nothing drawable** (the Holly Hills surface: only 3DFACEs): report "1 surface (29,933 triangles): not shown yet" and refuse to upload an empty drawing. Test in Task 3.
5. **CSV quirks**: UTF-8 BOM, CRLF, quoted fields, trailing commas (the Emlid export has extra unnamed columns), duplicate names in one file (keep the first, warn). Tests in Task 2.

---

## File structure

App (`app/src/`):
- `client/lib/similarity.ts` (new): fit, apply, invert a 2D similarity; residuals.
- `client/lib/projectPoints.ts` (new): read point CSVs, pair by name, describe a fit in plain words, swap suggestion, lon/lat check.
- `client/lib/dxf/read.ts` (new): `dxf-parser` wrapper → normalized drawing.
- `client/lib/dxf/flatten.ts` (new): entities → linework (polylines, points, labels) per layer, plus notes.
- `client/lib/dxf/strays.ts` (new): drop pieces far from the main cluster.
- `client/lib/dxf/colors.ts` (new): AutoCAD color index → hex; readable-on-ortho rule.
- `client/lib/dxf/worker.ts` (new): Web Worker running read → flatten → strays.
- `client/lib/dxf/types.ts` (new): shared types below.
- `client/components/ProjectCoordsSection.tsx` (new): Manage page "Project coordinates".
- `client/components/OverlaysSection.tsx` (modify): accept `.dxf`, layer list, notes, placement decision, upload.
- `server/projectCoords.ts` (new): GET/POST project coordinates.
- `server/overlays.ts` (modify): `kind = 'dxf'` rows, linework file, DXF original, similarity placement, `checkNeeded`.
- `server/data.ts` (modify): route `/data/<code>/project-coords`.
- `serverFunctions/sites.ts` (modify): `crs` gains `proj4`, `unit`, `bounds`.
- `db/schema.ts` (modify) and `drizzle/0023_dxf_project_coords.sql` (generated).
- `routes/manage.$code.tsx` (modify): render `ProjectCoordsSection`.
- `routes/guide.tsx` (modify): replace "Coming soon" section 7.

Viewer (`viewer/`):
- `similarity.js` (new): same math as the app's `similarity.ts` (the viewer is a separate package and shares no code with the app; keep both small and pinned by the same test values).
- `drawings.js` (new): DXF vector layer, per-layer show/hide, labels, project points display.
- `overlays.js` (modify): DXF rows in the plan list, click-to-match for DXF, "Check this placement" for `checkNeeded`.
- `main.js` (modify): pass `crs` to `setupOverlays`; `?coords=1` shows project points.

### Shared types (`app/src/client/lib/dxf/types.ts`, mirrored informally in the viewer)

```ts
export type XY = [number, number];
export type Similarity = { a: number; b: number; tx: number; ty: number }; // x' = a·x − b·y + tx, y' = b·x + a·y + ty
export type LineworkLayer = {
  name: string;
  color: string;            // "#rrggbb", already made readable (colors.ts)
  on: boolean;              // shown by default
  lines: number[][];        // each polyline flat: [x0, y0, x1, y1, ...], drawing coordinates, 3 decimals
  points: number[];         // flat [x, y, x, y, ...]
  labels: [number, number, number, number, string][]; // [x, y, heightInDrawingUnits, rotationDeg, text]
};
export type Linework = { v: 1; layers: LineworkLayer[] };
export type DrawingMeta = {
  bbox: [number, number, number, number];                 // drawing coordinates, after strays
  layers: { name: string; color: string; on: boolean; count: number }[];
  notes: string[];                                          // plain sentences, shown on Manage
};
export type Placement = Similarity & { source: "same" | "site" | "own" | "eye"; coordsId?: string };
```

---

### Task 1: Similarity fit (app)

**Files:** Create `app/src/client/lib/similarity.ts`, test `app/src/client/lib/similarity.test.ts`.

**Interfaces — Produces:**
- `fitSimilarity(pairs: { from: XY; to: XY }[]): (Similarity & { scale: number; rotationDeg: number; residuals: number[]; rms: number }) | null` — 0 pairs → null; 1 pair → shift only (a = 1, b = 0); 2+ → least squares (shift, rotation, one scale). `residuals[i]` = distance between `applySimilarity(fit, from)` and `to`, in target units. `rotationDeg` counterclockwise, normalized to (−180, 180].
- `applySimilarity(s: Similarity, p: XY): XY`, `invertSimilarity(s: Similarity): Similarity`.

- [ ] **Step 1: Write failing tests** `similarity.test.ts`:
  - `recovers a known transform`: build 5 points, `to = apply({a: 1.00028*cos(0.3°), b: 1.00028*sin(0.3°), tx: 912.4, ty: -431.7}, from)`; expect `scale` ≈ 1.00028 (1e-9), `rotationDeg` ≈ 0.3 (1e-7), every residual < 1e-6.
  - `ground to grid about 0,0`: from = state plane points near (3,165,000, 1,667,500); to = from × 0.99972323; expect `scale` ≈ 0.99972323, `tx`, `ty` ≈ 0 (1e-3), rotation ≈ 0.
  - `one pair moves only`: `a` = 1, `b` = 0, residual 0.
  - `two pairs fit exactly`: residuals both < 1e-9.
  - `a bad point shows in its own residual`: 4 exact pairs + 1 moved 2.0 units; the moved one has the largest residual and it is > 1.
  - `invert round-trips`: `applySimilarity(invertSimilarity(s), applySimilarity(s, p))` ≈ `p`.
  - `all from-points identical` → null.
- [ ] **Step 2:** `pnpm test src/client/lib/similarity.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement. Center both sets on their means before the sums (state plane coordinates are in the millions; summing raw products loses precision). Same algebra as `fitPairs` in `viewer/overlays.js` without the y-flip.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `Add 2D similarity fit for project coordinates (WET-75)`.

### Task 2: Point CSVs, pairing and plain-words verdict (app)

**Files:** Create `app/src/client/lib/projectPoints.ts`, test `app/src/client/lib/projectPoints.test.ts`. Add `proj4` (2.23.0, same as viewer) and `@types/proj4` to `app/package.json`.

**Interfaces — Consumes:** `fitSimilarity` (Task 1). **Produces:**
- `type SurveyPoint = { name: string; x: number; y: number; z: number | null; lon?: number; lat?: number }` (x = easting, y = northing).
- `type PointsFile = { points: SurveyPoint[]; format: "emlid" | "header" | "pnezd" | "penzd" | "nez"; columns: { name: string; e: string; n: string; z: string | null }; warnings: string[] }`
- `readPointsCsv(text: string, opts?: { swap?: boolean }): PointsFile | { error: string }` — header row recognized by column names (case-insensitive: Name/Point/PT; Easting/East/E/X; Northing/North/N/Y; Elevation/Elev/Z/Height; Longitude/Lon; Latitude/Lat). Emlid Flow layout as in the spec. Headerless: 5+ numeric-ish columns with the first non-numeric or integer → PNEZD; 3 columns → N,E,Z (OPUS file `20261117 OPUS.csv` layout: N,E,Z, no names → names "1", "2", ...). `swap` exchanges the two horizontal columns. BOM, CRLF, quoted fields, trailing empty columns tolerated. Duplicate names: keep the first, warning `Point "X" appears twice; using the first.`
- `normalizeName(s: string): string` — lowercase, trim, drop spaces/`-`/`_`, strip leading zeros from each digit run (`CP-01` → `cp1`, `0101` → `101`).
- `pairPoints(surveyor: SurveyPoint[], shots: SurveyPoint[]): { pairs: { name: string; from: SurveyPoint; to: SurveyPoint }[]; unpairedSurveyor: string[]; unpairedShots: string[] }` — one-to-one; a normalized name matching more than one point on either side is left unpaired.
- `suggestSwap(pairs): boolean` — true when refitting with the surveyor's x/y exchanged gives an rms at least 100× smaller and under 1 site unit.
- `describeFit(fit, ctx: { unitToFt: number; surveyorCenter: XY; kind: "points" | "eye"; activePairs: number }): { verdict: "state-plane" | "modified" | "local" | "units-meters" | "units-feet" | "poor"; headline: string; details: string; strong: boolean; flagged: number[] }` with these exact headlines:
  - `state-plane`: "The surveyor's points are in state plane. Drawings should line up as they are." when |scale − 1| < 0.00002, |rotation| < 0.001°, and the shift at `surveyorCenter` < 3 ft.
  - `modified`: "The surveyor's points are in a modified state plane. Drawings will be moved onto the site." when the surveyor's coordinates are over 100,000 and not `state-plane`.
  - `local`: "The surveyor's points are on a local grid. Drawings will be moved onto the site." when the surveyor's coordinates are under 100,000.
  - `units-meters` / `units-feet`: scale within 0.5% of 0.3048 or 3.2808 → "The surveyor's points look like they are in meters." / "...in feet."
  - `poor`: any active pair over 0.2 ft → "Some points don't agree. Check the ones marked in red, or switch them off." (headline wins over the others).
  - `details`: "Scale {scale to 8 places} (about {|scale−1|×10,000 to 1 decimal} ft per 10,000 ft), turned {rotation to 4 places}°, moved {shift ft, 0 decimals} ft." `strong` per Global Constraints; `flagged` = indexes over 0.2 ft.
- `checkShotsSystem(shots: SurveyPoint[], proj4def: string, unitToFt: number): string | null` — for shots with lon/lat, project to the site system; if the median distance from their x/y is over 3 ft, return "These shots don't seem to be in this site's coordinate system: they sit about {d} ft from where their latitude and longitude put them." else null.

- [ ] **Step 1: Write failing tests**, with inline synthetic CSV strings:
  - Emlid header file (copy the column layout from the spec, values synthetic, extra trailing columns) → format `emlid`, 3 points, lon/lat read.
  - PNEZD headerless with BOM and CRLF → names kept as text (`"0101"`), z read.
  - OPUS-style N,E,Z only → names "1".."3", x = second column, y = first.
  - Quoted field with a comma in the description column → parses.
  - Duplicate name → warning text exactly as above, first kept.
  - `normalizeName("CP-01") === normalizeName("cp1")`, `normalizeName("0101") === "101"`.
  - `pairPoints`: `CP-01`↔`cp1` paired; a name present twice after normalizing on one side is unpaired; unpaired lists returned.
  - `suggestSwap`: surveyor file written with E and N exchanged → true; correct file → false.
  - `describeFit` for each verdict, including: identity + 0.05-unit noise on 4 pairs → `state-plane`, `strong` true; 5000,5000 local grid rotated 1.2° → `local`; scale 0.3048 → `units-feet` wording check for meters/feet both ways; one pair 0.5 ft off → `poor`, `flagged` = [that index], `strong` false; 2 pairs → `strong` false; kind `eye` → `strong` false.
  - `checkShotsSystem`: synthetic shots in EPSG:6428 (proj4 string for NAD83(2011) Colorado Central ftUS) with correct lon/lat → null; with x shifted 50 ft → message mentioning "about 50 ft".
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement in `projectPoints.ts` (use `proj4(def, "EPSG:4326")` inverse for the lon/lat check).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `Read point CSVs, pair them and describe the fit (WET-75)`.

### Task 3: Read and flatten DXF (app)

**Files:** Create `app/src/client/lib/dxf/{types,read,flatten,strays,colors,worker}.ts`, tests `app/src/client/lib/dxf/{flatten,strays,colors}.test.ts`, fixture builder `app/src/client/lib/dxf/testDxf.ts` (builds small ASCII DXF strings in tests; no real drawings). Add `dxf-parser` to `app/package.json`.

**Interfaces — Produces:**
- `readDxf(text: string): { ok: true; doc: ParsedDxf } | { ok: false; error: string }` — errors: binary DXF ("This is a binary DXF. Save it from CAD as an ASCII DXF."), not a DXF ("This file isn't a DXF."). `ParsedDxf` is `dxf-parser`'s output type.
- `flattenDxf(doc: ParsedDxf): { linework: Linework; notes: string[] }` — draws LINE, LWPOLYLINE and POLYLINE (bulges become arcs; 3D polylines as 2D), ARC, CIRCLE, ELLIPSE, SPLINE (evaluate the B-spline from control points and knots; fit points when there are no knots), POINT, TEXT and MTEXT (MTEXT formatting codes stripped), INSERT (expand blocks recursively with position, scale, rotation; depth limit 16), HATCH (boundary paths only), DIMENSION (its anonymous block if present). Arcs and curves are chorded at most every 5° and at most 0.1 drawing units of sagitta. Coordinates rounded to 3 decimals. Skipped types counted into notes: `"{n} surface(s) ({m} triangles): not shown yet"` for 3DFACE/MESH/POLYFACE, `"{n} table(s)"`, `"{n} embedded image(s)"`, `"{n} other object(s) CAD exported without their shapes"` (proxies/unknown), joined into one sentence starting "Left out: ". Layer `on` default is false for: layers off or frozen in the drawing, name `Defpoints` (any case), names containing `NPLT` (any case), and non-plotting layers when the parser exposes the flag; true otherwise. Layer color from entity color, else layer color (ByLayer), via `colors.ts`.
- `removeStrays(lw: Linework): { linework: Linework; removed: number; bbox: [number, number, number, number] }` — the core box is the 5th to 95th percentile of all piece centers in x and y; D = max(core width, core height, 1); keep a piece if its bounding box intersects the core box grown by D on every side; otherwise drop it. Note text when removed > 0: `"{removed} piece(s) far from the rest of the drawing were removed (often survey points at 0,0)."`
- `aciToHex(index: number): string` (full 256-entry AutoCAD color table), `readableColor(hex: string): string` — black, white (ACI 7) and any color with relative luminance < 0.12 become `#ffffff`; the viewer gives `#ffffff` lines a dark casing (Task 7).
- `worker.ts`: `onmessage` receives `{ text: string }`, posts `{ type: "progress", step: "reading" | "drawing" }` then `{ type: "done", linework, meta: DrawingMeta }` or `{ type: "error", error }`. `meta.layers[].count` counts pieces per layer; `meta.notes` = flatten notes + strays note; an empty drawing posts error "This drawing has nothing SiteFlyte can show yet." followed by the "Left out" sentence.

- [ ] **Step 1: Write failing tests**:
  - LINE and LWPOLYLINE with one bulge of 1 (a half circle) → bulge segment's midpoint at the right place (±0.01).
  - INSERT of a block holding a LINE, inserted at (100, 200), scale 2, rotation 90° → transformed endpoints exact; nested INSERT two deep works.
  - ARC 0°→90° radius 10 → first/last vertex exact; no chord longer than the 5° rule allows.
  - SPLINE through known control points (degree 2, clamped knots) → endpoints equal the first/last control points.
  - TEXT and MTEXT (`\\PLine 2{\\fArial;x}`) → labels `"Line 2 x"` with height and rotation.
  - Layers: `C-WORK-NPLT` and `Defpoints` off by default, a frozen layer off, `C-SITE` on; ByLayer color taken from the layer.
  - 3DFACE-only drawing → flatten notes contain "1 surface(s) (2 triangles): not shown yet" and linework has no pieces.
  - strays: 200 lines around (3,165,000, 1,667,500) plus 10 POINTs at 0,0 → 10 removed, bbox excludes 0,0; the same on a 5000,5000 grid with points at 0,0 → removed; a long line that starts inside the core and runs 3 D away is kept.
  - colors: ACI 1 → `#ff0000`, ACI 7 → `#ffffff` and `readableColor("#000000") === "#ffffff"`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `read`, `flatten`, `strays`, `colors`, `worker`.
- [ ] **Step 4:** Run → PASS. Then a manual check, not committed: a throwaway Node script reading `C:\Users\WetDog\Downloads\x241240.CIV-csite.dxf`, `d241240.CIV-fgrd.dxf`, `C-SITE.dxf` and `C:\Users\WetDog\Documents\SiteFlyte\Holly Hills surface.dxf` through read → flatten → strays; expect: csite draws its LWPOLYLINE/INSERT linework with `C-WORK-NPLT` off; fgrd reports most pieces on NPLT layers; C-SITE reports ~10 strays removed; the surface reports "not shown yet" and nothing drawable; each finishes in under 20 s. Delete the script.
- [ ] **Step 5:** Commit `Read and flatten DXF drawings in the browser (WET-75)`.

### Task 4: Database

**Files:** Modify `app/src/db/schema.ts`; generate `app/drizzle/0023_dxf_project_coords.sql` with `pnpm db:generate --name dxf_project_coords`.

**Produces:**
- `overlays` gains `kind text not null default 'image'` (`'image' | 'dxf'`), `drawing text` (JSON `DrawingMeta`, DXF only), `check_needed integer not null default 0` (boolean). For DXF rows: `width` = 0, `height` = 0, `tiles` = `'{}'`, and `transform` holds JSON `Placement`.
- New table `project_coords`: `id text pk`, `site_code text not null`, `kind text not null` (`'points' | 'eye'`), `pairs text not null` (JSON `{ name, from: [x, y, z|null], to: [x, y, z|null], on: boolean }[]`), `fit text not null` (JSON `Similarity & { scale, rotationDeg, residuals, rms }`), `strong integer not null`, `verdict text not null`, `created_by text not null`, `created_at text not null default current_timestamp`, `replaced_at text` (null = current), index on `(site_code, replaced_at)`.

- [ ] **Step 1:** Edit `schema.ts` with the columns above (comments in the file's style: what, why, where it's used).
- [ ] **Step 2:** `pnpm db:generate --name dxf_project_coords`; check the SQL only adds (no table rebuild of `overlays`; if drizzle rebuilds, hand-write `ALTER TABLE ... ADD COLUMN` statements instead and keep the journal entry).
- [ ] **Step 3:** `pnpm db:migrate:local` → applies cleanly; `pnpm test` → all existing tests pass.
- [ ] **Step 4:** Commit `Add DXF plan columns and project coordinates table (WET-75)`.

### Task 5: Server — project coordinates

**Files:** Create `app/src/server/projectCoords.ts`, test `app/src/server/projectCoords.test.ts`; modify `app/src/server/data.ts` (route for staff only; share links get 404).

**Interfaces — Consumes:** `fitSimilarity` (Task 1), `describeFit` (Task 2). **Produces:**
- `type ProjectCoords = { id: string; kind: "points" | "eye"; pairs: { name: string; from: [number, number, number | null]; to: [number, number, number | null]; on: boolean }[]; fit: Similarity & { scale: number; rotationDeg: number; residuals: number[]; rms: number }; strong: boolean; verdict: string; createdBy: string; createdAt: string }` (exported from `projectCoords.ts`, imported by the Manage page and `place.ts` as a type).
- `GET /data/<code>/project-coords` (staff) → `{ current: ProjectCoords | null, history: ProjectCoords[] }` (history newest first, at most 20).
- `POST /data/<code>/project-coords` (staff, `fromOwnPage`) body `{ kind: "points" | "eye", pairs: { name: string; from: [number, number, number | null]; to: [...]; on: boolean }[], replaceDrawings: boolean }` → 201 `{ current, replaced: number }`. Server refits from the `on` pairs (ignores any fit the client sends), computes `verdict`/`strong` with the site's unit, marks the previous current row `replaced_at = now`, inserts the new one. If `replaceDrawings`, every non-deleted DXF overlay on the site whose `transform.source === "site"` gets the new similarity (`coordsId` = new id) and `check_needed` = !strong. Refusals: no site system → 409 with the Global Constraints message; fewer than 1 active pair or more than 500 pairs, non-finite numbers, names over 80 chars → 400 "Not valid project coordinates"; closed site → the existing closed-site refusal (`siteClosed.ts`).
- `parseCoordsBody(body: unknown)` exported for tests.

- [ ] **Step 1: Write failing tests** (unit tests on `parseCoordsBody` and a handler test with the D1/R2 test helpers already used in `server/*.test.ts`): saving twice leaves one current and one in history; server ignores a client-sent fit; `replaceDrawings` updates only `source: "site"` DXF rows and sets `check_needed` from strength; no-system site → 409 with the exact message; share link → 404.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `Store each site's project coordinates (WET-75)`.

### Task 6: Server — DXF plans

**Files:** Modify `app/src/server/overlays.ts`, `app/src/server/overlays.test.ts`.

**Interfaces — Produces:**
- `POST /data/<code>/overlays` with `{ kind: "dxf", name, drawing: DrawingMeta, transform: Placement | null, checkNeeded: boolean }` → `{ id }`. `parseNewDrawing(body)` validates: layer count ≤ 2,000, notes ≤ 20 × 300 chars, bbox finite, placement finite with scale between 0.001 and 1000. Refused with 409 and the Global Constraints message on a site with no system.
- `PUT .../overlays/<id>/linework` (content-type `application/gzip`, ≤ 95 MB) for DXF rows only; `PUT .../original` accepts `application/dxf` for DXF rows only (and PDF/PNG/JPG for image rows only). `originalExt` gains `"dxf"`.
- `POST .../ready` requires `linework` + `original` for DXF, `tiles.bin` + `original` for images.
- `GET .../overlays/<id>/linework` → the gzip bytes, `cache-control: private, max-age=31536000, immutable`.
- `PATCH` accepts for DXF rows `{ transform: Placement | null, checkNeeded?: false, name?, opacity? }` (`parseTransform` stays for images; `parsePlacement` for DXF). Clearing `checkNeeded` requires a transform.
- Listing: non-admins see a DXF row only when `ready`, `transform` set and `check_needed` false. `publicRow` returns `kind`, `drawing` (parsed), `checkNeeded`, and `tiles: null` for DXF.
- Original download name `plan-<id8>.dxf`.

- [ ] **Step 1: Write failing tests**: `parseNewDrawing` accepts a valid body and rejects an oversized/NaN one; `originalExt("application/dxf") === "dxf"`; a DXF row refuses `tiles.bin`, an image row refuses `linework` and a DXF original; `ready` reports missing `linework`; listing hides a DXF row with `check_needed` from a non-admin and shows it to an admin; `PATCH` with `checkNeeded: false` and no transform → 400.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement, keeping one `handleOverlays` with kind checks at each file part.
- [ ] **Step 4:** Run → PASS; `pnpm types:check` passes.
- [ ] **Step 5:** Commit `Accept DXF drawings as plan overlays (WET-75)`.

### Task 7: Viewer — draw DXF plans

**Files:** Create `viewer/similarity.js`, `viewer/similarity.test.js`, `viewer/drawings.js`, `viewer/drawings.test.js`; modify `viewer/overlays.js`, `viewer/main.js`, `viewer/style.css`.

**Interfaces — Consumes:** server list and `/linework` (Task 6). **Produces:**
- `similarity.js`: `fitSimilarity`, `applySimilarity`, `invertSimilarity` with the app's signatures (Task 1). `similarity.test.js` repeats Task 1's "recovers a known transform", "one pair" and "invert" cases with the same numbers.
- `drawings.js`:
  - `toMapCoords(placement, crsKey, x, y): [number, number]` — similarity then `proj4(crsKey, 'EPSG:3857')`.
  - `drawingLayer(o, dataBase, crsKey, getPlacement): VectorLayer` — fetches `/overlays/<id>/linework`, decompresses with `DecompressionStream('gzip')`, builds one `VectorSource` per DXF layer (features tagged with the layer name), redraws when `getPlacement()` changes (call `layer.refresh()` from the plan list). Line style: layer color, width 1.5; `#ffffff` lines get a 3 px `rgba(0,0,0,0.6)` casing under them. Labels: OL `Text`, shown only when the label's height in pixels (height × placement scale ÷ resolution, in map units) is ≥ 7; `declutter: true`.
  - `layerVisibilityKey(id, name)` = `wdd-plan-layer-${id}-${name}`.
- `overlays.js`: `setupOverlays` takes `crs` (`{ key }` from `siteCrs`); in `load()`, DXF rows get `drawingLayer` instead of `planLayer`; in `render()`, DXF rows show the same show/hide box and opacity slider plus a "Layers" `<details>` listing `drawing.layers` with checkboxes (default `on`, remembered under `layerVisibilityKey`). Admin button for DXF rows: "Line it up" (opens Task 8's matching) when `transform` is null, else "Adjust".
- `main.js`: pass `crs` to `setupOverlays`.

- [ ] **Step 1: Write failing tests**: `similarity.test.js` as above; `drawings.test.js`: `toMapCoords` with identity placement and EPSG:6428 gives the same 3857 point as `proj4` directly; with placement `{a: 0.99972323, b: 0, tx: 0, ty: 0}` a ground point lands within 0.01 m of the grid point's projection; label visibility helper `labelShows(height, scale, resolution)` true at 7 px, false at 6.9.
- [ ] **Step 2:** `cd viewer && npm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `Draw DXF plans in the map viewer (WET-75)`.

### Task 8: Viewer — line up by eye, check placement, show project points

**Files:** Modify `viewer/overlays.js`, `viewer/drawings.js`, `viewer/main.js`, `viewer/style.css`; tests in `viewer/drawings.test.js`.

**Interfaces — Consumes:** Task 7, `PATCH` (Task 6), `GET /project-coords` (Task 5). **Produces:**
- DXF matching mode (admins): entered from "Line it up"/"Adjust" or `?place=<id>`. An unplaced drawing starts with `provisionalPlacement(bbox, viewCenterSite)` = `{a: 1, b: 0, tx, ty}` putting the bbox center at the view center. Each pair: click a spot on the drawing (stored as drawing coordinates via `invertSimilarity` of the current placement), then the same spot on the ortho (site coordinates via `proj4('EPSG:3857', crsKey)`). After each pair, refit with `fitSimilarity` and redraw; show each pair's error in feet, the worst one red when there are 3+, and "Add a third point to check the fit" with 2. Pairs can be removed. Save PATCHes `transform` `{ ...fit, source: "eye" }` and `checkNeeded: false`; Cancel restores. Reuse the existing pair chips, numbering styles and "Done matching" button pattern in `overlays.js`.
- Check placement (admins, rows with `checkNeeded`): a banner on the row "Lined up by eye: check it against the ortho before others see it." with "Looks right" (PATCH `checkNeeded: false`) and "Line it up" (matching mode).
- `?coords=1` (staff): `showProjectPoints(map, dataBase, crsKey)` draws the current project coordinates' `to` points (shots) as circles and the `from` points moved by the fit as crosses, labeled by name, with each pair's error in feet in the label; zooms to them; a note in the side panel "Project coordinates: shots (circles) and the surveyor's points moved onto the site (crosses)".
- `provisionalPlacement(bbox, center)` and `pairErrorsFt(fit, unitToFt)` exported for tests.

- [ ] **Step 1: Write failing tests** for `provisionalPlacement` (bbox center maps to `center`) and `pairErrorsFt` (meters site: 0.1 m → 0.328 ft).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `Line up DXF plans by eye and show project points (WET-75)`.

### Task 9: Manage page — Project coordinates section

**Files:** Create `app/src/client/components/ProjectCoordsSection.tsx`; modify `app/src/routes/manage.$code.tsx`, `app/src/serverFunctions/sites.ts` (`crs` gains `proj4: string | null`, `unit: "ftUS" | "ft" | "m" | null`, `bounds` from `siteLocation(site.dsmGrid)?.bounds ?? null`).

**Interfaces — Consumes:** Tasks 2, 5. **Behavior** (heading "Project coordinates"; shown to staff; hidden note instead when the site has no system: the Global Constraints message):
- Intro line: "Drawings from engineers often use their own coordinates. Load the surveyor's control points and your shots of the same points, and SiteFlyte works out how to put their drawings on this site."
- Two pickers: "Surveyor's points (CSV)" and "Your shots (CSV)". After each, a 3-row preview table and "Took {E col} as easting, {N col} as northing" with a "Swap easting and northing" button (rereads with `swap`). Warnings listed.
- Pairs table: name, surveyor E/N, shot E/N, error ft (red over 0.2), an on/off checkbox; unpaired names listed below ("Not in your shots: ...", "Not in the surveyor's file: ..."). `suggestSwap` true → a notice "The surveyor's file looks like it has easting and northing the other way round." with the swap button.
- Verdict box: `headline`, `checkShotsSystem` message if any, and a folded "Details" with `details`.
- Save button "Use for this site". If the site already has project coordinates and DXF plans placed by them: a confirm (existing `useConfirm`) "Move the {n} drawings placed with the old points onto the new ones?" → `replaceDrawings`. After save: "Saved {date}. See on map" (link to viewer `?coords=1`), plus a folded history list (date, who, verdict, worst error).
- Loads current/history from `GET /project-coords` on mount.

- [ ] **Step 1:** Implement the component and loader fields. (UI wiring; behavior is covered by Tasks 2 and 5 tests and the click-through in Task 11.)
- [ ] **Step 2:** `pnpm types:check` and `pnpm test` pass.
- [ ] **Step 3:** Commit `Manage page: project coordinates from two point files (WET-75)`.

### Task 10: Manage page — upload a DXF

**Files:** Modify `app/src/client/components/OverlaysSection.tsx`; create `app/src/client/lib/dxf/place.ts`, test `app/src/client/lib/dxf/place.test.ts`.

**Interfaces — Consumes:** Tasks 1, 3, 5, 6, 9 (`crs.proj4`, `crs.bounds`). **Produces:**
- `choosePlacement(bbox, siteBoxInSiteCoords: [number, number, number, number], current: ProjectCoords | null): { placement: Placement | null; checkNeeded: boolean; message: string }` — rules in order:
  1. `current` exists and the bbox moved by its fit overlaps the site box by ≥ 20% of the smaller box's area → `source: "site"`, `checkNeeded: !current.strong`, message "Placed with this site's project coordinates." (+ " They were lined up by eye, so check it on the map." when weak).
  2. The bbox as is overlaps ≥ 20% → identity, `source: "same"`, message "This drawing is already in the site's coordinates."
  3. Else `placement: null`, message "This drawing doesn't land on the site. Set up Project coordinates below, or upload it and line it up on the map." 
- `siteBoxInSiteCoords(bounds, proj4def)`: lon/lat bounds → site system box (project the four corners, take min/max).
- In `OverlaysSection`: `accept` adds `.dxf`; `.dwg` picked → message "SiteFlyte reads DXF, not DWG. If you have CAD software (BricsCAD, AutoCAD or similar), open the drawing and Save As DXF. If not, a free online converter such as CloudConvert (cloudconvert.com) turns a DWG into a DXF in your browser; it uploads the file to their service to do it. Then upload the DXF here." with a link "How to convert" to the guide section DXF flow: run the worker with progress text ("Reading the drawing…", "Drawing it…"), then show layer checkboxes (from `meta.layers`, default `on`; the chosen states are saved into `drawing.layers[].on`), the notes, and the placement message. "Upload" sends: POST (kind dxf), PUT `linework` (gzip via `CompressionStream`), PUT `original` (`application/dxf`), POST ready. If the gzipped linework is over 95 MB: "This drawing is too large to show as it is." and, when layers are switched off, a button "Leave out the switched-off layers" that rebuilds the linework without them (layers left out are then gone from this plan, so say so in the notes); if it is still too large, refuse with "Still too large: split the drawing in CAD and upload the parts." Rows list DXF plans as "{name} (DXF)" with status: "Placed", "Check on map" (checkNeeded), or "Not placed: line it up on the map"; the existing "Place on map" link opens `?place=<id>`.

- [ ] **Step 1: Write failing tests** for `choosePlacement` and `dropOffLayers(lw: Linework): Linework` (removes layers with `on: false`): weak current fit → `checkNeeded` true and message ends with the check sentence; drawing already in site coordinates → `source: "same"`; far drawing and no current → null placement and the exact message; 19% overlap → not placed, 21% → placed.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `place.ts` and the component changes.
- [ ] **Step 4:** Run → PASS; `pnpm types:check`.
- [ ] **Step 5:** Commit `Manage page: upload DXF drawings (WET-75)`.

### Task 11: Guide, full checks, click-through, ship

**Files:** Modify `app/src/routes/guide.tsx` section 7 (title "Design drawings (DXF) and project coordinates"; three short paragraphs: upload a DXF, project coordinates from the surveyor's points and your shots, lining up by eye; plus a "Have a DWG?" paragraph: SiteFlyte reads DXF only; with CAD software (BricsCAD, AutoCAD or whatever you have) open the DWG and Save As DXF; without it, a free online converter such as CloudConvert does it in the browser, noting that it uploads the file to their service, so check the client is fine with that). Update the file headers of `overlays.ts`, `overlays.js`, `OverlaysSection.tsx` to mention DXF plans.

- [ ] **Step 1:** Write the guide text and header comments.
- [ ] **Step 2:** From `app/`: `pnpm test`, `pnpm types:check`, `pnpm build`; from `viewer/`: `npm test`, `npm run build:portal`. All pass.
- [ ] **Step 3:** Local click-through (`pnpm dev`, dev sign-in via `.dev.vars`, deleted afterwards), on a local test site with a converted test flight in EPSG:6428:
  - Project coordinates with a synthetic pair: shots CSV in Emlid layout; surveyor CSV = the same points scaled by 1.00027677 about 0,0 → verdict `modified`, all errors under 0.2 ft, save, "See on map" shows crosses on circles.
  - Synthetic 5000,5000 surveyor file (shifted, rotated 1.2°) → verdict `local`.
  - Swapped surveyor file → swap notice → swap fixes it.
  - Upload a synthetic DXF drawn in the surveyor's system → "Placed with this site's project coordinates", lines on the map where expected; layer switches work; labels appear on zoom.
  - Upload `x241240.CIV-csite.dxf` (real, local only, not committed) on a site with no project coordinates → "doesn't land on the site" → line it up by eye with 3 pairs on the map → save → visible to a share link.
  - `.dwg` → message; surface-only DXF → refused with the "nothing SiteFlyte can show yet" message.
  - A share link does not see a DXF with `checkNeeded`.
- [ ] **Step 3b:** Remove local test users and `.dev.vars`.
- [ ] **Step 4:** Sonnet review of the whole branch (siteflyte-ship). Fix must-fix items; rerun Step 2.
- [ ] **Step 5:** Commit, push to `main`, wait for GitHub CI (`app`, `viewer`, `converter-python`, `converter-worker`), then `pnpm copy:update --all` and smoke-check every copy, per `siteflyte/.claude/skills/siteflyte-ship/SKILL.md` and the standing rule. Migration 0023 is additive.
- [ ] **Step 6:** Update WET-75 (Done, one line), STATUS.md, a dated handoff.

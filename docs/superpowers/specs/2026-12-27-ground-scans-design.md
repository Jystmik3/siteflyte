# Ground scans (SLAM lidar) in SiteFlyte: design

Date: 2026-12-27. Status: draft for Michael's approval. No code yet.
Scope: scan upload, the scan as a 3D layer, and a "Walk through" button for the scan's Gaussian splat.
Not in scope here: the floor plan from the scan (a later design), any processing of raw scanner data.

## Why

Rami Tamimi (The Survey School, Michigan; SiteFlyte tester copy `rami`) owns a Share S20 handheld SLAM lidar scanner and sent the OSU mobile mapping comparison (`workspace\osu-point-cloud-viewer`) as background. Michael processed his first S20 session today: **ES50, the elementary school site**, scanned 2026-12-15. ES50 is already a SiteFlyte site (Michael's `wetdog` copy; it is also the public demo site, renamed DEMO, on `demo`), with drone flights on Nov 17 and Dec 1.

A drone flight sees roofs and open ground. A walking scan sees what the drone can't: inside the building, under canopies, the faces of walls. Showing both in one place, for the client, through the share link they already use, is the point. The deliverables Michael named are an **indoor floor plan** and a **3D tour for the client**. This design covers the tour side and the plumbing both need.

## What the S20 produces (ES50 session, `D:\2026\ES50\ES50\es50\20261215es50_1`)

Processed by SHARE's desktop software (PCS 2.7.2, "slam_gaussian" task, about 1 h 55 min):

- `output\20261215es50_1_colorized.las` (6.25 GB) and `_uncolorized.las` (7.47 GB): LAS 1.4, point format 7 (RGB), 0.1 mm scale, about 130 to 155 million points. Classified by SHARE's indoor AI: ceiling 89, floor 90, wall 91, door/window/railing 92, stairs 96, furniture 103, appliance 107, fixtures 108, person 124; about a quarter unclassified (0).
- **Local coordinates, meters, starting at 0,0,0.** No CRS. The scanner's RTK was not used: `algo_diagnostics\rtk_quality.txt` found no observation meeting its bar (fixed, HDOP < 0.9), and RTK and control-point alignment were switched off (`alignment_log.txt`).
- `3DGS\ply\20261215es50_1_epoch_40_lod\`: the Gaussian splat, ready to stream: `lod-meta.json` (an octree of bounds) plus 13 tiles `0_0.sog` … `0_12.sog` and `env.sog`, about 90 MB in all. `.sog` files are zip archives of WebP textures (`means_l.webp`, …): PlayCanvas's SOG format, with PlayCanvas's streamed-LOD `lod-meta.json`. Also the full `epoch_40.ply` (512 MB).
- `3DGS\ply\project_info.json`: the first camera's 4×4 matrix and a bounding box. **The splat's own bounds (`lod-meta.json` tree: z from −23 to +15) do not match the LAS bounds (z −1.8 to 11.5): the splat may be in a different axis convention (Y-up) or frame. Unverified; see Risks.**
- Also: trajectory, photo poses, SfM, Potree copies of the clouds, undistorted fisheye photos (51 GB). Not used here.

Raw capture (ROS bag, raw GNSS, calibration) is in `D:\Scratch\20261215es50_1`. Not used here.

## How the scan gets onto the site (outside SiteFlyte, by Michael)

Michael opens the scan LAS and a drone flight's point cloud in CloudCompare and fits the scan onto the flight (skill `cloudcompare-align`): units converted first (× 3.280833 to US survey feet when the site is in feet), point pairs, then ICP, **scale fixed at 1.0**. He saves the 4×4 matrix to a text file and exports the aligned cloud as **LAZ** (expected about 1 GB, well under the 7 GB upload limit; the colorized LAS also fits, the uncolorized one does not).

SiteFlyte does not align anything. It takes a cloud that is already in the site's coordinates, checks that it plausibly is, and shows it.

## Goals

1. An admin uploads a scan to a site from the Manage page: the aligned LAZ/LAS, a date, a name, and optionally the splat folder and the alignment matrix file.
2. The scan converts in the cloud like a flight's point cloud and goes live as the site's **ground scan**, not as a flight.
3. In the 3D page, every live scan of the site can be switched on and off next to whichever drone flight is open, with the existing point size, detail and measuring tools working on it.
4. A scan that came with a splat has a **Walk through** button (in the 3D page, and in the 2D sidebar's list of scans) that opens a full-screen walkthrough page streaming the splat.
5. Signed-in staff and full share links see scans and walkthroughs. **Public share links do not** (Michael, 2026-12-27): they stay map-only, as they are for plans and markups.
6. **A scan can go on a site with no drone flight** (Michael, 2026-12-27): the first scan on a site with no coordinate system sets it, the way a first flight does. Rami can scan sites he never flies, placed by RTK or control points.
7. A scan that obviously isn't on the site (no overlap with the site's flights or earlier scans, still in local coordinates, or a meters/feet mix) is refused before it goes live, with a message saying what to check.

## Non-goals

- Aligning scans, reading raw scanner data, SLAM, PPK. (Michael does alignment in CloudCompare.)
- The floor plan. (Next design; it will use the same scan record and the stored matrix.)
- Placing the walkthrough on the map ("you are here"), mixing the splat with the drone cloud, measuring in the walkthrough. v1's walkthrough shows the splat alone, in its own frame.
- Scans in compare mode (off while comparing, as the mesh is).
- Editing splats, converting `.ply` splats, or making splats from photos.

## Anti-goals (a failure even if it works)

- Breaking or slowing flight uploads or conversions in any way.
- A misaligned scan going live silently on a client's site.
- Loading viewer code from a public CDN (SiteFlyte serves its own decoders; the splat engine is bundled the same way).
- Wording that claims "survey-grade" accuracy for scans.

## Approaches considered

**A. Scan added to a flight date, like a mesh-only upload.** Reuses the mesh-only path almost as is (`run_mesh_only`, an `ms` pack listed first in `flight.json`). Cheapest. But the scan gets the flight's date (Dec 1, not Dec 15), a site with no flight on the scan's day can't take it, and replacing the flight drops the scan. Wrong model.

**B. Scan as its own dated flight with no orthomosaic.** Fits the timeline. But opening Dec 15 in 3D would show the scan without any drone data, the 2D map for that date would be empty, and compare, handover and "latest flight" logic all assume a flight has a map.

**C. Scans as their own list on the site (chosen; Claude's call).** A scan belongs to the site, like a plan overlay or a panorama, with its own date. The 3D page shows the site's scans as extra layers over whichever flight is open. More new plumbing than A (a table, a route, a converter job type, a Manage section), but it matches what a scan is, and the floor plan and later scan types (other SLAM scanners, terrestrial scans) slot into it.

## Design

### Data

New table `scans` (D1, `app/src/db/schema.ts`), modeled on `panoramas` and `overlays`:

- `id` (26-char job-style id), `siteCode`, `scannedOn` (YYYY-MM-DD), `name`, `description`
- `device` (free text, e.g. "Share S20"), filled from the upload form
- `jobId`: the scan's conversion job. **Job state lives in `flight_jobs`, not here (Claude's call, from the builder check):** `flight_jobs` gains a `kind` column (`flight` default, `scan`), and a scan job carries `scanId` instead of a flight date. That way scans get resumable upload parts, attempts and Usage minutes, retry, cancel, stall handling, the daily sweep and `jobPolling.ts` for free. The one-active-job unique index and the worker's `job.ts` validation (which today wants an orthomosaic or a mesh) learn the `scan` kind. The `scans` row itself only says whether it is `live`.
- `layers`: which of `pointcloud`, `splat` are live
- `matrix`: the 4×4 alignment matrix as JSON (16 numbers) when one was uploaded, else null. Stored for the floor plan and later "you are here"; not used by v1's viewer.
- `splatStart`: the walkthrough's start pose (a 4×4 matrix), filled by the converter from SHARE's `project_info.json` when it was uploaded; null otherwise. No UI sets it in v1 ("set start view here" is a later admin action).
- `bbox`: the scan's bounds in site coordinates, from the converter (for the overlap check, framing the camera and the 2D outline)
- `packs`: pack names, as for flights
- `createdBy`, `createdAt`, `deletedAt`, `deletedBy` (soft delete via `itemTrash`, 30 days, like panoramas)

R2 layout: `sites/<code>/scans/<id>/in/…` for raw uploads, `sites/<code>/scans/<id>/<pack>.000…` and `<pack>.json` for the served files, same pack format as flights (`converter/container/app/packs.py`). Inside the pack: `pointcloud.copc.laz` and, when present, `splat/lod-meta.json`, `splat/0_0.sog` … `splat/env.sog`.

`site.json` gains `scans: [{ id, scannedOn, name, device, layers, bbox, packs, version }]` (live, not deleted), built in `siteJson` next to flights, for staff and share links alike.

### Upload (Manage page)

A new "Ground scans" section on `manage.$code.tsx`, below Flights, admins only:

- Pick files: one `.laz`/`.las` (required), a splat folder (optional; the admin picks SHARE's `3DGS\ply` folder, and the browser takes `project_info.json` from it plus `lod-meta.json` and the `.sog` files it names from the `*_lod` subfolder, ignoring the large `.ply` files; it refuses a folder without `lod-meta.json`), and a matrix `.txt` (optional; parsed in the browser as 16 numbers in CloudCompare's console layout, rows of 4, shown back for a glance).
- Date (defaults to today; free choice), name (defaults to "<Mon D> scan"), device (remembered per copy).
- Upload goes straight to R2 in pieces, reusing `uploadPieces.ts` as panoramas and flights do. 7 GB total limit, same as a flight.
- The browser reads the LAS header before uploading and refuses early, in plain words: not LAS/LAZ; or a header bounding box that is plainly local (corner near 0,0 while the site's coordinates are in the hundreds of thousands): "This scan is still in the scanner's own coordinates. Align it to the site in CloudCompare first." The header check is a convenience; the converter repeats the real checks.
- The section lists the site's scans with state, date, name, device, size, a Delete (to Recently deleted) and, while converting, the same progress display flights use (`jobPolling.ts`).

### Conversion (converter container)

A new job kind `scan` in the existing converter (`converter/worker` dispatches; `converter/container/app/convert.py` gets `run_scan` next to `run_mesh_only`). Same heartbeat, status file, publish gate and cleanup rules as flight jobs. Steps:

1. **check**: download inputs; read the cloud's CRS and units with the same code the flight check uses (`crsinfo.py`). Then, by the site's state:
   - **Site has a coordinate system.** A cloud with a different CRS fails ("This scan's coordinate system is X; the site's is Y"). A cloud with no CRS is assigned the site's, with the existing warning style (`NO_CLOUD_SYSTEM`).
   - **Site has none yet (no flight, no earlier scan).** The scan claims it, through the same claim path a first flight uses (`claimSiteCrs`, `siteClaimReply`, `crsClaimedBy`; released again if the job fails or is canceled, as for flights). Horizontal CRS and the vertical datum/units come from the LAS's own CRS records. **A cloud with no CRS fails** here: "This scan has no coordinate system and the site has none yet. Export it from CloudCompare with one, or upload a flight first." A later flight must then match the scan's system, exactly as later flights match a first flight today.
   Then the **placement checks**:
   - Overlap (sites with live flights): the scan's horizontal bounds must overlap the union of the site's live flights' bounds (expanded by 500 ft). If not: fail, "This scan doesn't sit on the site. Check that it was aligned to the site's coordinates."
   - Overlap (sites with only earlier scans): the same check against those scans' bboxes. A site's first scan, with nothing to compare, is checked only by the local-coordinates rule below.
   - Local coordinates: a scan whose bounds sit within a few hundred feet of 0,0 while its CRS is a projected grid (state plane, UTM) fails as still in the scanner's own frame.
   - Units: if the scan's height range is under a third of what feet would give while the site is in feet (or the reverse), fail with a meters/feet message. Exact rule left to the builder; it must catch a scan left in meters on a feet site.
2. **pointcloud**: `cloud_to_copc` (untwine; memory does not grow with the cloud) to `pointcloud.copc.laz`. All points kept; no thinning in v1 (untwine already handles 155 million points; if the browser struggles, thinning is a later setting).
3. **splat** (if uploaded): check `lod-meta.json` parses and every file it names arrived and starts with the zip signature; copy as-is. No re-encoding.
4. **publish**: one pack, `sc<tag>`; write the scan's `scan.json` (like `flight.json`) last; mark the row `live` through the portal, which re-reads it. Raw inputs deleted.

Replacing a scan is not a thing: delete it and upload again (new id), like panoramas.

### 3D page (`viewer/3d.html`, `viewer/main3d.js`)

- A "Ground scans" group in the layer panel, one checkbox per live scan (name and date), **on by default** for scans whose bbox overlaps the open flight's, off otherwise. Hidden when the site has none.
- Each scan is a Giro3D `PointCloud` with a `COPCSource`, added like the flight cloud, colored by RGB when present. Point size, detail and measuring apply to scans as to the flight's cloud.
- Off and disabled in compare mode, with "(off while comparing)", as the mesh is.
- When a flight has no point cloud, the camera frames the first scan instead.
- **A site with scans and no flights** opens the 3D page with its scans alone (today the page stops at `NO_FLIGHTS`; it must instead stop only when there are neither flights nor scans). The date bar, compare and handover panels are hidden in that case.
- Each scan with a splat has a "Walk through" link beside its checkbox, opening the walkthrough in the same tab (the browser's Back returns to the 3D view, hash kept).

### 2D page

- **A site with scans and no flights**: the map opens on the basemap at the scans' bboxes, outlines drawn, with the scans list in the sidebar. No date bar.

- The sidebar lists the site's scans (name, date, device) with "View in 3D" and, where there is a splat, "Walk through".
- The scan's bbox outline is drawn on the map, toggleable like other overlays. (Small; the builder may defer it if it gets in the way.)

### Walkthrough page (`viewer/walk.html`, new)

- Full screen. Streams the splat with the **PlayCanvas engine** (MIT), bundled into the viewer build and served by the copy itself, not a CDN. It reads `lod-meta.json` and loads `.sog` tiles by distance, as PlayCanvas's streamed-LOD splats do. Files come through the same pack reader as everything else (range requests, flight-style versioning on the scan's `version`).
- Controls: drag to look, WASD/arrow keys to move, scroll to change speed; on touch, one finger looks, a joystick moves. An orbit mode toggle for looking at the space from outside. A "Back to 3D" button.
- Start: the scan's `splatStart` (SHARE's `firstCameraMatrix`) if set, else framing the splat's bounds.
- A small footer: scan name, date, device, "Visual walkthrough: not for measuring."
- Works on share links. Phones: must load and move on a recent iPhone/Android at reduced quality; quality presets left to the builder.

### Access

Everything goes through the existing data routes and their checks (`app/src/server/data.ts`): staff see a site's live scans and, as admins, the ones converting or failed; full share links see live scans and splats, read-only. **Public share links see no scans:** `shareRights` gains a `scans` right (false for public), `siteJson` leaves `scans` out for them, and scan pack and splat files answer 404 to them. The demo copy gets the ES50 scan only if Michael adds it by hand. No new kind of public URL. Scan files are immutable per id, cached like flight packs.

### Copies and limits

- Ships to every copy through `siteflyte-ship` as usual. The first real use is Michael's `wetdog` copy (ES50) and Rami's `rami` copy.
- Storage: a scan is about 1 to 2 GB as COPC plus about 100 MB of splat. Usage reporting (`usage_cache`) counts scan packs with flights.
- The converter container's disk must hold the raw LAZ, untwine's temporary files and the COPC at once: check the container's disk size against a 7 GB LAS before shipping.

## Risks and the first task

1. **Splat frame vs cloud frame.** The splat's bounds don't match the LAS bounds. v1's walkthrough shows the splat alone, so this only affects where the camera starts and which way is up. **First task (a spike):** load the ES50 splat in a bare PlayCanvas page, find up-axis and start pose, confirm `firstCameraMatrix` works as the start. Record the finding in this doc before the walkthrough is built.
2. **Browser memory with a 130M-point scan plus a drone cloud and mesh.** Giro3D streams COPC by detail, so it should hold; verify on ES50 with the mesh on.
3. **PlayCanvas bundle size.** Load it only on `walk.html`, never on the 3D or 2D pages.
4. **Alignment quality is Michael's.** SiteFlyte's placement checks only catch gross errors (off-site, wrong units). A scan off by a meter will go live looking plausible. The Manage section says so in one line.

## Decided by Michael

- Deliverables wanted: indoor floor plan and a 3D tour for the client, tied into SiteFlyte.
- He aligns the scan to the drone flight himself in CloudCompare.
- This design: scan upload, 3D layer and walkthrough button. No code until approved.
- Scan-only sites are allowed: a site's first scan can set its coordinate system.
- Public share links do not show scans or walkthroughs.

## Claude's calls (check these)

- Scans are a site-level list (approach C), not part of a flight.
- No alignment in SiteFlyte; only placement checks.
- v1 walkthrough shows the splat alone, in its own frame; the matrix is stored but unused until the floor plan / "you are here".
- No thinning of scan clouds in v1.
- Scans on by default in 3D when they overlap the open flight.
- PlayCanvas engine for splats, bundled, loaded only by the walkthrough page.
- 7 GB upload limit shared with flights.
- Scan conversions run through `flight_jobs` with a `kind` column, so they resume, retry, cancel, get swept and count in Usage like flights.
- The splat upload takes SHARE's `3DGS\ply` folder, including `project_info.json` for the start pose; no UI to set the start view in v1.
- The overlap check gets flight bounds from what the site already stores (`dsmGrid`, `units.py` grid helpers); no new per-flight bbox.

## Left to the builder

Table and route names, the exact units-check rule, quality presets on phones, the touch joystick's look, whether the 2D bbox outline ships in v1, test layout (follow the repo's existing Vitest and pytest patterns), and the order of Linear issues (one milestone, issues labeled `Claude`).

import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// A client site. `code` is the 4-character site code (DEMO), stored uppercase;
// its flights live in R2 under `sites/<code lowercase>/<yyyymmdd>/`.
// No longer read (kept so no data is lost): the earlier hosted version let several pilots
// share one copy, each owning their sites. Every copy now belongs to one organization.
export const pilots = sqliteTable("pilots", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(), // lowercase
  name: text("name"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(current_timestamp)`),
});

export const sites = sqliteTable("sites", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  client: text("client"),
  // The site's coordinate system, set once (the first flight
  // upload claims it). All null until then. The claim is provisional until the job that
  // made it is done: see crsClaimedBy below.
  // Horizontal: crsCode "EPSG:6428" or "custom"; crsWkt/crsProj4 as read from the
  // flight; crsUnit "ftUS" | "ft" | "m".
  crsCode: text("crs_code"),
  crsName: text("crs_name"),
  crsWkt: text("crs_wkt"),
  crsProj4: text("crs_proj4"),
  crsUnit: text("crs_unit"),
  // Vertical: null = not set yet, "none" = heights with no datum, else "EPSG:6360" or
  // the datum's name. vUnit "ftUS" | "ft" | "m".
  vDatum: text("v_datum"),
  vName: text("v_name"),
  vUnit: text("v_unit"),
  // The display-DSM grid, "minx,miny,maxx,maxy" in EPSG:3857.
  dsmGrid: text("dsm_grid"),
  // The flight job whose claim set the system, while that claim is still provisional; null
  // once that job is done (or on sites from before 2026-12-12). If the job ends failed,
  // canceled or deleted and the site has no flights, live or in the trash, the system is
  // cleared so the next upload can set it afresh (src/server/siteCrs.ts).
  crsClaimedBy: text("crs_claimed_by"),
  // No longer read (see pilots above).
  ownerPilotId: text("owner_pilot_id").references(() => pilots.id),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(current_timestamp)`),
  // When the owner closed the site (UTC, "2026-12-10 23:05:00"); null while it is open.
  // A closed site stays online and read-only (src/server/siteClosed.ts).
  closedAt: text("closed_at"),
});

// Every time a site was added, closed, reopened or removed, in order (a removed site keeps its
// rows here and nowhere else). `sites.closed_at` is only the
// site's state now; the count of sites for a past month (scripts/copy-sites.mjs) is worked out
// from these rows, so reopening a site never changes what an earlier month counted. Each row is
// written in the same batch as the change it records (src/server/siteClosed.ts).
// `at` is UTC in the database's own form ("2026-12-10 23:05:00"); `by` is who did it ("" when
// that is not known: rows filled in for sites that existed before this table).
export const siteEvents = sqliteTable(
  "site_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    siteCode: text("site_code").notNull(),
    kind: text("kind", { enum: ["created", "closed", "reopened", "removed"] }).notNull(),
    at: text("at").notNull(),
    by: text("by").notNull().default(""),
  },
  (t) => [index("site_events_site_code").on(t.siteCode, t.at)],
);

// No longer read (kept so no data is lost): named client access. Clients use share links.
export const siteMembers = sqliteTable(
  "site_members",
  {
    siteCode: text("site_code").notNull(),
    email: text("email").notNull(),
    addedBy: text("added_by").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [primaryKey({ columns: [t.siteCode, t.email] })],
);

// Share links: anyone with the link sees one site, no sign-in. Only the
// SHA-256 of the token is stored; the token is shown once when created.
export const shareLinks = sqliteTable("share_links", {
  id: text("id").primaryKey(),
  siteCode: text("site_code").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  label: text("label").notNull(),
  // "view": sees the site and saved markups, draws only in its own browser.
  // "edit": may also save and delete the site's shared markups.
  // "public": the map, photos and videos only; no markups, no measuring, no plans.
  mode: text("mode", { enum: ["view", "edit", "public"] })
    .notNull()
    .default("view"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  expiresAt: text("expires_at"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(current_timestamp)`),
  lastUsedAt: text("last_used_at"),
});

// Saved markups (measurements) on a site's 2D map, shared by everyone who can
// open the site. `geometry` is a GeoJSON LineString or Polygon in lon/lat.
// `n` is the number shown on the map, per site. `by` is who made it, as shown
// to viewers (a link's label, or the organization's name).
export const markups = sqliteTable(
  "markups",
  {
    id: text("id").primaryKey(),
    siteCode: text("site_code").notNull(),
    n: integer("n").notNull(),
    kind: text("kind", { enum: ["Distance", "Area", "Volume", "Note", "Point"] }).notNull(),
    geometry: text("geometry").notNull(),
    label: text("label").notNull(),
    detail: text("detail").notNull(),
    // Optional, set in the viewer's details panel by anyone who can edit.
    name: text("name").notNull().default(""),
    description: text("description").notNull().default(""),
    // How it's drawn, set in the details panel: "#rrggbb" ("" = the viewer's default yellow)
    // and opacity in percent (10-100).
    color: text("color").notNull().default(""),
    opacity: integer("opacity").notNull().default(100),
    by: text("by").notNull(),
    // Who may change it besides the site's managers: "u:<user id>" or "s:<share link id>".
    // Null on markups made before 2026-12-07: only managers change those.
    owner: text("owner"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
    // Set when it is deleted: from then on it is hidden everywhere, an owner can restore it
    // for 30 days, and after that the daily sweep removes it (src/server/itemTrash.ts).
    // Null while it is live. `deletedAt` is UTC in the database's own form.
    deletedAt: text("deleted_at"),
    deletedBy: text("deleted_by"),
  },
  (t) => [index("markups_site_code").on(t.siteCode)],
);

// Drone photos, 360° panoramas and videos, pinned on the 2D map where they were taken.
// Admins upload them on the Manage page; everyone who can open the site sees them.
// Files live in R2 under `sites/<code>/panos/<id>/`: thumb.jpg (preview), phone.jpg
// (shown first: 4096 wide for a panorama, 2048 for a photo), original.jpg (admins
// only), plus tiles.bin (a panorama's full-resolution tiles) or full.jpg (a photo at
// full size, metadata stripped). A video is video.mp4 (the version to show, e.g. a graded
// 1080p export) plus thumb.jpg, and its flight path in `track`.
// `flightDir` files it under a flight date (yyyymmdd).
// `ready` turns on once every file is uploaded, so a half-finished upload never shows.
// From then on the files are never written again: they are served to be kept for a year
// ("immutable"), so new content always means a new row and id.
export const panoramas = sqliteTable(
  "panoramas",
  {
    id: text("id").primaryKey(),
    siteCode: text("site_code").notNull(),
    // "pano" (a 360° sphere), "photo" (a regular drone photo) or "video".
    kind: text("kind").notNull().default("pano"),
    flightDir: text("flight_dir").notNull(),
    name: text("name").notNull().default(""),
    description: text("description").notNull().default(""),
    lat: real("lat").notNull(),
    lon: real("lon").notNull(),
    // Meters above the takeoff point (the drone's relative altitude).
    heightM: real("height_m"),
    // Compass heading of the image's center, degrees (0 = north).
    yaw: real("yaw").notNull().default(0),
    // Camera tilt, degrees (0 = level, -90 = straight down); photos only.
    pitch: real("pitch"),
    takenAt: text("taken_at"),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    // Full-resolution tiles, packed into tiles.bin: JSON { cols, rows, tiles: [[offset, length], ...] }
    // in row-major order. The viewer loads only the tiles in view.
    tiles: text("tiles"),
    // A video's flight path, read from the drone's original file: JSON
    // { points: [[seconds, lat, lon, heightM, gimbalYaw, gimbalPitch], ...] }.
    track: text("track"),
    ready: integer("ready", { mode: "boolean" }).notNull().default(false),
    // A video's (or a panorama's tiles') multipart upload to R2 while it is under way, so one that never finishes
    // can be aborted (by the page, or by the daily sweep). Null before it starts and once it
    // is finished or aborted.
    uploadId: text("upload_id"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
    // Set when it is deleted: from then on it is hidden everywhere, an owner can restore it
    // for 30 days, and after that the daily sweep removes it (src/server/itemTrash.ts).
    // Null while it is live. `deletedAt` is UTC in the database's own form.
    deletedAt: text("deleted_at"),
    deletedBy: text("deleted_by"),
  },
  (t) => [index("panoramas_site_code").on(t.siteCode)],
);

// Plan overlays: drawings laid over the map (src/server/overlays.ts). They belong to the
// site, not a flight. The browser cuts each into an image pyramid of tiles, packed into
// R2 `sites/<code>/overlays/<id>/tiles.bin` (with `original`, as uploaded, for admins).
// `transform` is null until an admin places it in the viewer; until then only admins see it.
export const overlays = sqliteTable(
  "overlays",
  {
    id: text("id").primaryKey(),
    siteCode: text("site_code").notNull(),
    name: text("name").notNull().default(""),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    // JSON { tile, format, levels: [{ w, h, cols, rows }], tiles: [[offset, length], ...] }
    tiles: text("tiles").notNull(),
    // JSON { lon, lat, mpp (ground meters per plan pixel), rotation (degrees clockwise) }
    transform: text("transform"),
    // The starting opacity, 10–100; each viewer can change their own.
    opacity: integer("opacity").notNull().default(70),
    ready: integer("ready", { mode: "boolean" }).notNull().default(false),
    // The tiles' upload in pieces that is under way, if any (src/server/uploadPieces.ts).
    uploadId: text("upload_id"),
    // "image" (a PDF, PNG or JPG cut into tiles) or "dxf" (CAD linework, WET-75). A DXF plan
    // has width and height 0, tiles "{}", its linework in R2 `.../overlays/<id>/linework`
    // (gzipped JSON, drawing coordinates), and `transform` holding its placement: JSON
    // { a, b, tx, ty, source, coordsId? }, a similarity from drawing coordinates to the site's
    // coordinate system (src/client/lib/dxf/types.ts).
    kind: text("kind").notNull().default("image"),
    // DXF only: JSON { bbox, layers: [{ name, color, on, count }], notes }, for the plan list.
    drawing: text("drawing"),
    // DXF only: placed by eye or by weak project coordinates, so an admin must look at it on
    // the map before anyone else sees it.
    checkNeeded: integer("check_needed", { mode: "boolean" }).notNull().default(false),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
    // Set when it is deleted: from then on it is hidden everywhere, an owner can restore it
    // for 30 days, and after that the daily sweep removes it (src/server/itemTrash.ts).
    // Null while it is live. `deletedAt` is UTC in the database's own form.
    deletedAt: text("deleted_at"),
    deletedBy: text("deleted_by"),
  },
  (t) => [index("overlays_site_code").on(t.siteCode)],
);

// A site's project coordinates (WET-75, src/server/projectCoords.ts): the fit from the
// surveyor's coordinates to the site's coordinate system, worked out from the surveyor's
// control points and the pilot's shots of the same points (or pairs picked by eye). DXF
// plans placed "by the site's project coordinates" use the current one. Saving new ones
// keeps the old as history: `replacedAt` is null on the current row only.
export const projectCoords = sqliteTable(
  "project_coords",
  {
    id: text("id").primaryKey(),
    siteCode: text("site_code").notNull(),
    // "points" (two point files) or "eye" (picked on the map)
    kind: text("kind").notNull(),
    // JSON [{ name, from: [x, y, z|null], to: [x, y, z|null], on }]: surveyor → site
    pairs: text("pairs").notNull(),
    // JSON { a, b, tx, ty, scale, rotationDeg, residuals, rms }, fitted by the server
    fit: text("fit").notNull(),
    // 3+ pairs from point files, each within 0.2 ft
    strong: integer("strong", { mode: "boolean" }).notNull(),
    // "state-plane" | "modified" | "local" | "units-meters" | "units-feet" | "poor"
    verdict: text("verdict").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
    replacedAt: text("replaced_at"),
  },
  (t) => [index("project_coords_site").on(t.siteCode, t.replacedAt)],
);

// A flight upload and its conversion in the cloud converter. Raw files go to R2 under
// `sites/<code>/jobs/<id>/in/`; the converter writes the packs and flight.json.
// `dir` is the flight date (yyyymmdd); `replace` = overwrite an existing flight of that date.
export const flightJobs = sqliteTable(
  "flight_jobs",
  {
    id: text("id").primaryKey(),
    siteCode: text("site_code").notNull(),
    dir: text("dir").notNull(),
    label: text("label").notNull().default(""),
    replace: integer("replace", { mode: "boolean" }).notNull().default(false),
    state: text("state", {
      enum: ["uploading", "converting", "done", "failed", "canceled"],
    })
      .notNull()
      .default("uploading"),
    // Bumped on each (re)start; part of the converter container's name.
    attempt: integer("attempt").notNull().default(0),
    // JSON: the files to upload (role, name, size).
    files: text("files").notNull(),
    error: text("error"),
    // JSON string[] of warnings from the converter.
    warnings: text("warnings").notNull().default("[]"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
    // Converter run time, minutes.
    minutes: real("minutes"),
    // When a part of this upload last arrived (UTC, "2026-12-10 23:05:00"); null until the
    // first one. The daily sweep cancels an upload nothing has arrived for in 7 days.
    activityAt: text("activity_at"),
    // When the daily sweep removed a failed job's uploaded files (30 days after it failed);
    // from then on it can't be retried.
    inputsPurgedAt: text("inputs_purged_at"),
  },
  (t) => [
    index("flight_jobs_site_code").on(t.siteCode),
    // One live upload or conversion per site and date: two at once would race the same packs.
    uniqueIndex("flight_jobs_one_active_per_date")
      .on(t.siteCode, t.dir)
      .where(sql`state IN ('uploading', 'converting')`),
  ],
);

// One row per conversion attempt that has ended, for the owner's Usage panel
// (src/server/attempts.ts, src/server/usage.ts). flight_jobs keeps only its latest attempt's
// time and loses it on a retry, and the job row itself goes when an upload is canceled or
// cleared; these rows are added when an attempt settles and are never deleted.
// `outcome`: done, failed, stalled (the converter stopped responding), canceled (the job was
// removed before its last attempt was recorded) or superseded (a later attempt started first).
// `minutes` is converter run time; null when it is not known. Times are as the job has them.
export const jobAttempts = sqliteTable(
  "job_attempts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    jobId: text("job_id").notNull(),
    siteCode: text("site_code").notNull(),
    dir: text("dir").notNull(),
    attempt: integer("attempt").notNull(),
    startedAt: text("started_at"),
    endedAt: text("ended_at"),
    minutes: real("minutes"),
    outcome: text("outcome", {
      enum: ["done", "failed", "stalled", "canceled", "superseded"],
    }).notNull(),
  },
  (t) => [
    // An attempt is recorded once, whichever part of the app sees it end first.
    uniqueIndex("job_attempts_job_attempt").on(t.jobId, t.attempt),
    index("job_attempts_site_code").on(t.siteCode),
  ],
);

// What each site stores in the bucket, as last counted (src/server/usage.ts). Counting lists
// every object of a site, so it is done by the daily sweep, a few sites at a time, and by the
// owner's "Refresh now"; the Usage panel only reads this. `computedAt` is UTC in the
// database's own form ("2026-12-10 23:05:00").
export const usageCache = sqliteTable("usage_cache", {
  siteCode: text("site_code").primaryKey(),
  bytes: integer("bytes").notNull(),
  objects: integer("objects").notNull(),
  computedAt: text("computed_at").notNull(),
});

// The parts of each file's multipart upload that finished, so an upload can resume.
export const flightJobParts = sqliteTable(
  "flight_job_parts",
  {
    jobId: text("job_id").notNull(),
    fileIndex: integer("file_index").notNull(),
    partNumber: integer("part_number").notNull(),
    etag: text("etag").notNull(),
    size: integer("size").notNull(),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.fileIndex, t.partNumber] })],
);

// Deleted flights, kept for 30 days (src/server/trash.ts). Deleting a flight removes only its
// flight.json from R2 (so it leaves every listing at once) and keeps that file's text here;
// the packs stay where they are. Restoring writes flight.json back. After `purgeAfter`, or when
// an owner deletes it for good, everything under the flight's folder is removed.
// Times are UTC in the database's own form ("2026-12-10 23:05:00").
export const deletedFlights = sqliteTable(
  "deleted_flights",
  {
    id: text("id").primaryKey(),
    siteCode: text("site_code").notNull(),
    dir: text("dir").notNull(),
    // The flight's date and label as its flight.json had them, for the list.
    date: text("date").notNull().default(""),
    label: text("label").notNull().default(""),
    // flight.json exactly as it was.
    flightJson: text("flight_json").notNull(),
    deletedBy: text("deleted_by").notNull(),
    deletedAt: text("deleted_at").notNull(),
    purgeAfter: text("purge_after").notNull(),
    restoredAt: text("restored_at"),
    purgedAt: text("purged_at"),
  },
  (t) => [
    index("deleted_flights_site_code").on(t.siteCode),
    // One flight in the trash per site and date: its packs still sit in the date's folder.
    uniqueIndex("deleted_flights_one_per_date")
      .on(t.siteCode, t.dir)
      .where(sql`restored_at IS NULL AND purged_at IS NULL`),
  ],
);

// ---------- sign-in (src/server/signin.ts). Times here are epoch milliseconds.

// People who can sign in: the owner and their staff. Clients never get a row; they use share
// links. An invited person is a row with state "invited" until their first sign-in.
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(), // lowercase
  name: text("name").notNull().default(""),
  // owner: everything, including accounts. staff: all site work, no account changes.
  role: text("role", { enum: ["owner", "staff"] }).notNull(),
  state: text("state", { enum: ["invited", "active"] })
    .notNull()
    .default("invited"),
  // An invite must be used (a first sign-in) before this time. Null once active.
  inviteExpiresAt: integer("invite_expires_at"),
  // Switched off: cannot sign in, and every request of theirs is refused.
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdBy: text("created_by").notNull(),
  createdAt: integer("created_at").notNull(),
  lastSignInAt: integer("last_sign_in_at"),
  // The newest "What's new" note seen (src/news.ts); null: had an account before there were any.
  newsSeen: integer("news_seen"),
});

// One row per signed-in device. Only the SHA-256 of the cookie's token is stored.
export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    // "code": an emailed code. "recovery": a code issued by the recovery command.
    source: text("source", { enum: ["code", "recovery"] }).notNull(),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [index("sessions_user_id").on(t.userId)],
);

// One-time sign-in codes. Only a hash is stored. `attempts` counts wrong and right tries.
export const signInCodes = sqliteTable(
  "sign_in_codes",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    codeHash: text("code_hash").notNull(),
    // "email": sent to the person. "recovery": issued by the recovery command.
    source: text("source", { enum: ["email", "recovery"] }).notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    usedAt: integer("used_at"),
    // For an emailed code: a hash of the sign-in cookie of the browser that asked for it.
    // Only that browser can try the code. Empty for a recovery code.
    requester: text("requester").notNull().default(""),
  },
  (t) => [index("sign_in_codes_email").on(t.email)],
);

// Browsers a person has signed in from before. Each holds a long-lived cookie; only its hash
// is stored. A known browser has its own allowance of code requests, so a stranger who uses
// up the shared allowance for an email address cannot keep its owner out.
export const knownDevices = sqliteTable(
  "known_devices",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id").notNull(),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at").notNull(),
  },
  (t) => [index("known_devices_user_id").on(t.userId)],
);

// The sign-in log the owner reads. `origin` is coarse on purpose: a country code and a
// shortened network address, never a full address. Codes and tokens are never written here.
export const authEvents = sqliteTable(
  "auth_events",
  {
    id: text("id").primaryKey(),
    at: integer("at").notNull(),
    kind: text("kind").notNull(),
    email: text("email").notNull().default(""),
    // Who did it, when that is someone else (an owner changing an account, "recovery command").
    actor: text("actor").notNull().default(""),
    origin: text("origin").notNull().default(""),
  },
  (t) => [index("auth_events_at").on(t.at)],
);

// Counters that limit code requests and tries: one row per key and time window.
export const rateLimits = sqliteTable(
  "rate_limits",
  {
    key: text("key").primaryKey(),
    windowStart: integer("window_start").notNull(),
    count: integer("count").notNull(),
  },
  // Old counters are cleared by window_start on every code request: without this index that
  // would read the whole table each time.
  (t) => [index("rate_limits_window_start").on(t.windowStart)],
);

// Whether the copy is paused (turned off for non-payment, WET-54): one row while paused,
// none otherwise. Only the copy:pause command writes it; the app reads it on each request
// (src/server/pause.ts). Nothing else is touched, so resuming brings everything back.
export const copyPause = sqliteTable("copy_pause", {
  id: integer("id").primaryKey(),
  pausedAt: integer("paused_at").notNull(),
  note: text("note").notNull().default(""),
});

// Whether the copy is on a free trial: one row while it is, none otherwise. Only the copy:trial
// command writes it. During a trial every new share link works for 30 days (src/server/trial.ts).
// started_at is when the 14 days began: 0 until the first sign-in, which sets it.
export const copyTrial = sqliteTable("copy_trial", {
  id: integer("id").primaryKey(),
  startedAt: integer("started_at").notNull(),
});

// Folders of photos, videos and plans that were removed for good but whose files may still be in
// R2 (src/server/fileRemoval.ts). A row is written with the item's removal and goes once its
// files have gone, so this is normally empty. `prefix`: "sites/<code>/panos/<id>/".
export const fileRemovals = sqliteTable("file_removals", {
  prefix: text("prefix").primaryKey(),
  at: text("at").notNull(),
});

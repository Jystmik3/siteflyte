import type { sites } from "@/db/schema";
import { isFlightKey } from "@/client/lib/dates";
import { CLOSED_MESSAGE, closedAtOf } from "./siteClosed";

// What `site.json` tells the viewer about the site's coordinate system.
// `crs` is the horizontal code plus "+<number>" for an EPSG vertical datum
// (DEMO: "EPSG:6428+6360"); the viewer splits it on "+". All null until the
// site has a system. `heightsWarning`: heights were uploaded with no datum.
export function siteCrsJson(site: typeof sites.$inferSelect): {
  crs: string | null;
  units: string | null;
  vUnits: string | null;
  crsName: string | null;
  vName: string | null;
  proj4: string | null;
  heightsWarning: boolean;
} {
  const vertical = /^EPSG:(\d+)$/.exec(site.vDatum ?? "");
  return {
    crs: site.crsCode ? site.crsCode + (vertical ? `+${vertical[1]}` : "") : null,
    units: site.crsUnit,
    vUnits: site.vUnit,
    crsName: site.crsName,
    vName: site.vName,
    proj4: site.crsProj4,
    heightsWarning: site.vDatum === "none",
  };
}

// ---------- a provisional claim, and resetting the system
//
// The first flight's claim (src/server/converter.ts) writes the site's system before
// anything is published, and names the claiming job in sites.crs_claimed_by. Until that job
// is done the claim is provisional: a first upload that was wrong, failed, was canceled or
// deleted must not lock the site's system for good. releaseCrsClaim is called whenever a job
// ends or a deleted flight is removed for good, and by the daily sweep.

type Env = { DB: D1Database; files: R2Bucket };

const CLEAR = `crs_code = NULL, crs_name = NULL, crs_wkt = NULL, crs_proj4 = NULL, crs_unit = NULL,
  v_datum = NULL, v_name = NULL, v_unit = NULL, dsm_grid = NULL, crs_claimed_by = NULL`;
const NO_TRASH = `NOT EXISTS (SELECT 1 FROM deleted_flights d WHERE d.site_code = sites.code
  AND d.restored_at IS NULL AND d.purged_at IS NULL)`;
// DXF plans (even deleted ones, which can be restored) and project coordinates are in the
// site's system: while any exist, the system must not change under them (WET-75).
const NO_DRAWINGS = `NOT EXISTS (SELECT 1 FROM overlays o WHERE o.site_code = sites.code AND o.kind = 'dxf')
  AND NOT EXISTS (SELECT 1 FROM project_coords p WHERE p.site_code = sites.code)`;
const noJobs = (states: string) =>
  `NOT EXISTS (SELECT 1 FROM flight_jobs j WHERE j.site_code = sites.code AND j.state IN (${states}))`;

/** Does the site have a published flight (a flight.json in one of its date folders)? */
export async function hasLiveFlight(files: R2Bucket, code: string): Promise<boolean> {
  const prefix = `sites/${code.toLowerCase()}/`;
  let cursor: string | undefined;
  do {
    const page = await files.list({ prefix, delimiter: "/", cursor });
    for (const folder of page.delimitedPrefixes)
      if (isFlightKey(folder.slice(prefix.length, -1)) && (await files.head(`${folder}flight.json`))) return true;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return false;
}

/**
 * Settles a provisional claim. "confirmed": the claiming job is done, the system stays.
 * "cleared": that job failed, was canceled or is gone, and the site has no flight, live or in
 * the trash, and no conversion running (one would publish in the old system): the system is
 * removed, so the next upload sets it. "kept": nothing to do yet.
 */
export async function releaseCrsClaim(env: Env, site: string): Promise<"kept" | "confirmed" | "cleared"> {
  const code = site.toUpperCase();
  const row = await env.DB.prepare(`SELECT crs_claimed_by AS job FROM sites WHERE code = ?`)
    .bind(code)
    .first<{ job: string | null }>();
  if (!row?.job) return "kept";
  const job = await env.DB.prepare(`SELECT state FROM flight_jobs WHERE id = ?`).bind(row.job).first<{ state: string }>();
  if (job?.state === "done") {
    await env.DB.prepare(`UPDATE sites SET crs_claimed_by = NULL WHERE code = ? AND crs_claimed_by = ?`)
      .bind(code, row.job)
      .run();
    return "confirmed";
  }
  if (job?.state === "uploading" || job?.state === "converting") return "kept";
  if (await hasLiveFlight(env.files, code)) return "kept";
  const cleared = await env.DB.prepare(
    `UPDATE sites SET ${CLEAR} WHERE code = ? AND crs_claimed_by = ? AND ${NO_TRASH} AND ${NO_DRAWINGS} AND ${noJobs("'converting'")} RETURNING code`,
  )
    .bind(code, row.job)
    .first();
  return cleared ? "cleared" : "kept";
}

/** May the owner reset this site's system now: the site is open, with no flight, live or in the trash, and no upload or conversion under way. */
export async function canResetCrs(env: Env, site: string): Promise<boolean> {
  const code = site.toUpperCase();
  const free = await env.DB.prepare(
    `SELECT 1 FROM sites WHERE code = ? AND closed_at IS NULL AND crs_code IS NOT NULL AND ${NO_TRASH} AND ${NO_DRAWINGS} AND ${noJobs("'uploading', 'converting'")}`,
  )
    .bind(code)
    .first();
  return Boolean(free) && !(await hasLiveFlight(env.files, code));
}

/**
 * "Reset coordinate system" (owner): removes the site's system so the next flight sets it.
 * Only while the site is open and has no flight, live or in the trash, and nothing uploading or converting;
 * checked here, whatever the page offered.
 */
export async function resetSiteCrs(env: Env, site: string): Promise<void> {
  const code = site.toUpperCase();
  const refuse =
    "The coordinate system can only be reset while the site has no flights, none in Recently deleted, no DXF plans or project coordinates, and no upload or conversion under way.";
  if (await closedAtOf(env.DB, code)) throw new Error(CLOSED_MESSAGE);
  if (await hasLiveFlight(env.files, code)) throw new Error(refuse);
  const done = await env.DB.prepare(
    `UPDATE sites SET ${CLEAR} WHERE code = ? AND closed_at IS NULL AND ${NO_TRASH} AND ${NO_DRAWINGS} AND ${noJobs("'uploading', 'converting'")} RETURNING code`,
  )
    .bind(code)
    .first();
  if (!done) throw new Error(refuse);
}

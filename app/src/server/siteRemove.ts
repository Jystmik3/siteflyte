// Removing a site for good (owner, on its Manage page). Only an empty, open site can go: no
// flight, photo, panorama, video or plan on it, and nothing uploading or converting. So a site
// with a client's data on it is never lost to one click; its contents are deleted first, each
// with its own 30-day way back.
//
// What goes with the site: its share links, markups, logo, coordinate system, finished and
// failed upload records, uploads that were never finished, and whatever is still in "Recently
// deleted". What stays: site_events (with a "removed" row added), so the count of sites for a
// past month (scripts/sites-lib.mjs) is the same after a site is gone, and job_attempts.
//
// The database goes first, in one batch: from then on every address of the site answers 404.
// Then its files. If that is cut short, the daily sweep finishes it (clearRemovedSites), and so
// does adding a site with the same code (clearLeftovers).
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import { removeJob } from "./flights";
import { CLOSED_MESSAGE, dbTime } from "./siteClosed";
import { hasLiveFlight } from "./siteCrs";
import { deletePrefix, Refused } from "./trash";
import { abortUpload, piecesFile } from "./uploadPieces";

type Env = { DB: D1Database; files: R2Bucket; CONVERTER_KEY?: string; CONVERTER_URL?: string };

const DAY_MS = 86_400_000;
const filesOf = (code: string) => `sites/${code.toLowerCase()}/`;

/** What still stands in the way of removing a site, in words; empty when it can go. */
export async function removeBlockers(env: Pick<Env, "DB" | "files">, site: string): Promise<string[]> {
  const code = site.toUpperCase();
  const n = await env.DB.prepare(
    `SELECT
       (SELECT count(*) FROM panoramas WHERE site_code = ?1 AND deleted_at IS NULL AND ready = 1) AS media,
       (SELECT count(*) FROM overlays WHERE site_code = ?1 AND deleted_at IS NULL AND ready = 1) AS plans,
       (SELECT count(*) FROM flight_jobs WHERE site_code = ?1 AND state IN ('uploading', 'converting')) AS busy`,
  )
    .bind(code)
    .first<{ media: number; plans: number; busy: number }>();
  const out: string[] = [];
  if (await hasLiveFlight(env.files, code)) out.push("flights");
  if (n?.busy) out.push("a flight uploading or converting");
  if (n?.media) out.push(n.media === 1 ? "1 photo, panorama or video" : `${n.media} photos, panoramas or videos`);
  if (n?.plans) out.push(n.plans === 1 ? "1 plan" : `${n.plans} plans`);
  return out;
}

/** "flights, 3 plans and a flight uploading" */
const inWords = (list: string[]) =>
  list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : (list[0] ?? "");

const refusal = (blockers: string[]) =>
  new Refused(`This site can't be removed yet: it still has ${inWords(blockers)}. Delete or cancel what is on it first.`);

/**
 * Removes an empty site for good. Throws Refused, with nothing changed, if there is no such
 * site, it is closed, or something is still on it. `filesLeft` is true when its files could not
 * all be deleted now; the daily sweep does it then.
 */
export async function removeSite(env: Env, site: string, by: string, now = new Date()): Promise<{ filesLeft: boolean }> {
  const code = site.toUpperCase();
  const row = await env.DB.prepare(`SELECT closed_at FROM sites WHERE code = ?`)
    .bind(code)
    .first<{ closed_at: string | null }>();
  if (!row) throw new Refused("That site no longer exists.", 404);
  if (row.closed_at) throw new Refused(CLOSED_MESSAGE);
  const blockers = await removeBlockers(env, code);
  if (blockers.length) throw refusal(blockers);

  // Uploads left open: canceled flight uploads whose clean-up was cut short, and videos or tiles never finished.
  const db = drizzle(env.DB, { schema });
  const canceled = await db
    .select()
    .from(schema.flightJobs)
    .where(and(eq(schema.flightJobs.siteCode, code), eq(schema.flightJobs.state, "canceled")));
  for (const job of canceled) await removeJob(env, db, job);
  const open = await env.DB.prepare(
    `SELECT 'panos' AS folder, kind, id, upload_id FROM panoramas WHERE site_code = ?1 AND upload_id IS NOT NULL
     UNION ALL SELECT 'overlays', 'plan', id, upload_id FROM overlays WHERE site_code = ?1 AND upload_id IS NOT NULL`,
  )
    .bind(code)
    .all<{ folder: string; kind: string; id: string; upload_id: string }>();

  // Checked again in the statements themselves, so something added right now keeps the site.
  const empty = `code = ?1 AND closed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM flight_jobs WHERE site_code = ?1 AND state IN ('uploading', 'converting'))
    AND NOT EXISTS (SELECT 1 FROM panoramas WHERE site_code = ?1 AND deleted_at IS NULL AND ready = 1)
    AND NOT EXISTS (SELECT 1 FROM overlays WHERE site_code = ?1 AND deleted_at IS NULL AND ready = 1)`;
  // The rest go only if the site itself just did.
  const gone = `NOT EXISTS (SELECT 1 FROM sites WHERE code = ?1)`;
  const [, removed] = await env.DB.batch<{ code: string }>([
    env.DB.prepare(
      `INSERT INTO site_events (site_code, kind, at, by) SELECT code, 'removed', ?2, ?3 FROM sites WHERE ${empty}`,
    ).bind(code, dbTime(now), by),
    env.DB.prepare(`DELETE FROM sites WHERE ${empty} RETURNING code`).bind(code),
    env.DB.prepare(
      `DELETE FROM flight_job_parts WHERE job_id IN (SELECT id FROM flight_jobs WHERE site_code = ?1) AND ${gone}`,
    ).bind(code),
    ...["flight_jobs", "deleted_flights", "panoramas", "overlays", "project_coords", "markups", "share_links", "site_members", "usage_cache"].map(
      (table) => env.DB.prepare(`DELETE FROM ${table} WHERE site_code = ?1 AND ${gone}`).bind(code),
    ),
  ]);
  if (!removed.results.length) {
    const left = await removeBlockers(env, code);
    throw left.length ? refusal(left) : new Refused("This site changed just now. Reload the page and try again.");
  }

  try {
    for (const u of open.results)
      await abortUpload(env, `${filesOf(code)}${u.folder}/${u.id}/${piecesFile(u.kind)}`, u.upload_id);
    await deletePrefix(env, filesOf(code));
    return { filesLeft: false };
  } catch (e) {
    console.error(`remove ${code}: its files are left to the daily clean-up: ${e instanceof Error ? e.message : e}`);
    return { filesLeft: true };
  }
}

/** Removed sites whose code is not in use again, newest first. */
const REMOVED = `SELECT e.site_code AS code FROM site_events e
  WHERE e.kind = 'removed' AND NOT EXISTS (SELECT 1 FROM sites s WHERE s.code = e.site_code)`;

/** The daily sweep's part: files still there of sites removed in the last 30 days. */
export async function clearRemovedSites(env: Pick<Env, "DB" | "files">, now: Date, cap: number) {
  const rows = await env.DB.prepare(`${REMOVED} AND e.at >= ? GROUP BY e.site_code ORDER BY max(e.at) DESC LIMIT ?`)
    .bind(dbTime(new Date(now.getTime() - 30 * DAY_MS)), cap)
    .all<{ code: string }>();
  let objects = 0;
  for (const { code } of rows.results) {
    // Asked again right before: the code may have been used for a new site since the list was read.
    if (await env.DB.prepare(`SELECT 1 FROM sites WHERE code = ?`).bind(code).first()) continue;
    objects += await deletePrefix(env, filesOf(code));
  }
  return { sites: rows.results.length, objects };
}

/** Before a site is added: nothing of a removed site with the same code may show up in it. */
export async function clearLeftovers(env: Pick<Env, "DB" | "files">, site: string): Promise<void> {
  const code = site.toUpperCase();
  if (await env.DB.prepare(`${REMOVED} AND e.site_code = ? LIMIT 1`).bind(code).first()) await deletePrefix(env, filesOf(code));
}

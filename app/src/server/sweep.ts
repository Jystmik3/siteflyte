import { and, asc, eq, gte, isNull, lt, lte } from "drizzle-orm";
import { isFlightKey } from "@/client/lib/dates";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import { deleteRow, itemFolder, removeFiles, retryRemovals } from "./fileRemoval";
import { jobPrefix, refreshView, removeJob } from "./flights";
import { purgeDeletedItems } from "./itemTrash";
import { dbTime } from "./siteClosed";
import { releaseCrsClaim } from "./siteCrs";
import { clearRemovedSites } from "./siteRemove";
import { deletePrefix, fromDbTime, packNames, purgeFlight, Refused } from "./trash";
import { abortUpload, piecesFile } from "./uploadPieces";
import { refreshUsage } from "./usage";

/*
 * The daily clean-up, run by a Cron Trigger (wrangler.jsonc "triggers", entry.worker.ts):
 *
 *   1 conversions   settles `converting` jobs whose converter finished or stopped (otherwise
 *                   that only happens when someone has the Manage page open)
 *   2 uploads       cancels uploads nothing has arrived for in 7 days, so the date is free
 *   3 failed        removes the uploaded files of jobs that failed over 30 days ago (the row
 *                   stays and says so; Retry is then refused)
 *   4 deleted       removes flights that have been in the trash for 30 days
 *   5 packs         removes pack files in a date's folder that its flight no longer names
 *   6 media         removes photos, panoramas, videos and plans whose upload never finished,
 *                   and aborts the uploads in pieces they left open
 *   7 systems       settles provisional coordinate-system claims (src/server/siteCrs.ts)
 *   8 leftovers     files of photos, videos and plans already removed for good that could not be
 *                   deleted at the time (src/server/fileRemoval.ts)
 *   9 items         removes photos, panoramas, videos, plans and markups deleted over 30 days
 *                   ago (src/server/itemTrash.ts)
 *  10 removed       files left behind by a site that was removed (src/server/siteRemove.ts)
 *  11 usage         recounts what a few sites store, oldest count first, for the owner's
 *                   Usage panel (src/server/usage.ts)
 *
 * Every job handles a capped number of rows and objects per run and carries on the next day,
 * so one run stays well inside a Worker's limits. Every job is safe to run twice: each step
 * either is conditional in the database or deletes what is already gone. One job failing
 * doesn't stop the others. Each logs one line.
 */

type Env = { DB: D1Database; files: R2Bucket; CONVERTER_KEY?: string; CONVERTER_URL?: string };
type Db = ReturnType<typeof drizzle<typeof schema>>;

const DAY_MS = 86_400_000;
const ABANDONED_MS = 7 * DAY_MS;
const FAILED_MS = 30 * DAY_MS;
const ORPHAN_MS = 7 * DAY_MS;
const UNFINISHED_MEDIA_MS = 7 * DAY_MS;

// Per run.
export const CAPS = {
  settle: 25,
  uploads: 5,
  failed: 10,
  purge: 10,
  packDirs: 60,
  packObjects: 2000,
  media: 25,
  systems: 20,
  leftovers: 50,
  items: 25,
  removedSites: 20,
  usageSites: 20,
  usageObjects: 100_000,
};

const INPUTS_GONE =
  "Its uploaded files were removed 30 days after it failed, so it can't be retried. Upload the flight again.";

export type SweepSummary = Record<string, Record<string, number> | { error: string }>;

export async function runSweep(env: Env, now = new Date()): Promise<SweepSummary> {
  const db = drizzle(env.DB, { schema });
  const jobs: [string, () => Promise<Record<string, number>>][] = [
    ["conversions", () => settleConversions(env, db)],
    ["uploads", () => cancelAbandonedUploads(env, db, now)],
    ["failed", () => dropFailedInputs(env, db, now)],
    ["deleted", () => purgeDeletedFlights(env, db, now)],
    ["packs", () => removeOrphanPacks(env, now)],
    ["media", () => removeUnfinishedMedia(env, now)],
    ["systems", () => settleCrsClaims(env)],
    ["leftovers", () => retryRemovals(env, CAPS.leftovers)],
    ["items", () => purgeDeletedItems(env, now, CAPS.items)],
    ["removed", () => clearRemovedSites(env, now, CAPS.removedSites)],
    ["usage", () => refreshUsage(env.DB, env.files, { sites: CAPS.usageSites, objects: CAPS.usageObjects }, now)],
  ];
  const summary: SweepSummary = {};
  for (const [name, job] of jobs) {
    try {
      const counts = await job();
      summary[name] = counts;
      console.log(
        `sweep ${name}: ${Object.entries(counts)
          .map(([k, v]) => `${k} ${v}`)
          .join(", ")}`,
      );
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      summary[name] = { error };
      console.error(`sweep ${name}: failed: ${error}`);
    }
  }
  return summary;
}

/** 1. Converting jobs: the same check the Manage page's poll makes (flights.ts jobView). */
async function settleConversions(env: Env, db: Db) {
  const rows = await db
    .select()
    .from(schema.flightJobs)
    .where(eq(schema.flightJobs.state, "converting"))
    .orderBy(asc(schema.flightJobs.startedAt))
    .limit(CAPS.settle);
  let settled = 0;
  for (const row of rows)
    if ((await refreshView(env, db, row, [])).state !== "converting") settled++;
  return { looked: rows.length, settled };
}

/** 2. Uploads nothing has arrived for in 7 days, and cancels that were cut short. */
async function cancelAbandonedUploads(env: Env, db: Db, now: Date) {
  const before = dbTime(new Date(now.getTime() - ABANDONED_MS));
  // Marked canceled only if still idle: a part that arrives right now keeps the upload.
  const canceled = await env.DB.prepare(
    `UPDATE flight_jobs SET state = 'canceled' WHERE id IN (
       SELECT id FROM flight_jobs WHERE state = 'uploading' AND COALESCE(activity_at, created_at) < ?
       ORDER BY created_at LIMIT ?) RETURNING id`,
  )
    .bind(before, CAPS.uploads)
    .all<{ id: string }>();
  // Also jobs an earlier cancel (by a person or this sweep) marked but didn't finish removing.
  const rows = await db
    .select()
    .from(schema.flightJobs)
    .where(eq(schema.flightJobs.state, "canceled"))
    .limit(CAPS.uploads * 2);
  for (const row of rows) await removeJob(env, db, row);
  return { abandoned: canceled.results.length, removed: rows.length };
}

/** A stored time in either form the app writes ("2026-12-10 23:05:00" or ISO). */
const timeOf = (s: string | null) =>
  !s ? NaN : s.includes("T") ? Date.parse(s) : fromDbTime(s);

/** 3. Jobs that failed over 30 days ago: their raw files go, the row stays. */
async function dropFailedInputs(env: Env, db: Db, now: Date) {
  const cutoff = now.getTime() - FAILED_MS;
  const rows = await db
    .select()
    .from(schema.flightJobs)
    .where(
      and(
        eq(schema.flightJobs.state, "failed"),
        isNull(schema.flightJobs.inputsPurgedAt),
      ),
    )
    .orderBy(asc(schema.flightJobs.createdAt))
    .limit(CAPS.failed * 5);
  let jobs = 0;
  let objects = 0;
  for (const row of rows) {
    if (jobs >= CAPS.failed) break;
    const failedAt = timeOf(row.finishedAt ?? row.startedAt ?? row.createdAt);
    if (!(failedAt < cutoff)) continue;
    // Marked first, and only while still failed: a Retry that just started keeps its files.
    const [marked] = await db
      .update(schema.flightJobs)
      .set({
        inputsPurgedAt: dbTime(now),
        error: `${row.error ?? "The conversion failed."} ${INPUTS_GONE}`,
      })
      .where(
        and(
          eq(schema.flightJobs.id, row.id),
          eq(schema.flightJobs.state, "failed"),
          eq(schema.flightJobs.attempt, row.attempt),
          isNull(schema.flightJobs.inputsPurgedAt),
        ),
      )
      .returning({ id: schema.flightJobs.id });
    if (!marked) continue;
    objects += await deletePrefix(env, jobPrefix(row.siteCode, row.id));
    await db
      .delete(schema.flightJobParts)
      .where(eq(schema.flightJobParts.jobId, row.id));
    jobs++;
  }
  // A run cut short between marking and deleting: go over the last days' again (nothing
  // to delete when it wasn't).
  const recent = await db
    .select({ id: schema.flightJobs.id, siteCode: schema.flightJobs.siteCode })
    .from(schema.flightJobs)
    .where(
      and(
        eq(schema.flightJobs.state, "failed"),
        gte(schema.flightJobs.inputsPurgedAt, dbTime(new Date(now.getTime() - 3 * DAY_MS))),
        lt(schema.flightJobs.inputsPurgedAt, dbTime(now)),
      ),
    )
    .limit(CAPS.failed);
  for (const row of recent)
    objects += await deletePrefix(env, jobPrefix(row.siteCode, row.id));
  return { jobs, objects };
}

/** 4. Flights whose 30 days in the trash are over. */
async function purgeDeletedFlights(env: Env, db: Db, now: Date) {
  const rows = await db
    .select()
    .from(schema.deletedFlights)
    .where(
      and(
        isNull(schema.deletedFlights.restoredAt),
        isNull(schema.deletedFlights.purgedAt),
        lte(schema.deletedFlights.purgeAfter, dbTime(now)),
      ),
    )
    .orderBy(asc(schema.deletedFlights.purgeAfter))
    .limit(CAPS.purge);
  let flights = 0;
  let objects = 0;
  let skipped = 0;
  for (const row of rows) {
    try {
      const n = await purgeFlight(env, db, row, now);
      if (n === null) continue;
      flights++;
      objects += n;
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      // The date has a live flight or a conversion: left for a person to sort out.
      skipped++;
    }
  }
  return { flights, objects, skipped };
}

const PACK_FILE = /^([a-z0-9]{1,8})\.(json|\d{3})$/;

/**
 * 5. Pack files a date's flight doesn't name (left by a failed attempt, or by a replaced
 * flight whose clean-up was cut short), once they are 7 days old. Only where it is certain:
 * a date with an upload or conversion under way, or with its flight in the trash, is skipped;
 * so is a date with no flight.json, unless its flight was deleted for good, in which case
 * whatever that removal left behind goes. Starts at a different site and date each day, so
 * every folder gets its turn.
 */
async function removeOrphanPacks(env: Env, now: Date) {
  const key = (site: string, dir: string) => `${site.toUpperCase()}/${dir}`;
  const busy = new Set(
    (
      await env.DB.prepare(
        `SELECT site_code, dir FROM flight_jobs WHERE state IN ('uploading', 'converting')`,
      ).all<{ site_code: string; dir: string }>()
    ).results.map((r) => key(r.site_code, r.dir)),
  );
  const trashed = new Set<string>();
  const purged = new Map<string, number>();
  const trash = await env.DB.prepare(
    `SELECT site_code, dir, purged_at FROM deleted_flights WHERE restored_at IS NULL`,
  ).all<{ site_code: string; dir: string; purged_at: string | null }>();
  for (const r of trash.results) {
    const k = key(r.site_code, r.dir);
    if (r.purged_at === null) trashed.add(k);
    else purged.set(k, Math.max(purged.get(k) ?? 0, fromDbTime(r.purged_at)));
  }
  const sites = (
    await env.DB.prepare(`SELECT code FROM sites ORDER BY code`).all<{ code: string }>()
  ).results.map((r) => r.code.toLowerCase());

  const day = Math.floor(now.getTime() / DAY_MS);
  const old = now.getTime() - ORPHAN_MS;
  let dirs = 0;
  let objects = 0;
  for (let s = 0; s < sites.length && dirs < CAPS.packDirs && objects < CAPS.packObjects; s++) {
    const site = sites[(day + s) % sites.length];
    const prefix = `sites/${site}/`;
    const folders: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await env.files.list({ prefix, delimiter: "/", cursor });
      for (const f of page.delimitedPrefixes)
        if (isFlightKey(f.slice(prefix.length, -1))) folders.push(f);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    folders.sort();
    for (let d = 0; d < folders.length && dirs < CAPS.packDirs && objects < CAPS.packObjects; d++) {
      const folder = folders[(day + d) % folders.length];
      const dir = folder.slice(prefix.length, -1);
      const k = key(site, dir);
      if (busy.has(k) || trashed.has(k)) continue;
      dirs++;
      const flight = await env.files.get(`${folder}flight.json`);
      let named: Set<string> | null = null;
      if (flight) {
        const text = await flight.text();
        const packs = packNames(text);
        let entryDir: unknown;
        try {
          entryDir = (JSON.parse(text) as { dir?: unknown }).dir;
        } catch {
          // Not a flight.json this code understands: leave the folder alone.
        }
        if (!packs || entryDir !== dir) continue;
        named = new Set(packs);
      } else if (!purged.has(k)) {
        continue; // no flight and no record of one: nothing is certain here
      }
      const removedAt = purged.get(k) ?? 0;
      const gone: string[] = [];
      let page: string | undefined;
      do {
        const list = await env.files.list({ prefix: folder, cursor: page, limit: 1000 });
        for (const o of list.objects) {
          const at = o.uploaded.getTime();
          if (!(at < old)) continue;
          if (named) {
            const m = PACK_FILE.exec(o.key.slice(folder.length));
            if (m && m[1] !== "flight" && !named.has(m[1])) gone.push(o.key);
          } else if (at < removedAt) {
            gone.push(o.key);
          }
        }
        page = list.truncated ? list.cursor : undefined;
      } while (page);
      const take = gone.slice(0, CAPS.packObjects - objects);
      for (let i = 0; i < take.length; i += 1000) await env.files.delete(take.slice(i, i + 1000));
      objects += take.length;
    }
  }
  return { folders: dirs, objects };
}

/**
 * 6. Photos, panoramas, videos and plans never marked ready, a week after they were started.
 * An upload in pieces that was left open is aborted, so R2 drops the pieces it still holds.
 */
async function removeUnfinishedMedia(env: Env, now: Date) {
  const before = dbTime(new Date(now.getTime() - UNFINISHED_MEDIA_MS));
  const counts: Record<string, number> = {};
  let aborted = 0;
  for (const table of ["panoramas", "overlays"] as const) {
    const rows = await env.DB.prepare(
      `SELECT id, site_code FROM ${table} WHERE ready = 0 AND created_at < ? ORDER BY created_at LIMIT ?`,
    )
      .bind(before, CAPS.media)
      .all<{ id: string; site_code: string }>();
    let n = 0;
    for (const r of rows.results) {
      // The row first, and not if it was marked ready in the meantime.
      const gone = await deleteRow(env, table, { site: r.site_code, id: r.id }, "ready = 0", [], now);
      if (!gone) continue;
      const prefix = itemFolder(table, r.site_code, r.id);
      const uploadId = typeof gone.upload_id === "string" ? gone.upload_id : null;
      if (await abortUpload(env, `${prefix}${piecesFile(gone.kind)}`, uploadId)) aborted++;
      await removeFiles(env, prefix);
      n++;
    }
    counts[table] = n;
  }
  counts.uploadsAborted = aborted;
  return counts;
}

/** 7. Provisional coordinate-system claims whose job has ended (src/server/siteCrs.ts). */
async function settleCrsClaims(env: Env) {
  const rows = await env.DB.prepare(
    `SELECT code FROM sites WHERE crs_claimed_by IS NOT NULL ORDER BY code LIMIT ?`,
  )
    .bind(CAPS.systems)
    .all<{ code: string }>();
  const counts = { looked: rows.results.length, confirmed: 0, cleared: 0 };
  for (const r of rows.results) {
    const result = await releaseCrsClaim(env, r.code);
    if (result !== "kept") counts[result]++;
  }
  return counts;
}

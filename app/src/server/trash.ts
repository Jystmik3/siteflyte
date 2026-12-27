import { and, desc, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import { CLOSED_MESSAGE, closedAtOf, dbTime } from "./siteClosed";
import { releaseCrsClaim } from "./siteCrs";

/*
 * Deleted flights: a trash with a 30-day way back, without copying anything large.
 *
 *   delete   flight.json's text goes into deleted_flights, then only flight.json is removed
 *            from R2. Every listing reads flight.json, so the flight is gone from all of them
 *            at once; its packs stay in `sites/<code>/<yyyymmdd>/`.
 *   restore  (owner) flight.json is written back, if no flight is live under its key and the
 *            packs it names are still there.
 *   purge    (owner: "Delete permanently", or the daily sweep after 30 days) everything under
 *            the date's folder is removed.
 *
 * A flight in the trash keeps its key: no new upload or conversion may use that folder
 * (flights.ts, converter.ts), since other objects under it could collide. A new upload for
 * the same date gets the next free key instead ("-02" and so on).
 */

type Env = { DB: D1Database; files: R2Bucket };
type Db = ReturnType<typeof drizzle<typeof schema>>;
export type TrashRow = typeof schema.deletedFlights.$inferSelect;

export const KEEP_DAYS = 30;
const DAY_MS = 86_400_000;

/** Something the person asked for can't be done; `message` is for them. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

const folder = (site: string, dir: string) =>
  `sites/${site.toLowerCase()}/${dir}/`;

/** "2026-12-10 23:05:00" (UTC, as the database writes it) as a time. */
export const fromDbTime = (s: string) => Date.parse(`${s.replace(" ", "T")}Z`);

/** Whole days until the flight is removed for good (0 = at the next daily clean-up). */
export function daysLeft(purgeAfter: string, now: number): number {
  return Math.max(0, Math.ceil((fromDbTime(purgeAfter) - now) / DAY_MS));
}

/** The pack names a flight.json lists (the same rule as the reader in data.ts). */
export function packNames(flightJson: string): string[] | null {
  try {
    const { packs } = JSON.parse(flightJson) as { packs?: unknown };
    if (!Array.isArray(packs)) return null;
    return packs.filter(
      (p): p is string => typeof p === "string" && /^[a-z0-9]{1,8}$/.test(p),
    );
  } catch {
    return null;
  }
}

/** Deletes every object under a prefix. Returns how many there were. */
export async function deletePrefix(
  env: Pick<Env, "files">,
  prefix: string,
): Promise<number> {
  let n = 0;
  let cursor: string | undefined;
  do {
    const list = await env.files.list({ prefix, cursor, limit: 1000 });
    const keys = list.objects.map((o) => o.key);
    if (keys.length) await env.files.delete(keys);
    n += keys.length;
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
  return n;
}

const active = and(
  isNull(schema.deletedFlights.restoredAt),
  isNull(schema.deletedFlights.purgedAt),
);

/** The flight in the trash for this site and date, if there is one. */
export function trashedFlight(db: Db, site: string, dir: string) {
  return db.query.deletedFlights.findFirst({
    where: and(
      eq(schema.deletedFlights.siteCode, site.toUpperCase()),
      eq(schema.deletedFlights.dir, dir),
      active,
    ),
  });
}

/** What to tell someone who uploads to a date whose flight is in the trash. */
export const TRASHED_MESSAGE = (date: string) =>
  `The ${date} flight was deleted and can still be restored. An owner can restore it or delete it permanently under "Recently deleted" on the site's Manage page; then upload again.`;

/** A site's flights in the trash, newest first. */
export async function listTrash(db: Db, site: string, now = Date.now()) {
  const rows = await db
    .select()
    .from(schema.deletedFlights)
    .where(and(eq(schema.deletedFlights.siteCode, site.toUpperCase()), active))
    .orderBy(desc(schema.deletedFlights.deletedAt));
  return rows.map((r) => ({
    id: r.id,
    dir: r.dir,
    date: r.date,
    label: r.label,
    deletedBy: r.deletedBy,
    deletedAt: r.deletedAt,
    purgeAfter: r.purgeAfter,
    daysLeft: daysLeft(r.purgeAfter, now),
  }));
}

/** A D1 "UNIQUE constraint failed" error, possibly wrapped by Drizzle. */
export function isUniqueViolation(e: unknown): boolean {
  for (let c: unknown = e, i = 0; c && i < 5; i++) {
    if (/UNIQUE constraint failed/i.test(String((c as Error).message ?? c))) return true;
    c = (c as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Moves a published flight to the trash: keeps flight.json's text, then removes only
 * flight.json. Never while the flight is being converted.
 */
export async function trashFlight(
  env: Env,
  db: Db,
  site: string,
  dir: string,
  by: string,
  now = new Date(),
): Promise<TrashRow> {
  const code = site.toUpperCase();
  const running = await db.query.flightJobs.findFirst({
    where: and(
      eq(schema.flightJobs.siteCode, code),
      eq(schema.flightJobs.dir, dir),
      eq(schema.flightJobs.state, "converting"),
    ),
  });
  if (running)
    throw new Refused("This flight is being converted. Wait for it to finish.");
  const key = `${folder(code, dir)}flight.json`;
  const already =
    "This flight is already deleted. An owner can restore it or delete it permanently on the site's Manage page.";
  const obj = await env.files.get(key);
  if (!obj) {
    if (await trashedFlight(db, code, dir)) throw new Refused(already);
    throw new Refused("Not found", 404);
  }
  const flightJson = await obj.text();
  let entry: { date?: unknown; label?: unknown } = {};
  try {
    entry = (JSON.parse(flightJson) ?? {}) as typeof entry;
  } catch {
    // Kept as it is: restoring puts back exactly what was there.
  }
  let row: TrashRow;
  try {
    [row] = await db
      .insert(schema.deletedFlights)
      .values({
        id: crypto.randomUUID(),
        siteCode: code,
        dir,
        date: typeof entry.date === "string" ? entry.date.slice(0, 40) : "",
        label: typeof entry.label === "string" ? entry.label.slice(0, 200) : "",
        flightJson,
        deletedBy: by,
        deletedAt: dbTime(now),
        purgeAfter: dbTime(new Date(now.getTime() + KEEP_DAYS * DAY_MS)),
      })
      .returning();
  } catch (e) {
    if (isUniqueViolation(e)) throw new Refused(already);
    throw e;
  }
  try {
    await env.files.delete(key);
  } catch (e) {
    // Still live: don't leave it in the trash as well.
    await db
      .delete(schema.deletedFlights)
      .where(eq(schema.deletedFlights.id, row.id));
    throw e;
  }
  return row;
}

async function findTrash(db: Db, site: string, id: string) {
  const row = await db.query.deletedFlights.findFirst({
    where: and(
      eq(schema.deletedFlights.id, id),
      eq(schema.deletedFlights.siteCode, site.toUpperCase()),
    ),
  });
  if (!row || row.purgedAt)
    throw new Refused("That flight is no longer in the trash.", 404);
  return row;
}

/** Sets restored_at or purged_at on a flight that is still in the trash; false if it no longer is. */
async function claim(
  db: Db,
  id: string,
  set: { restoredAt: string } | { purgedAt: string },
): Promise<boolean> {
  const [row] = await db
    .update(schema.deletedFlights)
    .set(set)
    .where(and(eq(schema.deletedFlights.id, id), active))
    .returning({ id: schema.deletedFlights.id });
  return Boolean(row);
}

/**
 * Puts a deleted flight back: writes its flight.json again. Refused on a closed site, when
 * its key has a live flight, or when a pack it names is no longer there.
 */
export async function restoreFlight(
  env: Env,
  db: Db,
  site: string,
  id: string,
  now = new Date(),
): Promise<void> {
  const row = await findTrash(db, site, id);
  if (row.restoredAt) return;
  if (await closedAtOf(env.DB, row.siteCode)) throw new Refused(CLOSED_MESSAGE);
  const prefix = folder(row.siteCode, row.dir);
  const key = `${prefix}flight.json`;
  const live = await env.files.get(key);
  // Written back before, but the row wasn't marked: it is the same flight.
  const same = live ? (await live.text()) === row.flightJson : false;
  if (live && !same)
    throw new Refused(
      "This date has a flight again, so the deleted one can't be put back.",
    );
  const packs = packNames(row.flightJson);
  if (!packs)
    throw new Refused("This flight's record can't be read, so it can't be restored.");
  for (const p of packs) {
    // Each pack's index and its first piece.
    const [index, first] = await Promise.all([
      env.files.head(`${prefix}${p}.json`),
      env.files.head(`${prefix}${p}.000`),
    ]);
    if (!index || !first)
      throw new Refused(
        "Some of this flight's files are no longer there, so it can't be restored.",
      );
  }
  // Marked first: restore and purge can't both win.
  const at = dbTime(now);
  if (!(await claim(db, row.id, { restoredAt: at })))
    throw new Refused("That flight is no longer in the trash.", 404);
  if (same) return;
  try {
    await env.files.put(key, row.flightJson, {
      httpMetadata: { contentType: "application/json" },
    });
  } catch (e) {
    await db
      .update(schema.deletedFlights)
      .set({ restoredAt: null })
      .where(
        and(
          eq(schema.deletedFlights.id, row.id),
          eq(schema.deletedFlights.restoredAt, at),
        ),
      );
    throw e;
  }
}

/**
 * Removes a flight in the trash for good: everything under its date's folder. Returns how many
 * objects went, or null when it was no longer in the trash. Refused if the date somehow has a
 * live flight or a conversion running.
 */
export async function purgeFlight(
  env: Env,
  db: Db,
  row: TrashRow,
  now = new Date(),
): Promise<number | null> {
  if (row.restoredAt || row.purgedAt) return null;
  const prefix = folder(row.siteCode, row.dir);
  const busy = await db.query.flightJobs.findFirst({
    where: and(
      eq(schema.flightJobs.siteCode, row.siteCode),
      eq(schema.flightJobs.dir, row.dir),
      eq(schema.flightJobs.state, "converting"),
    ),
  });
  if (busy || (await env.files.head(`${prefix}flight.json`)))
    throw new Refused(
      "This date has a flight again, so the deleted one was left alone.",
    );
  const at = dbTime(now);
  if (!(await claim(db, row.id, { purgedAt: at }))) return null;
  try {
    const n = await deletePrefix(env, prefix);
    // The site's last flight may just have gone: a system that only a failed or canceled
    // first upload set goes with it (src/server/siteCrs.ts).
    await releaseCrsClaim(env, row.siteCode);
    return n;
  } catch (e) {
    // Back in the trash, so the next try (or the daily sweep) finishes it.
    await db
      .update(schema.deletedFlights)
      .set({ purgedAt: null })
      .where(
        and(
          eq(schema.deletedFlights.id, row.id),
          eq(schema.deletedFlights.purgedAt, at),
        ),
      );
    throw e;
  }
}

/** "Delete permanently" for one flight in the trash (owner). Not on a closed site. */
export async function purgeFlightNow(
  env: Env,
  db: Db,
  site: string,
  id: string,
): Promise<void> {
  const row = await findTrash(db, site, id);
  if (row.restoredAt)
    throw new Refused("That flight was restored. Delete it on its date's page.");
  if (await closedAtOf(env.DB, row.siteCode)) throw new Refused(CLOSED_MESSAGE);
  await purgeFlight(env, db, row);
}

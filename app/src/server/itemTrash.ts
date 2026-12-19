// Deleted photos, panoramas, videos, plans and markups: a 30-day way back, next to the one
// for flights (src/server/trash.ts).
//
//   delete   the row gets `deleted_at` and `deleted_by`; nothing is removed from R2. From then
//            on the item is hidden everywhere: the portal's lists, the viewer's data, share
//            links, and its files (src/server/panoramas.ts, overlays.ts, markups.ts all leave
//            out rows with deleted_at set).
//   restore  (owner, on the Manage page's "Recently deleted") clears both columns.
//   purge    the daily sweep removes the row and its files 30 days after it was deleted; an
//            owner can do it sooner ("Delete permanently" on the same list). Files that could
//            not be deleted then are tried again every day (src/server/fileRemoval.ts).
//
// An upload that never finished (not `ready`) is not kept: deleting it removes it at once, as
// before. A markup deleted through a share link that may edit follows the same rule as any
// other: only an owner can bring it back.
import { deleteRow, itemFolder, removeFiles } from "./fileRemoval";
import { CLOSED_MESSAGE, closedAtOf, dbTime } from "./siteClosed";
import { daysLeft, fromDbTime, KEEP_DAYS, Refused } from "./trash";

type Env = { DB: D1Database; files: R2Bucket };

/** Which table an item is in: "media" = panoramas (photos, panoramas, videos), "plan" = overlays. */
export type ItemSource = "media" | "plan" | "markup";
const TABLE: Record<ItemSource, "panoramas" | "overlays" | "markups"> = {
  media: "panoramas",
  plan: "overlays",
  markup: "markups",
};
// The most live items of each kind a site holds (the same numbers the upload routes check).
const LIMIT: Record<ItemSource, number> = { media: 1000, plan: 100, markup: 500 };
const FULL: Record<ItemSource, string> = {
  media: "This site already holds 1000 photos, panoramas and videos. Delete one, then restore this.",
  plan: "This site already holds 100 plans. Delete one, then restore this.",
  markup: "This site already holds 500 markups. Delete one, then restore this.",
};

const DAY_MS = 86_400_000;

export type DeletedItem = {
  source: ItemSource;
  id: string;
  /** What it is, for the list: "Photo", "360° panorama", "Video", "Plan", "Markup 12 (Area)". */
  what: string;
  name: string;
  deletedAt: string;
  deletedBy: string;
  daysLeft: number;
};

const MEDIA_WORD: Record<string, string> = { photo: "Photo", video: "Video", pano: "360° panorama" };

/** A site's deleted photos, videos, plans and markups that can still be restored, newest first. */
export async function listDeletedItems(db: D1Database, site: string, now = Date.now()): Promise<DeletedItem[]> {
  const code = site.toUpperCase();
  const rows = await db
    .prepare(
      `SELECT 'media' AS source, id, kind, 0 AS n, name, deleted_at, deleted_by FROM panoramas WHERE site_code = ?1 AND deleted_at IS NOT NULL
       UNION ALL
       SELECT 'plan', id, 'plan', 0, name, deleted_at, deleted_by FROM overlays WHERE site_code = ?1 AND deleted_at IS NOT NULL
       UNION ALL
       SELECT 'markup', id, kind, n, CASE WHEN name <> '' THEN name ELSE label END, deleted_at, deleted_by FROM markups WHERE site_code = ?1 AND deleted_at IS NOT NULL
       ORDER BY deleted_at DESC, id`,
    )
    .bind(code)
    .all<{ source: ItemSource; id: string; kind: string; n: number; name: string; deleted_at: string; deleted_by: string | null }>();
  return rows.results.map((r) => ({
    source: r.source,
    id: r.id,
    what:
      r.source === "plan" ? "Plan" : r.source === "markup" ? `Markup ${r.n} (${r.kind})` : (MEDIA_WORD[r.kind] ?? "Photo"),
    name: r.name,
    deletedAt: r.deleted_at,
    deletedBy: r.deleted_by ?? "",
    daysLeft: daysLeft(dbTime(new Date(fromDbTime(r.deleted_at) + KEEP_DAYS * DAY_MS)), now),
  }));
}

/**
 * Marks an item deleted, if it is not already. Returns whether it was live. The caller has
 * already checked who is asking.
 */
export async function softDelete(db: D1Database, source: ItemSource, site: string, id: string, by: string, now = new Date()) {
  const done = await db
    .prepare(
      `UPDATE ${TABLE[source]} SET deleted_at = ?, deleted_by = ? WHERE id = ? AND site_code = ? AND deleted_at IS NULL RETURNING id`,
    )
    .bind(dbTime(now), by, id, site.toUpperCase())
    .first();
  return done !== null;
}

/**
 * Puts a deleted item back. Photos, videos and plans can't be restored on a closed site
 * (nothing of theirs changes there); markups can, as markups still work on a closed site.
 */
export async function restoreItem(db: D1Database, source: ItemSource, site: string, id: string): Promise<void> {
  const code = site.toUpperCase();
  const table = TABLE[source];
  const row = await db
    .prepare(`SELECT id FROM ${table} WHERE id = ? AND site_code = ? AND deleted_at IS NOT NULL`)
    .bind(id, code)
    .first();
  if (!row) throw new Refused("That item is no longer in Recently deleted.", 404);
  if (source !== "markup" && (await closedAtOf(db, code))) throw new Refused(CLOSED_MESSAGE);
  // Restored only while the site has room, checked in the statement itself.
  const done = await db
    .prepare(
      `UPDATE ${table} SET deleted_at = NULL, deleted_by = NULL WHERE id = ? AND site_code = ? AND deleted_at IS NOT NULL
         AND (SELECT count(*) FROM ${table} WHERE site_code = ? AND deleted_at IS NULL) < ? RETURNING id`,
    )
    .bind(id, code, code, LIMIT[source])
    .first();
  if (!done) throw new Refused(FULL[source]);
}

/**
 * "Delete permanently" (owner): removes a deleted item and its files now, ahead of its 30 days.
 * Only an item still in Recently deleted, of this site. On a closed site only a markup (the same
 * rule as restoring). Returns how many files went; if deleting them fails, the item is gone all
 * the same and the daily sweep removes its files.
 */
export async function purgeItem(env: Env, source: ItemSource, site: string, id: string): Promise<number> {
  const code = site.toUpperCase();
  const table = TABLE[source];
  const row = await env.DB.prepare(`SELECT id FROM ${table} WHERE id = ? AND site_code = ? AND deleted_at IS NOT NULL`)
    .bind(id, code)
    .first();
  if (!row) throw new Refused("That item is no longer in Recently deleted.", 404);
  if (source !== "markup" && (await closedAtOf(env.DB, code))) throw new Refused(CLOSED_MESSAGE);
  // The row first, and only while still deleted: one restored this moment stays, with its files.
  const gone =
    table === "markups"
      ? await env.DB.prepare(`DELETE FROM markups WHERE id = ? AND site_code = ? AND deleted_at IS NOT NULL RETURNING id`)
          .bind(id, code)
          .first()
      : await deleteRow(env, table, { site: code, id }, "deleted_at IS NOT NULL");
  if (!gone) throw new Refused("That item is no longer in Recently deleted.", 404);
  return table === "markups" ? 0 : ((await removeFiles(env, itemFolder(table, code, id))) ?? 0);
}

/**
 * The daily sweep's part: items deleted more than 30 days ago go for good, rows first (and
 * only if still deleted, so one restored this moment stays), then their files. At most `cap`
 * of each kind per run.
 */
export async function purgeDeletedItems(env: Env, now: Date, cap: number): Promise<Record<string, number>> {
  const before = dbTime(new Date(now.getTime() - KEEP_DAYS * DAY_MS));
  const counts: Record<string, number> = {};
  let objects = 0;
  for (const table of ["panoramas", "overlays"] as const) {
    const rows = await env.DB.prepare(
      `SELECT id, site_code FROM ${table} WHERE deleted_at IS NOT NULL AND deleted_at < ? ORDER BY deleted_at LIMIT ?`,
    )
      .bind(before, cap)
      .all<{ id: string; site_code: string }>();
    let n = 0;
    for (const r of rows.results) {
      const item = { site: r.site_code, id: r.id };
      if (!(await deleteRow(env, table, item, "deleted_at IS NOT NULL AND deleted_at < ?", [before], now))) continue;
      objects += (await removeFiles(env, itemFolder(table, r.site_code, r.id))) ?? 0;
      n++;
    }
    counts[table] = n;
  }
  const markups = await env.DB.prepare(
    `DELETE FROM markups WHERE id IN
       (SELECT id FROM markups WHERE deleted_at IS NOT NULL AND deleted_at < ? ORDER BY deleted_at LIMIT ?) RETURNING id`,
  )
    .bind(before, cap)
    .all();
  counts.markups = markups.results.length;
  counts.objects = objects;
  return counts;
}

// Removing a photo's, video's or plan's files for good, without ever losing track of them.
//
// The database row has to go before the files (so an item restored at that moment keeps both),
// which used to mean that files whose deletion failed or was cut short were never seen again.
// So the folder is written down in file_removals in the same batch that deletes the row, and
// crossed off once its files are gone. Whatever is still written down, the daily sweep tries
// again (retryRemovals). An item's id is never used twice, so its folder is never needed again.
import { dbTime } from "./siteClosed";
import { deletePrefix } from "./trash";

type Env = { DB: D1Database; files: R2Bucket };

const FOLDER = { panoramas: "panos", overlays: "overlays" } as const;
export type FileTable = keyof typeof FOLDER;

/** One item's folder, and nothing wider: the only thing ever deleted from this list. */
const ONE_ITEM = /^sites\/[^/]+\/(panos|overlays)\/[^/]+\/$/;

export const itemFolder = (table: FileTable, site: string, id: string) =>
  `sites/${site.toLowerCase()}/${FOLDER[table]}/${id}/`;

/**
 * Deletes one item's row if `where` still holds, and writes its folder down in the same batch.
 * Returns the deleted row, or null when it did not match. Then call removeFiles.
 */
export async function deleteRow(
  env: Env,
  table: FileTable,
  item: { site: string; id: string },
  where: string,
  args: (string | number)[] = [],
  now = new Date(),
): Promise<Record<string, unknown> | null> {
  const match = `id = ? AND site_code = ? AND ${where}`;
  const values = [item.id, item.site.toUpperCase(), ...args];
  const [, gone] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(`INSERT OR IGNORE INTO file_removals (prefix, at) SELECT ?, ? FROM ${table} WHERE ${match}`).bind(
      itemFolder(table, item.site, item.id),
      dbTime(now),
      ...values,
    ),
    env.DB.prepare(`DELETE FROM ${table} WHERE ${match} RETURNING *`).bind(...values),
  ]);
  return gone.results[0] ?? null;
}

/**
 * Deletes the files in a folder that was written down, then crosses it off. Returns how many
 * there were, or null if that failed: the folder stays written down for the daily sweep.
 */
export async function removeFiles(env: Env, prefix: string): Promise<number | null> {
  try {
    if (!ONE_ITEM.test(prefix)) throw new Error("not one item's folder");
    const n = await deletePrefix(env, prefix);
    await env.DB.prepare(`DELETE FROM file_removals WHERE prefix = ?`).bind(prefix).run();
    return n;
  } catch (e) {
    console.error(`files of ${prefix} are left to the daily clean-up: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * The daily sweep's part: folders still written down, oldest first. One whose item is in the
 * database again (an older backup was put back) is crossed off and keeps its files.
 */
export async function retryRemovals(env: Env, cap: number) {
  const rows = await env.DB.prepare(`SELECT prefix FROM file_removals ORDER BY at, prefix LIMIT ?`)
    .bind(cap)
    .all<{ prefix: string }>();
  const counts = { folders: 0, objects: 0, failed: 0 };
  for (const { prefix } of rows.results) {
    const [, , folder, id] = prefix.split("/");
    const table = folder === "panos" ? "panoramas" : "overlays";
    if (id && (await env.DB.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).bind(id).first())) {
      await env.DB.prepare(`DELETE FROM file_removals WHERE prefix = ?`).bind(prefix).run();
      continue;
    }
    const n = await removeFiles(env, prefix);
    if (n === null) counts.failed++;
    else {
      counts.folders++;
      counts.objects += n;
    }
  }
  return counts;
}

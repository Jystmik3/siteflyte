// Closing a site. A closed site is finished work: it stays online for everyone who could open
// it before (staff and share links), and it is read-only. No flight, photo, video, plan or logo
// can be added, changed or deleted until the owner reopens it. Markups still work.
//
// `sites.closed_at` holds when it was closed (UTC, "2026-12-10 23:05:00", the same form as
// created_at) and is null while the site is open. Whoever runs a copy for someone else counts
// open sites from it (scripts/copy-sites.mjs).

export const CLOSED_MESSAGE =
  "This site is closed, so nothing can be added or changed. An owner can reopen it on its Manage page.";

/** UTC as the database writes it: "2026-12-10 23:05:00". */
export function dbTime(at: Date): string {
  return at.toISOString().slice(0, 19).replace("T", " ");
}

/** When the site was closed, or null if it is open (or there is no such site). */
export async function closedAtOf(db: D1Database, code: string): Promise<string | null> {
  const row = await db
    .prepare(`SELECT closed_at FROM sites WHERE code = ?`)
    .bind(code.toUpperCase())
    .first<{ closed_at: string | null }>();
  return row?.closed_at ?? null;
}

/**
 * Closes or reopens a site and returns its new closed time (null = open). Closing a site that
 * is already closed keeps the first time. Throws if there is no such site.
 */
export async function setSiteClosed(
  db: D1Database,
  code: string,
  closed: boolean,
  now: Date = new Date(),
): Promise<string | null> {
  const key = code.toUpperCase();
  const site = await db
    .prepare(`SELECT closed_at FROM sites WHERE code = ?`)
    .bind(key)
    .first<{ closed_at: string | null }>();
  if (!site) throw new Error("That site no longer exists.");
  if (closed && site.closed_at) return site.closed_at;
  const value = closed ? dbTime(now) : null;
  await db.prepare(`UPDATE sites SET closed_at = ? WHERE code = ?`).bind(value, key).run();
  return value;
}

/** The parts of a site's data that are frozen while it is closed. */
const FROZEN = new Set(["flights", "panoramas", "overlays", "logo"]);

/** Would this request add, change or delete one of the frozen parts? Reads never do. */
export function changesSiteData(method: string, part: string | undefined): boolean {
  const m = method.toUpperCase();
  return m !== "GET" && m !== "HEAD" && m !== "OPTIONS" && FROZEN.has(part ?? "");
}

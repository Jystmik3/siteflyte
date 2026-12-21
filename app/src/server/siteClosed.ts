// Closing a site. A closed site is finished work: it stays online for everyone who could open
// it before (staff and share links), and it is read-only. No flight, photo, video, plan or logo
// can be added, changed or deleted until the owner reopens it. Markups still work.
//
// `sites.closed_at` holds when it was closed (UTC, "2026-12-10 23:05:00", the same form as
// created_at) and is null while the site is open. That is the site's state now. Every close
// and reopen is also kept in site_events, and whoever runs a copy for someone else counts a
// month's sites from that history (scripts/copy-sites.mjs).
//
// A site can't be closed while a flight for it is uploading or converting: the owner waits for
// it or cancels it first. Should a conversion slip past that, the converter's claim is refused
// on a closed site (src/server/converter.ts), so it publishes nothing.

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

/** "Nov 17, 2026" from a flight's yyyymmdd folder. */
function flightDate(dir: string): string {
  const d = new Date(Date.UTC(+dir.slice(0, 4), +dir.slice(4, 6) - 1, +dir.slice(6, 8)));
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** Why a site with these unfinished flights can't be closed yet, naming each. */
export function busyMessage(jobs: { dir: string; state: string }[]): string {
  const list = jobs.map((j) => `the ${flightDate(j.dir)} flight is ${j.state}`);
  const named = list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0];
  return `This site can't be closed yet: ${named}. Wait for ${jobs.length > 1 ? "them" : "it"} to finish, or cancel the upload on its date's page, then close the site.`;
}

const BUSY = `SELECT dir, state FROM flight_jobs WHERE site_code = ? AND state IN ('uploading', 'converting') ORDER BY dir`;

/**
 * Closes or reopens a site and returns its new closed time (null = open). Closing a site that
 * is already closed keeps the first time. Throws if there is no such site, and when closing a
 * site that has a flight uploading or converting.
 *
 * Each change also adds a row to site_events, in the same batch and under the same condition,
 * so the history can never disagree with closed_at. The count of sites for a month is worked
 * out from that history (scripts/sites-lib.mjs), not from closed_at.
 */
export async function setSiteClosed(
  db: D1Database,
  code: string,
  closed: boolean,
  now: Date = new Date(),
  by = "",
): Promise<string | null> {
  const key = code.toUpperCase();
  const site = await db
    .prepare(`SELECT closed_at FROM sites WHERE code = ?`)
    .bind(key)
    .first<{ closed_at: string | null }>();
  if (!site) throw new Error("That site no longer exists.");
  if (closed && site.closed_at) return site.closed_at;
  const at = dbTime(now);
  if (!closed) {
    if (!site.closed_at) return null;
    await db.batch([
      db
        .prepare(
          `INSERT INTO site_events (site_code, kind, at, by)
             SELECT code, 'reopened', ?, ? FROM sites WHERE code = ? AND closed_at IS NOT NULL`,
        )
        .bind(at, by, key),
      db.prepare(`UPDATE sites SET closed_at = NULL WHERE code = ?`).bind(key),
    ]);
    return null;
  }
  const busy = async () =>
    (await db.prepare(BUSY).bind(key).all<{ dir: string; state: string }>()).results;
  const jobs = await busy();
  if (jobs.length) throw new Error(busyMessage(jobs));
  // Checked again in the statements themselves, so an upload that starts right now can't slip
  // in, and a second close at the same moment adds no second event.
  const open = `code = ? AND closed_at IS NULL AND NOT EXISTS
         (SELECT 1 FROM flight_jobs WHERE site_code = ? AND state IN ('uploading', 'converting'))`;
  const [, updated] = await db.batch<{ closed_at: string }>([
    db
      .prepare(`INSERT INTO site_events (site_code, kind, at, by) SELECT code, 'closed', ?, ? FROM sites WHERE ${open}`)
      .bind(at, by, key, key),
    db.prepare(`UPDATE sites SET closed_at = ? WHERE ${open} RETURNING closed_at`).bind(at, key, key),
  ]);
  if (updated.results.length) return at;
  const still = await busy();
  if (still.length) throw new Error(busyMessage(still));
  // Someone else closed it in the same moment: theirs is the time.
  return (await closedAtOf(db, key)) ?? at;
}

/** The parts of a site's data that are frozen while it is closed. */
const FROZEN = new Set(["flights", "panoramas", "overlays", "project-coords", "logo"]);

/** Would this request add, change or delete one of the frozen parts? Reads never do. */
export function changesSiteData(method: string, part: string | undefined): boolean {
  const m = method.toUpperCase();
  return m !== "GET" && m !== "HEAD" && m !== "OPTIONS" && FROZEN.has(part ?? "");
}

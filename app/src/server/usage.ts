// Usage: what each site stores and how long its flights took to convert. For the owner, on
// the Accounts page. These are the two things a copy pays Cloudflare for (R2 storage and
// converter run time); nothing here charges anyone.
//
// Counting what a site stores means listing every object under its folder, so the panel never
// does that itself. The counts are kept in the usage_cache table, each with the time it was
// made: the daily sweep recounts a few sites per run, oldest count first, and the owner's
// "Refresh now" recounts a few more. Conversion time comes from job_attempts, which keeps
// every attempt that ended (src/server/attempts.ts).
import { dbTime } from "./siteClosed";

type Bucket = {
  list(options: { prefix: string; cursor?: string }): Promise<{
    objects: { size: number }[];
    truncated: boolean;
    cursor?: string;
  }>;
};

export type SiteUsage = {
  code: string;
  name: string;
  /** Bytes stored under the site's folder: flights, plans, photos, videos, logo. Null until counted. */
  bytes: number | null;
  files: number | null;
  /** When that was counted (UTC, "2026-12-10 23:05:00"); null if it never was. */
  countedAt: string | null;
  /** Flights converted (attempts that finished). */
  flights: number;
  /**
   * Converter run time in minutes, over every attempt on record: finished ones, failed ones,
   * and ones that were retried or whose job was later canceled or cleared. An attempt that
   * stopped responding counts up to the converter's last report, or not at all if it never
   * reported; one the converter never took counts as zero.
   */
  minutes: number;
};

/** How many sites one click of "Refresh now" recounts, and the most objects it lists. */
export const REFRESH_NOW = { sites: 5, objects: 50_000 };

/** Bytes and files under one site's folder in the bucket. */
async function stored(bucket: Bucket, code: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: `sites/${code.toLowerCase()}/`, cursor });
    for (const o of page.objects) bytes += o.size;
    files += page.objects.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { bytes, files };
}

/**
 * Recounts what sites store and saves it: the sites never counted first, then the oldest
 * counts, so every site gets its turn. Stops after `sites` sites, or once `objects` objects
 * have been listed (a site that was started is always finished, so at least one is counted).
 */
export async function refreshUsage(
  db: D1Database,
  bucket: Bucket,
  caps: { sites: number; objects: number },
  now: Date = new Date(),
): Promise<{ sites: number; objects: number }> {
  const due = await db
    .prepare(
      `SELECT s.code FROM sites s LEFT JOIN usage_cache u ON u.site_code = s.code
       ORDER BY u.computed_at IS NOT NULL, u.computed_at, s.code LIMIT ?`,
    )
    .bind(caps.sites)
    .all<{ code: string }>();
  let sites = 0;
  let objects = 0;
  for (const { code } of due.results) {
    if (objects >= caps.objects) break;
    const { bytes, files } = await stored(bucket, code);
    await db
      .prepare(
        `INSERT INTO usage_cache (site_code, bytes, objects, computed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (site_code) DO UPDATE SET bytes = excluded.bytes, objects = excluded.objects, computed_at = excluded.computed_at`,
      )
      .bind(code, bytes, files, dbTime(now))
      .run();
    sites++;
    objects += files;
  }
  return { sites, objects };
}

/** Every site's usage, in site-code order. Reads the database only. */
export async function siteUsage(db: D1Database): Promise<SiteUsage[]> {
  const sites = await db
    .prepare(
      `SELECT s.code, s.name, u.bytes, u.objects, u.computed_at FROM sites s
       LEFT JOIN usage_cache u ON u.site_code = s.code ORDER BY s.code`,
    )
    .all<{ code: string; name: string; bytes: number | null; objects: number | null; computed_at: string | null }>();
  const attempts = await db
    .prepare(
      `SELECT site_code, sum(CASE WHEN outcome = 'done' THEN 1 ELSE 0 END) AS flights, sum(coalesce(minutes, 0)) AS minutes
       FROM job_attempts GROUP BY site_code`,
    )
    .all<{ site_code: string; flights: number; minutes: number }>();
  const bySite = new Map(attempts.results.map((a) => [a.site_code, a]));
  return sites.results.map((s) => ({
    code: s.code,
    name: s.name,
    bytes: s.bytes,
    files: s.objects,
    countedAt: s.computed_at,
    flights: bySite.get(s.code)?.flights ?? 0,
    minutes: bySite.get(s.code)?.minutes ?? 0,
  }));
}

/** A size for people: KB, MB or GB (1 GB = 1,000 MB, as storage is billed). */
export function sizeText(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes > 0) return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
  return "0";
}

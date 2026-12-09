// Usage: what each site stores and how long its flights took to convert. For the owner, on
// the Accounts page. These are the two things a copy pays Cloudflare for (R2 storage and
// converter run time); nothing here charges anyone.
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
  /** Bytes stored under the site's folder: flights, plans, photos, videos, logo. */
  bytes: number;
  files: number;
  /** Flights converted (finished conversions). */
  flights: number;
  /** Converter run time of those conversions and of failed ones, in minutes. */
  minutes: number;
};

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

/** Every site's usage, in site-code order. */
export async function siteUsage(db: D1Database, bucket: Bucket): Promise<SiteUsage[]> {
  const sites = await db.prepare(`SELECT code, name FROM sites ORDER BY code`).all<{ code: string; name: string }>();
  const jobs = await db
    .prepare(
      `SELECT site_code, sum(CASE WHEN state = 'done' THEN 1 ELSE 0 END) AS flights, sum(coalesce(minutes, 0)) AS minutes
       FROM flight_jobs GROUP BY site_code`,
    )
    .all<{ site_code: string; flights: number; minutes: number }>();
  const bySite = new Map(jobs.results.map((j) => [j.site_code, j]));
  return Promise.all(
    sites.results.map(async (s) => ({
      code: s.code,
      name: s.name,
      ...(await stored(bucket, s.code)),
      flights: bySite.get(s.code)?.flights ?? 0,
      minutes: bySite.get(s.code)?.minutes ?? 0,
    })),
  );
}

/** A size for people: KB, MB or GB (1 GB = 1,000 MB, as storage is billed). */
export function sizeText(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes > 0) return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
  return "0";
}

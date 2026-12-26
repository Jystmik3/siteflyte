/**
 * The folders one job's container may use (audit E-03): its own job folder (inputs, status.json)
 * and its flight's folder (packs, flight.json). Nothing else on the site: not another job's
 * uploads, not another flight.
 */
export function jobPrefixes(site: string, jobId: string, dir: string): string[] {
  return [`sites/${site}/jobs/${jobId}/`, `sites/${site}/${dir}/`];
}

/**
 * A published file of a flight on `site` that a job of that site may read but not write or
 * delete: flight.json, a pack's index or one of its chunks. The converter compares a new
 * flight's heights with the previous flight's elevation model. Null for anything else: other
 * jobs' uploads, site.json and other sites stay out of reach (audit E-03).
 */
export function readableKey(site: string, key: string): string | null {
  const folder = `sites/${site}/`;
  if (!/^[a-z0-9]{4}$/.test(site) || !key.startsWith(folder)) return null;
  return READABLE.test(key.slice(folder.length)) ? key : null;
}

const READABLE = /^\d{8}(?:-(?:0[2-9]|[1-9]\d))?\/(flight\.json|[a-z0-9]{1,8}\.(json|\d{3}))$/;

/** The flight folders (YYYYMMDD, or YYYYMMDD-02 … -99 for a day's later flights) among an R2 listing's delimited prefixes under `sites/<site>/`. */
export function flightDirs(site: string, delimitedPrefixes: string[]): string[] {
  const folder = `sites/${site}/`;
  return delimitedPrefixes
    .filter((p) => p.startsWith(folder) && p.endsWith("/"))
    .map((p) => p.slice(folder.length, -1))
    .filter((d) => /^\d{8}(?:-(?:0[2-9]|[1-9]\d))?$/.test(d));
}

const PREFIX = /^sites\/[a-z0-9]+\/(jobs\/[a-z0-9]{26}|\d{8}(?:-(?:0[2-9]|[1-9]\d))?)\/$/;

/**
 * The R2 key the container may use, or null. The container reaches the bucket only through
 * R2Gateway, which passes each key through this with the job's folders (jobPrefixes): the key
 * must sit under one of them and hold no `..`, `//` or `\`.
 */
export function scopeKey(prefixes: string[], key: string): string | null {
  if (key.includes("..") || key.includes("//") || key.includes("\\"))
    return null;
  for (const prefix of prefixes) {
    if (!PREFIX.test(prefix)) return null;
    if (key.startsWith(prefix) && key.length > prefix.length) return key;
  }
  return null;
}

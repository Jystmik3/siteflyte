/**
 * The folders one job's container may use (audit E-03): its own job folder (inputs, status.json)
 * and its flight's folder (packs, flight.json). Nothing else on the site: not another job's
 * uploads, not another flight.
 */
export function jobPrefixes(site: string, jobId: string, dir: string): string[] {
  return [`sites/${site}/jobs/${jobId}/`, `sites/${site}/${dir}/`];
}

const PREFIX = /^sites\/[a-z0-9]+\/(jobs\/[a-z0-9]{26}|\d{8})\/$/;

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

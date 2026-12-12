// Flight file URLs (no DOM, tested in flightfiles.test.js).
// The portal lets browsers keep flight files for a day (data.ts), and a replaced flight keeps
// the same paths. So every file URL carries the flight's version: a replaced flight is a new
// URL. The version is when it was published (flight.json publishedAt), else its pack names.
export function flightVersion(f) {
  if (typeof f?.publishedAt === 'string' && f.publishedAt) return f.publishedAt;
  if (Array.isArray(f?.packs) && f.packs.length) return f.packs.join('.');
  return null;
}

/** `url` with ?v=<version> (or &v=) added; unchanged for a flight with no version. */
export function withFlightVersion(url, f) {
  const v = flightVersion(f);
  if (!v) return url;
  return `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(v)}`;
}

/** `<base>/<dir>/<name>?v=<version>` */
export const flightFileUrl = (base, f, name) => withFlightVersion(`${base}/${f.dir}/${name}`, f);

/** The flight named in the URL hash, else the latest; null for a site with no flights yet. */
export const pickFlight = (flights, dir) => flights.find((f) => f.dir === dir) ?? flights.at(-1) ?? null;

export const NO_FLIGHTS = 'No flights yet';

// ---- A flight replaced while the viewer is open.
// The portal answers 409 when a flight file is asked for under an old version (?v=). Any such reply,
// or a site.json whose flights changed, marks the page's flights as out of date (once).
export const FLIGHT_UPDATED = 'This flight was updated. Reload to see the new version.';

let updated = false;
const listeners = new Set();
export const flightWasUpdated = () => updated;
export function markFlightUpdated() {
  if (updated) return;
  updated = true;
  for (const fn of listeners) fn();
}
/** `fn` runs once, when (or if already) a flight is found out of date. */
export function onFlightUpdated(fn) { if (updated) fn(); else listeners.add(fn); }

/** True for a 409 to a GET of a versioned flight file (`<base>/...?v=`) on this origin. */
export function isStaleFlightReply(url, status, method, base, origin) {
  if (status !== 409 || !base) return false;
  if (!['GET', 'HEAD'].includes(String(method ?? 'GET').toUpperCase())) return false;
  let u;
  try { u = new URL(url, origin); } catch { return false; }
  return u.origin === origin && u.pathname.startsWith(`${base}/`) && u.searchParams.has('v');
}

/** A fetch that calls `onStale()` when a reply says a flight file is out of date; replies are unchanged. */
export function watchingFetch(fetchFn, base, origin, onStale) {
  return async (input, init) => {
    const res = await fetchFn(input, init);
    if (res?.status === 409) {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (isStaleFlightReply(url, res.status, init?.method ?? input?.method, base, origin)) onStale();
    }
    return res;
  };
}

/** True when a flight the page loaded is gone from `fresh` site.json flights or has a new version. */
export function flightsChanged(loaded, fresh) {
  const now = new Map((fresh ?? []).map((f) => [f.dir, flightVersion(f)]));
  return loaded.some((f) => !now.has(f.dir) || now.get(f.dir) !== flightVersion(f));
}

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

/**
 * The date named in the URL hash; else the latest one with a map, else the latest with photos only.
 * Null for a site with nothing yet.
 */
export const pickFlight = (flights, dir) =>
  flights.find((f) => f.dir === dir) ?? flights.filter((f) => !f.mediaOnly).at(-1) ?? flights.at(-1) ?? null;

/** The flights with a map: everything but the photo-only dates. */
export const mapped = (flights) => flights.filter((f) => !f.mediaOnly);

export const NO_FLIGHTS = 'Nothing to show yet: this site has no flights, photos or videos.';

/** The day a flight is filed under: "20261223" for its key "20261223" or "20261223-02". */
export const dayOf = (dir) => String(dir).slice(0, 8);

/**
 * `flights` with an entry added for each day that has photos, panoramas or videos and no flight
 * (site.json `mediaDays`): an inspection may never have a map. Such an entry is `mediaOnly`: it
 * has a date and pins, and no files of its own. Sorted by key.
 */
export function addMediaDays(flights, mediaDays) {
  const have = new Set(flights.map((f) => dayOf(f.dir)));
  const extra = (mediaDays ?? [])
    .filter((d) => /^\d{8}$/.test(d?.dir) && !have.has(d.dir))
    .map(({ dir }) => ({ dir, date: `${dir.slice(0, 4)}-${dir.slice(4, 6)}-${dir.slice(6)}`, layers: [], mediaOnly: true }));
  return [...flights, ...extra].sort((a, b) => a.dir.localeCompare(b.dir));
}

/**
 * A day can hold several flights (RGB and thermal, say): keys "20261223", "20261223-02" …, in
 * upload order. Those days' flights get "(1)", "(2)" … on their names (`date`, `short`) wherever
 * the page shows them; `isoDate` keeps the plain date. A day with one flight is unchanged.
 * `flights` must be sorted by key.
 */
export function nameSameDayFlights(flights) {
  const byDay = new Map();
  for (const f of flights) {
    f.isoDate ??= f.date;
    const d = dayOf(f.dir);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(f);
  }
  for (const list of byDay.values()) {
    if (list.length < 2) continue;
    list.forEach((f, i) => {
      f.nth = i + 1;
      f.date = `${f.isoDate} (${i + 1})`;
      if (f.short) f.short = `${f.short} (${i + 1})`;
    });
  }
  return flights;
}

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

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

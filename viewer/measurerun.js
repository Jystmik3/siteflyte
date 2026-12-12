// Measurement runs shared by the 2D map and the 3D view: the open DSMs, volume and compare runs
// (options, the newest-run-wins counter, result and error text), elevation profile reads, and how a
// Volume markup is labeled. Rendering and DOM wiring stay in each page. No DOM here.
import { openDsm, computeVolume, computeChange } from './volume.js';
import { fmt, volumeText, compareVolumeText } from './measure.js';
import { computeProfile } from './profile.js';

// The quick (not "full resolution") pixel budget: about full resolution for stockpile-sized areas.
export const QUICK_MAX_PIXELS = 16e6;

// One wording for Volume markups, made in 2D or 3D, new or edited: the cut volume on the map and in
// the list, the cut/fill/net result as the detail. Always on the triangulated base, on the shown date.
export const volumeMarkupLabel = (r) => `Volume · ${fmt(r.cutYd3, 1)} yd³ cut`;
export const volumeMarkupDetail = (r, f, picked) => `${volumeText(r, f)}${picked ? '\nBase heights picked in 3D.' : ''}`;

/**
 * @param crs        the site system (crs.js siteCrs): vToFt / hToFt turn the analysis DSM into feet
 * @param flightFile (flight, name) → same-origin path of a flight file
 */
export function createMeasureRunner({ crs, flightFile, origin = globalThis.location?.origin ?? '', open = openDsm }) {
  // Analysis DSM: the native-CRS COG (the site's grid, exact pixel area), one open handle per flight.
  const handles = new Map();
  const getDsm = (f) => {
    const url = `${origin}${flightFile(f, 'dsm_native.cog.tif')}`;
    if (!handles.has(url)) handles.set(url, open(url, { zScale: crs.vToFt, xyScale: crs.hToFt }));
    return handles.get(url);
  };

  let volumeRun = 0, profileRun = 0; // a newer run wins: an older one finishing late is dropped

  /**
   * Volume on one date, or (two flights) each date's volume plus the surface change between them.
   * `show(text)` gets the progress, result or error text, only while this is the newest run.
   * Returns the result(s), or null when it failed or a newer run took over.
   */
  async function volume({ ring, vertexZ, base, custom, full, flights }, show) {
    const run = ++volumeRun;
    const live = () => run === volumeRun;
    show('Computing volume…');
    const opts = { base, custom, maxPixels: full ? Infinity : QUICK_MAX_PIXELS, vertexZ: vertexZ ?? undefined };
    try {
      if (flights.length === 1) {
        const r = await computeVolume(await getDsm(flights[0]), ring, opts);
        if (!live()) return null;
        show(volumeText(r, flights[0]));
        return r;
      }
      // Same polygon on both dates; each date's own surface (and, for vertex bases, its own base).
      const [a, b] = flights;
      const [ra, rb] = await Promise.all([a, b].map(async (f) => computeVolume(await getDsm(f), ring, opts)));
      const ch = await computeChange(await getDsm(a), await getDsm(b), ring, opts);
      if (!live()) return null;
      show(compareVolumeText(ch, ra, rb, a, b));
      return [ra, rb, ch];
    } catch (e) {
      if (live()) show(`Volume failed: ${e.message}`);
      console.error(e);
      return null;
    }
  }
  const cancelVolume = () => { volumeRun++; };

  /** Label and detail for a Volume markup on flight `f`; vertexZ (ft) when the corners were picked in 3D. */
  async function volumeMarkup(f, ring, vertexZ) {
    const r = await computeVolume(await getDsm(f), ring, { base: 'triangulated', vertexZ: vertexZ ?? undefined, maxPixels: QUICK_MAX_PIXELS });
    return { label: volumeMarkupLabel(r), detail: volumeMarkupDetail(r, f, !!vertexZ), result: r };
  }

  /** Elevation profile along `corners` on each flight. `show(text)` for progress and errors, `done(prof)` for the result. */
  async function profile({ flights, corners }, { show, done }) {
    const run = ++profileRun;
    show('Reading heights along the line…');
    try {
      const dsms = await Promise.all(flights.map(async (f) => ({ dsm: await getDsm(f), label: f.date })));
      const prof = await computeProfile(dsms, corners, crs);
      if (run === profileRun) done(prof);
    } catch (e) {
      if (run === profileRun) show(`Profile failed: ${e.message}`);
      console.error(e);
    }
  }
  const cancelProfile = () => { profileRun++; };

  return { getDsm, volume, cancelVolume, volumeMarkup, profile, cancelProfile };
}

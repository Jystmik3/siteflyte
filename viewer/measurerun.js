// Measurement runs shared by the 2D map and the 3D view: the open DSMs, volume and compare runs
// (options, the newest-run-wins counter, cancellation, progress, result and error text), elevation
// profile reads, and how a Volume markup is labeled. Rendering and DOM wiring stay in each page. No DOM here.
import { openDsm, releaseDsm, computeVolume, computeCompare, DSM_BLOCK_BYTES } from './volume.js';
import { fmt, volumeText, compareVolumeText, heightsCaution } from './measure.js';
import { flightToFt } from './crs.js';
import { flightWasUpdated, FLIGHT_UPDATED } from './flightfiles.js';
import { computeProfile } from './profile.js';

// The quick (not "full resolution") pixel budget: about full resolution for stockpile-sized areas.
// "Full resolution" asks for everything; volume.js holds it to MAX_READ_PIXELS and says so.
export const QUICK_MAX_PIXELS = 16e6;

// Open DSM handles: at most MAX_DSM_HANDLES (the least recently used is closed and its cached file
// blocks dropped), and DSM_CACHE_BYTES of cached blocks across all of them (64 MB each).
export const MAX_DSM_HANDLES = 3;
export const DSM_CACHE_BYTES = 192 * 1024 * 1024;
export const DSM_CACHE_BLOCKS = Math.floor(DSM_CACHE_BYTES / MAX_DSM_HANDLES / DSM_BLOCK_BYTES);

// One wording for Volume markups, made in 2D or 3D, new or edited: the cut volume on the map and in
// the list, the cut/fill/net result as the detail. Always on the triangulated base, on the shown date.
export const volumeMarkupLabel = (r) => `Volume · ${fmt(r.cutYd3, 1)} yd³ cut`;
export const volumeMarkupDetail = (r, f, picked) => `${volumeText(r, f)}${picked ? '\nBase heights picked in 3D.' : ''}`;

/** Least-recently-used cache of DSM handles (promises). `release(handle)` runs on the ones pushed out. */
export function dsmCache({ max = MAX_DSM_HANDLES, open, release = releaseDsm }) {
  const handles = new Map();
  return {
    get(url, opts) {
      let h = handles.get(url);
      if (h) handles.delete(url); // re-insert: newest last
      else h = open(url, opts);
      handles.set(url, h);
      while (handles.size > max) {
        const [old, oh] = handles.entries().next().value;
        handles.delete(old);
        oh.then(release, () => {});
      }
      return h;
    },
    // A failed open is not kept, so the next run tries again.
    forget(url, h) { if (handles.get(url) === h) handles.delete(url); },
    get size() { return handles.size; },
    has: (url) => handles.has(url),
  };
}

export const NO_SURFACE = 'this date has photos and videos only, so there is no surface to measure';
const isAbort = (e, signal) => signal?.aborted || e?.name === 'AbortError';
const percent = (f) => `Computing… ${Math.round(100 * f)}%`;

/**
 * @param crs        the site system (crs.js siteCrs): hToFt turns the analysis DSM's pixels into feet, and
 *                   vToFt its heights, unless the flight has its own (heights.toFt)
 * @param flightFile (flight, name) → same-origin path of a flight file
 */
export function createMeasureRunner({ crs, flightFile, origin = globalThis.location?.origin ?? '', open = openDsm, release = releaseDsm, updated = flightWasUpdated }) {
  // Analysis DSM: the native-CRS COG (the site's grid, exact pixel area).
  const cache = dsmCache({ open, release });
  const getDsm = (f) => {
    if (f.mediaOnly) return Promise.reject(new Error(NO_SURFACE));
    const url = `${origin}${flightFile(f, 'dsm_native.cog.tif')}`;
    const h = cache.get(url, { zScale: flightToFt(f, crs), xyScale: crs.hToFt, cacheBlocks: DSM_CACHE_BLOCKS });
    h.catch(() => cache.forget(url, h));
    return h;
  };

  // A newer run wins: starting one (or cancel) aborts the running one, which then shows nothing.
  let volumeCtl = null, profileCtl = null;
  const start = (old) => { old?.abort(); return new AbortController(); };

  /**
   * Volume on one date, or (two flights) each date's volume plus the surface change between them.
   * `show(text)` gets the progress, result or error text, only while this is the newest run.
   * Returns the result(s), or null when it failed or was canceled.
   */
  async function volume({ ring, vertexZ, base, custom, full, flights }, show) {
    const ctl = volumeCtl = start(volumeCtl);
    const { signal } = ctl;
    const live = () => volumeCtl === ctl && !signal.aborted;
    show('Computing volume…');
    const opts = {
      base, custom, maxPixels: full ? Infinity : QUICK_MAX_PIXELS, vertexZ: vertexZ ?? undefined, signal,
      onProgress: (f) => { if (live()) show(percent(f)); },
    };
    try {
      if (flights.length === 1) {
        const r = await computeVolume(await getDsm(flights[0]), ring, opts);
        if (!live()) return null;
        show(volumeText(r, flights[0]));
        return r;
      }
      // Same polygon on both dates; each date's own surface (and, for vertex bases, its own base).
      // Each date's window is read once for its volume and the change.
      const [a, b] = flights;
      const [da, db] = await Promise.all([getDsm(a), getDsm(b)]);
      const { ra, rb, ch } = await computeCompare(da, db, ring, opts);
      if (!live()) return null;
      show(compareVolumeText(ch, ra, rb, a, b));
      return [ra, rb, ch];
    } catch (e) {
      if (isAbort(e, signal)) return null;
      if (live()) show(updated() ? FLIGHT_UPDATED : `Volume failed: ${e.message}`);
      console.error(e);
      return null;
    } finally { if (volumeCtl === ctl) volumeCtl = null; }
  }
  /** Stop the running volume, if any (true when one was running). */
  function cancelVolume() {
    const was = !!volumeCtl;
    volumeCtl?.abort();
    volumeCtl = null;
    return was;
  }

  /** Label and detail for a Volume markup on flight `f`; vertexZ (ft) when the corners were picked in 3D. */
  async function volumeMarkup(f, ring, vertexZ) {
    let r;
    try { r = await computeVolume(await getDsm(f), ring, { base: 'triangulated', vertexZ: vertexZ ?? undefined, maxPixels: QUICK_MAX_PIXELS }); } catch (e) {
      throw updated() ? new Error(FLIGHT_UPDATED) : e; // a replaced flight's file: say so, not "Error fetching data."
    }
    return { label: volumeMarkupLabel(r), detail: volumeMarkupDetail(r, f, !!vertexZ), result: r };
  }

  /**
   * Elevation profile along `corners` on each flight. `show(text)` for progress and errors,
   * `done(prof, caution)` for the result and its height caution line ('' when none).
   */
  async function profile({ flights, corners }, { show, done }) {
    const ctl = profileCtl = start(profileCtl);
    const { signal } = ctl;
    const live = () => profileCtl === ctl && !signal.aborted;
    show('Reading heights along the line…');
    try {
      const dsms = await Promise.all(flights.map(async (f) => ({ dsm: await getDsm(f), label: f.date })));
      const prof = await computeProfile(dsms, corners, crs, { signal });
      if (live()) done(prof, heightsCaution(flights));
    } catch (e) {
      if (isAbort(e, signal)) return;
      if (live()) show(updated() ? FLIGHT_UPDATED : `Profile failed: ${e.message}`);
      console.error(e);
    } finally { if (profileCtl === ctl) profileCtl = null; }
  }
  const cancelProfile = () => { profileCtl?.abort(); profileCtl = null; };

  return { getDsm, volume, cancelVolume, volumeMarkup, profile, cancelProfile };
}

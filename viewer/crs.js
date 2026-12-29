// The site's coordinate system, as the viewer needs it. Plain functions, no DOM, so `node --test` can load it.
//
// site.json (written by the app) carries `crs`, `units`, `vUnits`, `crsName`, `vName`, `proj4` and
// `heightsWarning`. The system is the site's own, stored when its first flight is converted. A site
// with none stored (null or missing `proj4`) has no system here either: the viewer never assumes one.

// What the pages say for a site that has flights but no stored system.
export const NO_SYSTEM = 'This site has no coordinate system on record, so its data cannot be placed on the map. It is set when a flight is converted.';

// Display DSM (EPSG:3857 COG) heights are meters because GDAL converts them when reprojecting; flights
// built by the cloud converter say otherwise with `dsmDisplayFt`. 1 m = 3937/1200 US survey ft.
export const DSM_DISPLAY_FT_DEFAULT = 3937 / 1200;

// Units to feet. "ft" on a ftUS site stays the US survey foot (factor 1), so numbers on such a site never change.
const TO_FT = { ftUS: 1, ft: 1, m: 1 / 0.3048 };
const isUnit = (u) => Object.hasOwn(TO_FT, u);
const present = (s) => typeof s === 'string' && s.trim() !== '';

function unitFromProj4(p) {
  const m = /\+units=(\S+)/.exec(p);
  if (!m) return 'm'; // proj4's default
  return m[1] === 'us-ft' ? 'ftUS' : m[1] === 'ft' ? 'ft' : 'm';
}

// "EPSG:6428+6360" → "EPSG:6428"; "6342" → "EPSG:6342"; "custom" → "SITE:custom".
function keyFrom(crs) {
  const h = present(crs) ? crs.split('+')[0].trim() : '';
  if (/^EPSG:\d+$/i.test(h)) return h.toUpperCase();
  if (/^\d+$/.test(h)) return `EPSG:${h}`;
  return `SITE:${h || 'site'}`;
}

/**
 * The site's system, or null when it has none stored.
 * @returns {{ key: string, proj4: string, unit: 'ftUS'|'ft'|'m', hToFt: number, vToFt: number,
 *             label: string, name: string, vName: string, heightsWarning: boolean } | null}
 */
export function siteCrs(site) {
  const s = site ?? {};
  if (!present(s.proj4)) return null;
  const key = keyFrom(s.crs);
  const proj4 = s.proj4;
  const unit = isUnit(s.units) ? s.units : unitFromProj4(proj4);
  const vUnit = isUnit(s.vUnits) ? s.vUnits : unit;
  return {
    key,
    proj4,
    unit,
    hToFt: TO_FT[unit],
    vToFt: TO_FT[vUnit],
    label: unit,
    name: present(s.crsName) ? s.crsName : s.crs ?? key,
    vName: present(s.vName) ? s.vName : '',
    heightsWarning: s.heightsWarning === true,
  };
}

/**
 * For a site with photos and no map: feet around the photos, true to scale there, so distances and
 * areas can be measured. `local` says it is not a system on record: the pages show latitude and
 * longitude, never its eastings and northings. A site gets its own system with its first flight.
 */
export function localCrs(mediaDays) {
  const days = (mediaDays ?? []).filter((d) => [d?.south, d?.north, d?.west, d?.east].every(Number.isFinite));
  if (!days.length) return null;
  const mid = (lo, hi) => (Math.min(...days.map((d) => d[lo])) + Math.max(...days.map((d) => d[hi]))) / 2;
  return {
    key: 'SITE:local',
    proj4: `+proj=tmerc +lat_0=${mid('south', 'north')} +lon_0=${mid('west', 'east')} +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=ft +no_defs`,
    unit: 'ft', hToFt: 1, vToFt: 1, label: 'ft', name: '', vName: '', heightsWarning: false, local: true,
  };
}

// Factor from the display DSM's values to feet: the first flight that says, else meters.
// (For flights converted before per-flight `heights`; see flightDisplayFt.)
export function dsmDisplayFt(site) {
  const f = (site?.flights ?? []).find((x) => Number.isFinite(x?.dsmDisplayFt) && x.dsmDisplayFt > 0);
  return f ? f.dsmDisplayFt : DSM_DISPLAY_FT_DEFAULT;
}

// Per-flight height facts, written by the converter into each flight entry as `heights`:
// { datum, tagged, unit, toFt, displayFt, offsetFromPreviousFt, previousDir, suspect }.
// Older flights have none; they keep the site-wide factors above.
const factor = (v) => Number.isFinite(v) && v > 0;

/** Feet per unit of this flight's analysis DSM (dsm_native): its own heights.toFt, else the site's vToFt. */
export const flightToFt = (f, crs) => (factor(f?.heights?.toFt) ? f.heights.toFt : crs.vToFt);

/** Feet per unit of this flight's display DSM: its own heights.displayFt, else dsmDisplayFt(site). */
export const flightDisplayFt = (site, f) => (factor(f?.heights?.displayFt) ? f.heights.displayFt : dsmDisplayFt(site));

// ---- Client-visible coordinate-system wording ----
// Text is built from site.json's crsName / vName, falling back to the code. One system has fixed
// wording, kept from before sites named their own: a site that says it is in EPSG:6428 + 6360.

export const HEIGHTS_NOTE = 'Heights are ellipsoidal, as exported (no vertical datum).';

// Handover sheet wording for the known EPSG codes.
const CRS_WORDS = {
  'EPSG:6428': 'NAD83(2011) / Colorado Central (EPSG:6428)',
  'EPSG:6360': 'NAVD88 heights (EPSG:6360)',
};
// Footer wording for EPSG:6428 + 6360, as it was once hard-coded in map.html and 3d.html.
const EPSG6428_MAP_FOOTER = 'NAD83(2011) / Colorado Central (ftUS) + NAVD88 (ftUS) · EPSG:6428+6360';
const EPSG6428_3D_FOOTER = 'EPSG:6428+6360 · ftUS';

const named = (s) => (present(s) ? s.trim() : '');
// "EPSG:6428+6360" → ["EPSG:6428", "EPSG:6360"]; "6428" → "EPSG:6428"; missing → [undefined, undefined].
function codes(site) {
  return String(site?.crs ?? '').split('+').map((c) => (c && !c.startsWith('EPSG:') ? `EPSG:${c}` : c));
}
const isEpsg6428 = (site) => {
  const [hz, vt] = codes(site);
  return hz === 'EPSG:6428' && (!vt || vt === 'EPSG:6360');
};

// { horizontal, vertical } for the handover sheet.
export function coordWords(site) {
  const [hz, vt] = codes(site);
  const c = siteCrs(site);
  return {
    horizontal: CRS_WORDS[hz] ?? (named(site?.crsName) || hz || ''),
    vertical: c?.heightsWarning ? HEIGHTS_NOTE : CRS_WORDS[vt] ?? (named(site?.vName) || vt || ''),
  };
}

// { map, threeD } for the footers of map.html and 3d.html.
export function footerText(site) {
  if (isEpsg6428(site)) return { map: EPSG6428_MAP_FOOTER, threeD: EPSG6428_3D_FOOTER };
  const c = siteCrs(site);
  if (!c) return { map: '', threeD: '' };
  const code = present(site?.crs) ? site.crs : c.key;
  const v = c.heightsWarning ? ` · ${HEIGHTS_NOTE}` : c.vName ? ` + ${c.vName}` : '';
  return { map: `${c.name}${v} · ${code}`, threeD: `${c.name} · ${c.label}` };
}

// The site's coordinate system, as the viewer needs it. Plain functions, no DOM, so `node --test` can load it.
//
// site.json (written by the portal) carries `crs`, `units`, `vUnits`, `crsName`, `vName`, `proj4` and
// `heightsWarning`. A site with no stored system has null/missing values; the viewer then uses
// NAD83(2011) / Colorado Central (ftUS), EPSG:6428, exactly as it did before sites had their own.

// NAD83(2011) / Colorado Central (ftUS).
export const EPSG6428_PROJ4 =
  '+proj=lcc +lat_0=37.8333333333333 +lon_0=-105.5 +lat_1=39.75 +lat_2=38.45 ' +
  '+x_0=914401.828803658 +y_0=304800.609601219 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs';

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
 * @returns {{ key: string, proj4: string, unit: 'ftUS'|'ft'|'m', hToFt: number, vToFt: number,
 *             label: string, name: string, vName: string, heightsWarning: boolean }}
 */
export function siteCrs(site) {
  const s = site ?? {};
  const own = present(s.proj4);
  const key = own ? keyFrom(s.crs) : 'EPSG:6428';
  const proj4 = own ? s.proj4 : EPSG6428_PROJ4;
  const unit = own ? (isUnit(s.units) ? s.units : unitFromProj4(proj4)) : 'ftUS';
  const vUnit = own && isUnit(s.vUnits) ? s.vUnits : unit;
  return {
    key,
    proj4,
    unit,
    hToFt: TO_FT[unit],
    vToFt: TO_FT[vUnit],
    label: unit,
    name: present(s.crsName) ? s.crsName : own ? s.crs ?? key : 'NAD83(2011) / Colorado Central (ftUS)',
    vName: present(s.vName) ? s.vName : own ? '' : 'NAVD88 height (ftUS)',
    heightsWarning: s.heightsWarning === true,
  };
}

// Factor from the display DSM's values to feet: the first flight that says, else meters.
export function dsmDisplayFt(site) {
  const f = (site?.flights ?? []).find((x) => Number.isFinite(x?.dsmDisplayFt) && x.dsmDisplayFt > 0);
  return f ? f.dsmDisplayFt : DSM_DISPLAY_FT_DEFAULT;
}

// ---- Client-visible coordinate-system wording ----
// A site in EPSG:6428 + 6360 keeps the exact wording it has always had on every surface. Any other system
// builds its text from site.json's crsName / vName, falling back to the code.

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
  const c = siteCrs(site);
  return c.key === 'EPSG:6428' && (!vt || vt === 'EPSG:6360') && (hz === 'EPSG:6428' || !present(site?.proj4));
};

// { horizontal, vertical } for the handover sheet.
export function coordWords(site) {
  const [hz, vt] = codes(site);
  const c = siteCrs(site);
  return {
    horizontal: CRS_WORDS[hz] ?? (named(site?.crsName) || hz || ''),
    vertical: c.heightsWarning ? HEIGHTS_NOTE : CRS_WORDS[vt] ?? (named(site?.vName) || vt || ''),
  };
}

// { map, threeD } for the footers of map.html and 3d.html.
export function footerText(site) {
  if (isEpsg6428(site)) return { map: EPSG6428_MAP_FOOTER, threeD: EPSG6428_3D_FOOTER };
  const c = siteCrs(site);
  const code = present(site?.crs) ? site.crs : c.key;
  const v = c.heightsWarning ? ` · ${HEIGHTS_NOTE}` : c.vName ? ` + ${c.vName}` : '';
  return { map: `${c.name}${v} · ${code}`, threeD: `${c.name} · ${c.label}` };
}

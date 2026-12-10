// The copy's own settings, as site.json carries them (the app reads them from its configuration:
// app/src/server/settings.ts). Nothing here is fixed when the viewer is built, so one built viewer
// serves any copy. Plain functions, no DOM, so `node --test` can load it.
const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** Who delivers the data: the handover sheet's heading. */
export const orgName = (site) => text(site?.org) || 'SiteFlyte';

/** The handover sheet's contact line; a part that isn't set is ''. */
export function contactOf(site) {
  const c = site?.contact ?? {};
  return { name: text(c.name), phone: text(c.phone), email: text(c.email) };
}

/** The copy's Esri basemap key, or '' for none (the Esri basemaps are then not offered). */
export function esriKey(site) {
  const k = text(site?.esriKey);
  return /^[A-Za-z0-9_\-.]{10,600}$/.test(k) ? k : '';
}

/**
 * Where this copy's source code can be had (the app's SOURCE_URL setting), or '' when site.json
 * carries none or something other than a plain https address. The link is then left off.
 */
export function sourceUrl(site) {
  const v = text(site?.sourceUrl);
  if (!v || v.length > 300 || /[\s"'<>`\\]/.test(v)) return '';
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : '';
  } catch {
    return '';
  }
}

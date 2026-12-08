// Client handover sheet: one template for the portal panel, the printable page (handover.html)
// and the PDF that goes out with each delivery (pipeline/handover_pdf.mjs). Plain string building,
// no DOM, so Node can import it too.
//
// Data: the flight's `handover` object in site.json (published inside flight.json, so clients can read
// everything here; internal QC such as checkpoint results never goes in it):
//   {
//     "captureStart": "10:05", "captureEnd": "10:40",   local time at the site (optional)
//     "delivered": "2026-11-18",                         date the deliverables went out
//     "accuracyChecked": true,                           checked against known points before delivery
//     "coordinates": { "horizontal": "...", "vertical": "..." },   optional; default from the site CRS
//     "files": [{ "name": "...", "use": "...", "open": "..." }],   optional; default from the layers
//     "volumes": true,                                   adds the volumes report row
//     "gaps": ["North fence line outside the flight area"],
//     "changes": "First flight of this site"
//   }
import { siteCrs, coordWords, HEIGHTS_NOTE } from './crs.js';

// Who delivers the data: set at build time (see .env.example). `import.meta.env` is undefined in Node
// (`node --test`), so it is read defensively. A missing value is left off the sheet.
const env = import.meta.env ?? {};
const text = (v) => (typeof v === 'string' ? v.trim() : '');
export const ORG_NAME = text(env.VITE_ORG_NAME) || 'SiteFlyte';
export const CONTACT = {
  name: text(env.VITE_CONTACT_NAME),
  phone: text(env.VITE_CONTACT_PHONE),
  email: text(env.VITE_CONTACT_EMAIL),
};

// The "not a land survey" wording shown on every sheet.
export const DISCLAIMER =
  'Our data is for informational, planning and visualization use. It does not establish property ' +
  'boundaries or stand in for certified design without verification by a Licensed Professional Land ' +
  'Surveyor. We do not stamp anything.';

const USE_LINE = 'Good for progress tracking, quantities, and coordination.';
const CHECKED_LINE = 'Checked against known points on site before delivery.';

const FILE_ROWS = {
  ortho: { name: 'Orthomosaic (GeoTIFF)', use: 'Scaled top-down photo of the site', open: 'Portal, QGIS, Civil 3D, Global Mapper' },
  dsm: { name: 'Surface model (GeoTIFF)', use: 'Ground and structure heights', open: 'Portal, QGIS, Civil 3D' },
  pointcloud: { name: 'Point cloud (LAZ)', use: '3D points for modeling and checks', open: 'Portal (3D), CloudCompare' },
  mesh: { name: '3D mesh', use: 'Textured 3D model of the site', open: 'Portal (3D)' },
};
const VOLUMES_ROW = { name: 'Volumes report (PDF)', use: 'Cut, fill, and net in yd³', open: 'Any PDF reader' };

export const hasHandover = (flight) => !!flight?.handover && typeof flight.handover === 'object';

// Escape text for HTML. Exported so other HTML-taking code (the 360° caption) uses the same one.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// "Questions: name, phone, email" for the sheet's footer, with only the parts that are set; '' with none.
export function contactHtml(c = CONTACT) {
  const name = text(c?.name), phone = text(c?.phone), email = text(c?.email);
  const parts = [esc(name), esc(phone), email && `<a href="mailto:${esc(email)}">${esc(email)}</a>`].filter(Boolean);
  return parts.length ? `Questions: ${parts.join(', ')}` : '';
}

function fmtDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ''));
  if (!m) return iso ? String(iso) : '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' });
}

// Site CRS → plain words (crs.js: EPSG:6428 + 6360 keeps its wording; other systems use crsName / vName, else the code).
function coordinates(site, h) {
  const w = coordWords(site);
  return { horizontal: h.coordinates?.horizontal ?? w.horizontal, vertical: h.coordinates?.vertical ?? w.vertical };
}

// The viewer shows feet. A ftUS site (and any site without its own system) is in US survey feet.
const UNIT_WORDS = { ftUS: { long: 'US survey feet', short: 'US survey ft' }, ft: { long: 'feet', short: 'ft' }, m: { long: 'feet', short: 'ft' } };

// Everything the sheet shows, as plain data (escaped later).
export function handoverModel(site, flight) {
  const h = flight?.handover ?? {};
  const crs = siteCrs(site);
  const time = h.captureStart && h.captureEnd ? `${h.captureStart} to ${h.captureEnd} (local time)` : h.captureStart ? `${h.captureStart} (local time)` : '';
  const files = Array.isArray(h.files) && h.files.length
    ? h.files
    : [...(flight?.layers ?? []).map((l) => FILE_ROWS[l]).filter(Boolean), ...(h.volumes ? [VOLUMES_ROW] : [])];
  return {
    project: site?.name ?? site?.site ?? '',
    code: site?.site ?? '',
    captured: [fmtDate(flight?.date), time].filter(Boolean).join(', '),
    delivered: fmtDate(h.delivered),
    files,
    coords: coordinates(site, h),
    units: UNIT_WORDS[crs.unit] ?? UNIT_WORDS.ftUS,
    heightsNote: crs.heightsWarning ? HEIGHTS_NOTE : '',
    accuracy: h.accuracyChecked ? `${CHECKED_LINE} ${USE_LINE}` : USE_LINE,
    gaps: (Array.isArray(h.gaps) ? h.gaps : []).filter((g) => String(g).trim()),
    changes: h.changes ? String(h.changes) : '',
  };
}

// The full one-page sheet (printable page and PDF). `portalUrl` is optional.
export function handoverSheetHtml(site, flight, { portalUrl } = {}) {
  const m = handoverModel(site, flight);
  const row = (k, v) => (v ? `<tr><th>${esc(k)}</th><td>${v}</td></tr>` : '');
  return `
<article class="ho-sheet">
  <header class="ho-head">
    <div class="ho-brand">${esc(ORG_NAME)}</div>
    <h1>Deliverable handover</h1>
  </header>
  <table class="ho-facts">
    ${row('Project', esc(m.project))}
    ${row('Site code', esc(m.code))}
    ${row('Portal', portalUrl ? `<a href="${esc(portalUrl)}">${esc(portalUrl)}</a>` : '')}
    ${row('Captured', esc(m.captured))}
    ${row('Delivered', esc(m.delivered))}
  </table>

  <h2>What's included</h2>
  <table class="ho-files">
    <thead><tr><th>File</th><th>What it's for</th><th>How to open it</th></tr></thead>
    <tbody>${m.files.map((f) => `<tr><td>${esc(f.name)}</td><td>${esc(f.use)}</td><td>${esc(f.open)}</td></tr>`).join('')}</tbody>
  </table>

  <h2>Coordinates and units</h2>
  <p>${esc([m.coords.horizontal, m.coords.vertical].filter(Boolean).join('; '))}${m.coords.horizontal || m.coords.vertical ? '. ' : ''}All measurements in ${esc(m.units.long)}.</p>

  <h2>How accurate is it</h2>
  <p>${esc(m.accuracy)}</p>
  <p class="ho-disclaimer"><strong>Not a land survey:</strong> ${esc(DISCLAIMER)}</p>

  <h2>Known gaps and cautions</h2>
  ${m.gaps.length ? `<ul>${m.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>` : '<p>None noted for this flight.</p>'}

  <h2>Changes since the last flight</h2>
  <p>${esc(m.changes || 'Not noted for this flight.')}</p>

  <footer class="ho-foot">${m.heightsNote ? `<div>${esc(m.heightsNote)}</div>` : ''}${contactHtml()}</footer>
</article>`;
}

// Styles for the sheet (printable page and PDF). Letter size, light background for print.
export const HANDOVER_CSS = `
@page { size: Letter; margin: 0.6in; }
.ho-sheet { max-width: 7.3in; margin: 0 auto; color: #1a1f29; background: #fff; font: 10.5pt/1.45 Barlow, "Segoe UI", Arial, sans-serif; }
.ho-sheet a { color: #1E5BD8; }
.ho-head { border-bottom: 3px solid #0B1F3A; padding-bottom: 6px; margin-bottom: 10px; }
.ho-brand { font: 600 10pt "Barlow Condensed", "Segoe UI", Arial, sans-serif; letter-spacing: .08em; text-transform: uppercase; color: #C62828; }
.ho-sheet h1 { margin: 2px 0 0; font: 700 20pt "Barlow Condensed", "Segoe UI", Arial, sans-serif; color: #0B1F3A; }
.ho-sheet h2 { margin: 14px 0 4px; font: 700 11.5pt "Barlow Condensed", "Segoe UI", Arial, sans-serif; text-transform: uppercase; letter-spacing: .04em; color: #0B1F3A; }
.ho-sheet p { margin: 0 0 6px; }
.ho-sheet ul { margin: 0 0 6px; padding-left: 18px; }
.ho-sheet table { border-collapse: collapse; width: 100%; }
.ho-facts th { text-align: left; width: 1.1in; color: #4a5260; font-weight: 600; padding: 2px 0; vertical-align: top; }
.ho-facts td { padding: 2px 0; }
.ho-files th, .ho-files td { border: 1px solid #cfd5dd; padding: 4px 6px; text-align: left; vertical-align: top; }
.ho-files thead th { background: #E3DDDC; color: #0B1F3A; }
.ho-disclaimer { font-size: 9.5pt; color: #4a5260; border-left: 3px solid #C62828; padding-left: 8px; }
.ho-foot { margin-top: 16px; padding-top: 6px; border-top: 1px solid #cfd5dd; font-size: 9.5pt; color: #4a5260; }
`;

// Short version for the viewer's sidebar, with a link to the full sheet.
export function handoverPanelHtml(site, flight, sheetHref) {
  const m = handoverModel(site, flight);
  return `
<h2>Handover</h2>
<div class="ho-panel">
  ${m.delivered ? `<div><span>Delivered</span> ${esc(m.delivered)}</div>` : ''}
  <div><span>Coordinates</span> ${esc(m.coords.horizontal || '—')}${m.coords.vertical ? `; ${esc(m.coords.vertical)}` : ''}; ${esc(m.units.short)}</div>
  <div><span>Accuracy</span> ${esc(m.accuracy)}</div>
  <div><span>Known gaps</span> ${m.gaps.length ? esc(m.gaps.join('; ')) : 'None noted.'}</div>
  <a class="ho-open" href="${esc(sheetHref)}" target="_blank" rel="noopener">Full handover sheet (print or save as PDF)</a>
</div>`;
}

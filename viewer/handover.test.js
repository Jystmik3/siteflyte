import test from 'node:test';
import assert from 'node:assert/strict';
import { handoverModel, handoverSheetHtml, handoverPanelHtml, esc, contactHtml, CONTACT, ORG_NAME } from './handover.js';

const flight = { date: '2026-11-17', layers: ['ortho'], handover: { delivered: '2026-11-18' } };

test('older site.json (no crsName / vName): the wording is what it always was', () => {
  const m = handoverModel({ site: 'DEMO', crs: 'EPSG:6428+6360', units: 'ftUS' }, flight);
  assert.equal(m.coords.horizontal, 'NAD83(2011) / Colorado Central (EPSG:6428)');
  assert.equal(m.coords.vertical, 'NAVD88 heights (EPSG:6360)');
  assert.equal(m.heightsNote, '');
  assert.match(handoverSheetHtml({ crs: 'EPSG:6428+6360' }, flight), /All measurements in US survey feet\./);
});

test('crsName and vName win when the site has them', () => {
  const m = handoverModel({ site: 'X', crs: 'EPSG:6342', crsName: 'NAD83(2011) / UTM zone 13N', vName: 'NAVD88 height (m)', units: 'm', proj4: '+proj=utm +zone=13 +units=m' }, flight);
  assert.equal(m.coords.horizontal, 'NAD83(2011) / UTM zone 13N');
  assert.equal(m.coords.vertical, 'NAVD88 height (m)');
  assert.equal(m.units.long, 'feet');
});

test('heightsWarning adds the ellipsoidal-heights note to the sheet footer and the panel', () => {
  const site = { site: 'X', crs: 'EPSG:6342', units: 'm', proj4: '+proj=utm +zone=13 +units=m', heightsWarning: true };
  const note = 'Heights are ellipsoidal, as exported (no vertical datum).';
  assert.ok(handoverSheetHtml(site, flight).includes(`<footer class="ho-foot"><div>${note}</div>`));
  assert.ok(handoverPanelHtml(site, flight, './h.html').includes(note));
  assert.ok(!handoverSheetHtml({ ...site, heightsWarning: false }, flight).includes('ellipsoidal'));
});

// ---- EPSG:6428+6360 wording must stay byte-identical, with and without the Task 1 fields in site.json ----
import { footerText, coordWords } from './crs.js';
import { EPSG6428_PROJ4 } from './crs.js';

const CO_OLD = { site: 'DEMO', crs: 'EPSG:6428+6360', units: 'ftUS' };
const CO_NEW = { ...CO_OLD, vUnits: 'ftUS', crsName: 'NAD83(2011) / Colorado Central (ftUS)', vName: 'NAVD88 height (ftUS)', proj4: EPSG6428_PROJ4, heightsWarning: false };
const CO_NULL = { site: 'DEMO', crs: null, units: null, vUnits: null, crsName: null, vName: null, proj4: null, heightsWarning: false };
const METERS = { site: 'MET', crs: 'custom', units: 'm', vUnits: 'm', crsName: 'Project grid (custom, m)', vName: 'Local height (m)', proj4: '+proj=tmerc +lat_0=40 +lon_0=-105 +k=1 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs', heightsWarning: false };

for (const [label, site] of [['without Task 1 fields', CO_OLD], ['with Task 1 fields', CO_NEW]]) {
  test(`EPSG:6428+6360 footers are exactly today's strings (${label})`, () => {
    const f = footerText(site);
    assert.equal(f.map, 'NAD83(2011) / Colorado Central (ftUS) + NAVD88 (ftUS) · EPSG:6428+6360');
    assert.equal(f.threeD, 'EPSG:6428+6360 · ftUS');
  });
  test(`EPSG:6428+6360 handover coordinates are exactly today's text (${label})`, () => {
    assert.deepEqual(coordWords(site), { horizontal: 'NAD83(2011) / Colorado Central (EPSG:6428)', vertical: 'NAVD88 heights (EPSG:6360)' });
    const html = handoverSheetHtml(site, flight);
    assert.ok(html.includes('<p>NAD83(2011) / Colorado Central (EPSG:6428); NAVD88 heights (EPSG:6360). All measurements in US survey feet.</p>'));
    assert.ok(handoverPanelHtml(site, flight, './h.html').includes('NAD83(2011) / Colorado Central (EPSG:6428); NAVD88 heights (EPSG:6360); US survey ft'));
  });
}

test('null system fields (site with nothing stored) keep the EPSG:6428+6360 footers', () => {
  assert.deepEqual(footerText(CO_NULL), { map: 'NAD83(2011) / Colorado Central (ftUS) + NAVD88 (ftUS) · EPSG:6428+6360', threeD: 'EPSG:6428+6360 · ftUS' });
});

test('a meters custom site gets its own name in the map footer, 3D footer and handover sheet', () => {
  const f = footerText(METERS);
  assert.equal(f.map, 'Project grid (custom, m) + Local height (m) · custom');
  assert.equal(f.threeD, 'Project grid (custom, m) · m');
  assert.ok(!f.map.includes('6428') && !f.threeD.includes('6428'));
  const html = handoverSheetHtml(METERS, flight);
  assert.ok(html.includes('<p>Project grid (custom, m); Local height (m). All measurements in feet.</p>'));
  assert.ok(!html.includes('Colorado Central'));
});

test('heightsWarning: the vertical part says heights are ellipsoidal (sheet and footer)', () => {
  const site = { ...METERS, vName: 'x', heightsWarning: true };
  assert.equal(coordWords(site).vertical, 'Heights are ellipsoidal, as exported (no vertical datum).');
  assert.ok(footerText(site).map.includes('Heights are ellipsoidal, as exported (no vertical datum).'));
});

test('esc turns markup into plain text (used for the 360° caption, F-02)', () => {
  assert.equal(esc('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(esc(`"a" & 'b'`), '&quot;a&quot; &amp; &#39;b&#39;');
  assert.equal(esc(undefined), '');
  assert.equal(esc(''), '');
});

test('without build-time settings: neutral brand, no contact line', () => {
  assert.equal(ORG_NAME, 'SiteFlyte');
  assert.deepEqual(CONTACT, { name: '', phone: '', email: '' });
  const html = handoverSheetHtml({ site: 'DEMO', crs: 'EPSG:6428+6360' }, flight);
  assert.ok(html.includes('<div class="ho-brand">SiteFlyte</div>'));
  assert.ok(html.includes('<footer class="ho-foot"></footer>'));
  assert.ok(!html.includes('Questions:'));
});

test('contact line shows only the parts that are set', () => {
  assert.equal(contactHtml({ name: 'Pat Example', phone: '555-0100', email: 'pat@example.com' }),
    'Questions: Pat Example, 555-0100, <a href="mailto:pat@example.com">pat@example.com</a>');
  assert.equal(contactHtml({ name: 'Pat Example', phone: '', email: undefined }), 'Questions: Pat Example');
  assert.equal(contactHtml({ email: ' pat@example.com ' }), 'Questions: <a href="mailto:pat@example.com">pat@example.com</a>');
  assert.equal(contactHtml({ name: '<b>' }), 'Questions: &lt;b&gt;');
  assert.equal(contactHtml({}), '');
});

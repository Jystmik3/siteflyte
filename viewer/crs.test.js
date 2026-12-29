import test from 'node:test';
import assert from 'node:assert/strict';
import { siteCrs, dsmDisplayFt, flightToFt, flightDisplayFt, footerText, coordWords, localCrs } from './crs.js';
import proj4 from 'proj4';

// A real system used as test data: NAD83(2011) / Colorado Central (ftUS), EPSG:6428.
const P6428 = '+proj=lcc +lat_0=37.8333333333333 +lon_0=-105.5 +lat_1=39.75 +lat_2=38.45 +x_0=914401.828803658 +y_0=304800.609601219 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs';

test('EPSG:6428+6360 from site.json', () => { const c = siteCrs({ crs: 'EPSG:6428+6360', units: 'ftUS', vUnits: 'ftUS', proj4: P6428 }); assert.equal(c.key, 'EPSG:6428'); assert.equal(c.hToFt, 1); assert.equal(c.vToFt, 1); });
test('no proj4, no system: nothing is assumed', () => {
  assert.equal(siteCrs({ crs: 'EPSG:6428+6360', units: 'ftUS' }), null);
  assert.equal(siteCrs({ crs: null, units: null, vUnits: null, proj4: null, crsName: null, vName: null, heightsWarning: false }), null);
  assert.equal(siteCrs({ proj4: '  ' }), null);
  assert.equal(siteCrs(undefined), null);
});
test('no system: empty footers and coordinate words, no throw', () => {
  assert.deepEqual(footerText({ site: 'X', proj4: null }), { map: '', threeD: '' });
  assert.deepEqual(coordWords({ site: 'X', proj4: null }), { horizontal: '', vertical: '' });
});
test('meters site', () => { const c = siteCrs({ crs: 'EPSG:6342', units: 'm', vUnits: 'm', proj4: '+proj=utm +zone=13 +ellps=GRS80 +units=m +no_defs' }); assert.equal(c.hToFt, 1 / 0.3048); assert.equal(c.label, 'm'); });
test('custom crs gets a unique key', () => assert.match(siteCrs({ crs: 'custom', units: 'ft', proj4: '+proj=tmerc …' }).key, /^SITE:/));
test('display DSM factor', () => { assert.equal(dsmDisplayFt({ flights: [{}] }), 3937 / 1200); assert.equal(dsmDisplayFt({ flights: [{ dsmDisplayFt: 1 }] }), 1); });

test('vToFt follows vUnits, else units', () => {
  const p = '+proj=utm +zone=13 +ellps=GRS80 +units=m +no_defs';
  assert.equal(siteCrs({ crs: 'EPSG:6342', units: 'm', vUnits: 'ftUS', proj4: p }).vToFt, 1);
  assert.equal(siteCrs({ crs: 'EPSG:6342', units: 'm', vUnits: 'ftUS', proj4: p }).hToFt, 1 / 0.3048);
  assert.equal(siteCrs({ crs: 'EPSG:6342', units: 'm', proj4: p }).vToFt, 1 / 0.3048);
  assert.equal(siteCrs({ crs: 'EPSG:6342', units: 'm', vUnits: null, proj4: p }).vToFt, 1 / 0.3048);
});
test('names and heightsWarning come from site.json', () => {
  const c = siteCrs({ crs: 'EPSG:6342', units: 'm', proj4: '+proj=utm +zone=13 +units=m', crsName: 'NAD83(2011) / UTM zone 13N', vName: 'Ellipsoidal height (m)', heightsWarning: true });
  assert.equal(c.name, 'NAD83(2011) / UTM zone 13N'); assert.equal(c.vName, 'Ellipsoidal height (m)'); assert.equal(c.heightsWarning, true);
});
test('EPSG key is normalized; units fall back to the proj4 +units', () => {
  assert.equal(siteCrs({ crs: '6342+5703', proj4: '+proj=utm +zone=13 +units=m' }).key, 'EPSG:6342');
  assert.equal(siteCrs({ crs: 'EPSG:6428', proj4: P6428 }).label, 'ftUS');
  assert.equal(siteCrs({ crs: 'custom', proj4: '+proj=tmerc +units=ft' }).label, 'ft');
});
test('dsmDisplayFt takes the first flight that has it', () => {
  assert.equal(dsmDisplayFt({ flights: [{}, { dsmDisplayFt: 1 }, { dsmDisplayFt: 2 }] }), 1);
  assert.equal(dsmDisplayFt({ flights: [] }), 3937 / 1200);
  assert.equal(dsmDisplayFt({}), 3937 / 1200);
});

test('per-flight height factors: each flight its own, older flights as before', () => {
  const site = { flights: [{ dsmDisplayFt: 1 }, { heights: { toFt: 3937 / 1200, displayFt: 1 / 0.3048 } }, {}] };
  const crs = { vToFt: 1 };
  assert.equal(flightToFt(site.flights[1], crs), 3937 / 1200);
  assert.equal(flightDisplayFt(site, site.flights[1]), 1 / 0.3048);
  // No `heights`: the site's vertical factor, and the first flight's display factor (as before).
  assert.equal(flightToFt(site.flights[2], crs), 1);
  assert.equal(flightDisplayFt(site, site.flights[2]), 1);
  assert.equal(flightDisplayFt({ flights: [{}] }, {}), 3937 / 1200);
  // Missing or unusable numbers fall back too.
  assert.equal(flightToFt({ heights: { toFt: 0 } }, crs), 1);
  assert.equal(flightToFt({ heights: { unit: 'm' } }, crs), 1);
  assert.equal(flightDisplayFt(site, { heights: { displayFt: NaN } }), 1);
});

test('a site with photos and no map is measured in true feet around them', () => {
  const c = localCrs([{ dir: '20261228', south: 39.66, north: 39.68, west: -104.92, east: -104.9 }]);
  assert.equal(c.local, true);
  const to = proj4('EPSG:4326', c.proj4);
  const [ax, ay] = to.forward([-104.91, 39.67]), [bx, by] = to.forward([-104.91, 39.671]);
  assert.ok(Math.hypot(ax, ay) < 0.01);
  // 0.001° of latitude here is 111.03 m = 364.3 ft.
  assert.ok(Math.abs(Math.hypot(bx - ax, by - ay) - 364.3) < 0.3);
  assert.equal(localCrs([]), null);
  assert.equal(localCrs(undefined), null);
});

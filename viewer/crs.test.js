import test from 'node:test';
import assert from 'node:assert/strict';
import { siteCrs, dsmDisplayFt, footerText, coordWords } from './crs.js';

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

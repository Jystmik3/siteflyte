import test from 'node:test';
import assert from 'node:assert/strict';
import proj4 from 'proj4';
import { labelShows, layerVisibilityKey, localAffine, pairErrorsFt, provisionalPlacement, toMapCoords } from './drawings.js';
import { applySimilarity } from './similarity.js';

const P6428 = '+proj=lcc +lat_0=37.8333333333333 +lon_0=-105.5 +lat_1=39.75 +lat_2=38.45 +x_0=914401.828803658 +y_0=304800.609601219 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs';
proj4.defs('EPSG:6428', P6428);
const ID = { a: 1, b: 0, tx: 0, ty: 0 };
const close = (a, b, eps) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('a drawing already in the site system lands where proj4 puts it', () => {
  const p = [3181099.901, 1612923.005];
  assert.deepEqual(toMapCoords(ID, 'EPSG:6428', ...p), proj4('EPSG:6428', 'EPSG:3857').forward(p));
});

test('a ground drawing scaled onto the grid lands on the grid point', () => {
  const k = 0.99972323;
  const grid = [3165143.2, 1667772.9];
  const ground = [grid[0] / k, grid[1] / k];
  const got = toMapCoords({ a: k, b: 0, tx: 0, ty: 0 }, 'EPSG:6428', ...ground);
  const want = proj4('EPSG:6428', 'EPSG:3857').forward(grid);
  close(got[0], want[0], 0.01);
  close(got[1], want[1], 0.01);
});

test('the local affine is within a few centimeters across a site', () => {
  const placement = { a: 1.0002, b: 0.0004, tx: -500, ty: 300 };
  const center = [3181000, 1612800];
  const m = localAffine(placement, 'EPSG:6428', center);
  const far = [center[0] + 1500, center[1] - 1500];
  const exact = toMapCoords(placement, 'EPSG:6428', ...far);
  const approx = [m[0] * far[0] + m[2] * far[1] + m[4], m[1] * far[0] + m[3] * far[1] + m[5]];
  // Web Mercator meters are stretched about 1.3 times at this latitude.
  close(approx[0], exact[0], 0.1);
  close(approx[1], exact[1], 0.1);
});

test('labels show from 7 px tall', () => {
  assert.equal(labelShows(7, 1, 1), true);
  assert.equal(labelShows(6.9, 1, 1), false);
  assert.equal(labelShows(2.5, 0.4, 0.1), true); // 10 px
});

test('an unplaced drawing starts centered on the view', () => {
  const s = provisionalPlacement([5000, 5000, 5400, 5300], [3181000, 1612800]);
  assert.deepEqual(applySimilarity(s, [5200, 5150]), [3181000, 1612800]);
});

test('pair errors in feet on a meters site', () => {
  const ft = pairErrorsFt({ residuals: [0.1, 0] }, 1 / 0.3048);
  close(ft[0], 0.328, 0.001);
  assert.equal(ft[1], 0);
  assert.equal(layerVisibilityKey('abc', 'C-SITE'), 'wdd-plan-layer-abc-C-SITE');
});

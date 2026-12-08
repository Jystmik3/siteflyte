import test from 'node:test';
import assert from 'node:assert/strict';
import { flightVersion, withFlightVersion, flightFileUrl, pickFlight } from './flightfiles.js';

const demo = { dir: '20261117', publishedAt: '2026-11-18T02:00:00Z', packs: ['2d', '3d'] };

test('a file URL carries the flight\'s publishedAt', () => {
  assert.equal(flightFileUrl('/data/demo', demo, 'ortho.cog.tif'),
    '/data/demo/20261117/ortho.cog.tif?v=2026-11-18T02%3A00%3A00Z');
});

test('a replaced flight gets a new URL', () => {
  const replaced = { ...demo, publishedAt: '2026-12-03T19:00:00Z', packs: ['2dabc121'] };
  assert.notEqual(flightFileUrl('/d', demo, 'dsm.cog.tif'), flightFileUrl('/d', replaced, 'dsm.cog.tif'));
});

test('without publishedAt the pack names are the version', () => {
  assert.equal(flightVersion({ dir: '20261103', packs: ['2dx', '3dx'] }), '2dx.3dx');
});

test('a flight with neither gets the plain URL', () => {
  assert.equal(flightFileUrl('/demo', { dir: '20261103' }, 'mesh/tileset.json'), '/demo/20261103/mesh/tileset.json');
  assert.equal(flightFileUrl('/demo', { dir: '20261103', packs: [] }, 'thumb.jpg'), '/demo/20261103/thumb.jpg');
});

test('a URL that already has a query gets &v=', () => {
  assert.equal(withFlightVersion('https://x.test/a/b.b3dm?x=1', demo), 'https://x.test/a/b.b3dm?x=1&v=2026-11-18T02%3A00%3A00Z');
});

test('pickFlight: the hash date, else the latest, else null', () => {
  const flights = [{ dir: '20261103' }, { dir: '20261117' }];
  assert.equal(pickFlight(flights, '20261103').dir, '20261103');
  assert.equal(pickFlight(flights, 'nope').dir, '20261117');
  assert.equal(pickFlight([], ''), null);
});

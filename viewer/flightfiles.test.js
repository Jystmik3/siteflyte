import test from 'node:test';
import assert from 'node:assert/strict';
import { flightVersion, withFlightVersion, flightFileUrl, pickFlight, addMediaDays, mapped, nameSameDayFlights } from './flightfiles.js';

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

test('a 409 for a versioned flight file is a replaced flight; other replies are not', async () => {
  const { isStaleFlightReply } = await import('./flightfiles.js');
  const o = 'https://x.siteflyte.app';
  assert.equal(isStaleFlightReply('/data/demo/20261117/dsm_native.cog.tif?v=1', 409, 'GET', '/data/demo', o), true);
  assert.equal(isStaleFlightReply(`${o}/data/demo/20261117/mesh/tile.glb?v=1`, 409, undefined, '/data/demo', o), true);
  assert.equal(isStaleFlightReply('/data/demo/20261117/dsm_native.cog.tif?v=1', 200, 'GET', '/data/demo', o), false);
  assert.equal(isStaleFlightReply('/data/demo/20261117/dsm_native.cog.tif', 409, 'GET', '/data/demo', o), false); // no version
  assert.equal(isStaleFlightReply('/data/demo/overlays/3?v=1', 409, 'PATCH', '/data/demo', o), false); // a write (closed site)
  assert.equal(isStaleFlightReply('/data/other/2026/x?v=1', 409, 'GET', '/data/demo', o), false);
  assert.equal(isStaleFlightReply('https://elsewhere.example/data/demo/a?v=1', 409, 'GET', '/data/demo', o), false);
});

test('the watching fetch passes replies through and reports a stale flight once', async () => {
  const { watchingFetch, markFlightUpdated, onFlightUpdated, flightWasUpdated } = await import('./flightfiles.js');
  const o = 'https://x.siteflyte.app';
  const reply = (status) => async () => ({ status, ok: status < 300 });
  let stale = 0;
  const ok = watchingFetch(reply(206), '/data/demo', o, () => stale++);
  assert.equal((await ok('/data/demo/1/dsm.cog.tif?v=1')).status, 206);
  const gone = watchingFetch(reply(409), '/data/demo', o, () => stale++);
  assert.equal((await gone('/data/demo/1/dsm.cog.tif?v=1')).status, 409);
  assert.equal((await gone({ url: `${o}/data/demo/1/pointcloud.copc.laz?v=1`, method: 'GET' })).status, 409); // a Request (Giro3D)
  assert.equal(stale, 2);
  let banners = 0;
  onFlightUpdated(() => banners++);
  assert.equal(flightWasUpdated(), false);
  markFlightUpdated(); markFlightUpdated();
  assert.equal(banners, 1);
  assert.equal(flightWasUpdated(), true);
  onFlightUpdated(() => banners++); // late listener runs at once
  assert.equal(banners, 2);
});

test('site.json flights changed: replaced or removed, not just added', async () => {
  const { flightsChanged } = await import('./flightfiles.js');
  const a = { dir: '1', publishedAt: 't1' }, b = { dir: '2', publishedAt: 't2' };
  assert.equal(flightsChanged([a, b], [a, b, { dir: '3', publishedAt: 't3' }]), false);
  assert.equal(flightsChanged([a, b], [a, { ...b, publishedAt: 't9' }]), true);
  assert.equal(flightsChanged([a, b], [a]), true);
});

test('a day with several flights names them (1), (2) …; a day with one is unchanged (WET-96)', async () => {
  const { nameSameDayFlights, dayOf, pickFlight } = await import('./flightfiles.js');
  const flights = nameSameDayFlights([
    { dir: '20261222', date: '2026-12-22', short: 'Dec 22' },
    { dir: '20261223', date: '2026-12-23', short: 'Dec 23' },
    { dir: '20261223-02', date: '2026-12-23', short: 'Dec 23' },
    { dir: '20261223-04', date: '2026-12-23', short: 'Dec 23' },
  ]);
  assert.deepEqual(flights.map((f) => f.date), ['2026-12-22', '2026-12-23 (1)', '2026-12-23 (2)', '2026-12-23 (3)']);
  assert.deepEqual(flights.map((f) => f.short), ['Dec 22', 'Dec 23 (1)', 'Dec 23 (2)', 'Dec 23 (3)']);
  assert.equal(flights[0].nth, undefined);
  assert.ok(flights.every((f) => /^\d{4}-\d{2}-\d{2}$/.test(f.isoDate)));
  assert.equal(dayOf('20261223-02'), '20261223');
  // The URL hash names one flight of the day exactly.
  assert.equal(pickFlight(flights, '20261223-02').dir, '20261223-02');
});

test('a day with photos and no flight gets its own date; one with a flight does not', () => {
  const flights = [{ dir: '20261214-02', date: '2026-12-14' }, { dir: '20261130', date: '2026-11-30' }];
  const days = [{ dir: '20261130' }, { dir: '20261214' }, { dir: '20261228' }, { dir: 'junk' }];
  const all = nameSameDayFlights(addMediaDays(flights, days));
  assert.deepEqual(all.map((f) => [f.dir, f.date, !!f.mediaOnly]),
    [['20261130', '2026-11-30', false], ['20261214-02', '2026-12-14', false], ['20261228', '2026-12-28', true]]);
  assert.equal(mapped(all).length, 2);
  assert.deepEqual(addMediaDays(flights).map((f) => f.dir), ['20261130', '20261214-02']); // an older server
});

test('a site opens on its latest map; on its latest photos when it has no map', () => {
  const photos = { dir: '20261228', mediaOnly: true };
  assert.equal(pickFlight([demo, photos], ''), demo);
  assert.equal(pickFlight([demo, photos], '20261228'), photos);
  assert.equal(pickFlight([{ dir: '20261201', mediaOnly: true }, photos], ''), photos);
  assert.equal(pickFlight([], ''), null);
});

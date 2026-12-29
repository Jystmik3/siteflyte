import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeasureRunner, volumeMarkupLabel } from './measurerun.js';

// A flat fake DSM, 20 × 20 one-unit pixels, all `height`; `delay` ms per read.
function fakeDsm(height, delay = 0) {
  const img = { readRasters: async ({ window: [c0, r0, c1, r1] }) => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    return [new Float32Array((c1 - c0) * (r1 - r0)).fill(height)];
  } };
  return { levels: [{ index: 0, img, rx: 1, ry: 1, width: 20, height: 20 }], ox: 0, oy: 20, zScale: 1, xyScale: 1, nodata: NaN };
}
const square = [[2, 2], [6, 2], [6, 6], [2, 6]];
const crs = { hToFt: 1, vToFt: 1 };
const flightFile = (f, name) => `/d/${f.dir}/${name}`;

test('volume markups have one label and detail, with or without picked heights', async () => {
  const runner = createMeasureRunner({ crs, flightFile, origin: '', open: async () => fakeDsm(10) });
  const f = { dir: '20260101', date: '2026-01-01' };
  const sampled = await runner.volumeMarkup(f, square, null);
  const picked = await runner.volumeMarkup(f, square, [8, 8, 8, 8]);
  assert.match(sampled.label, /^Volume · [\d.,]+ yd³ cut$/);
  assert.equal(picked.label, volumeMarkupLabel(picked.result));
  assert.match(picked.label, /^Volume · 1\.2 yd³ cut$/); // 16 ft² × 2 ft = 32 ft³
  assert.match(sampled.detail, /^Volume · 2026-01-01[\s\S]*Cut:[\s\S]*Fill:[\s\S]*Net:/);
  assert.doesNotMatch(sampled.detail, /picked in 3D/);
  assert.match(picked.detail, /Base heights picked in 3D\.$/);
});

test('one DSM handle per flight file', async () => {
  let opened = 0;
  const runner = createMeasureRunner({ crs, flightFile, origin: '', open: async () => { opened++; return fakeDsm(1); } });
  const f = { dir: 'a' };
  await runner.getDsm(f); await runner.getDsm(f); await runner.getDsm({ dir: 'b' });
  assert.equal(opened, 2);
});

test('a newer volume run wins; the older one shows nothing', async () => {
  const runner = createMeasureRunner({ crs, flightFile, origin: '', open: async (url) => fakeDsm(10, url.includes('slow') ? 30 : 0) });
  const shown = [];
  const show = (t) => shown.push(t);
  const opts = { ring: square, base: 'custom', custom: 8, full: false };
  const slow = runner.volume({ ...opts, flights: [{ dir: 'slow', date: 'S' }] }, show);
  const fast = runner.volume({ ...opts, flights: [{ dir: 'fast', date: 'F' }] }, show);
  assert.equal(await slow, null);
  assert.ok(await fast);
  assert.ok(shown.some((t) => t.startsWith('Volume · F')));
  assert.ok(!shown.some((t) => t.startsWith('Volume · S')));
});

test('a failed run says so', async () => {
  const runner = createMeasureRunner({ crs, flightFile, origin: '', open: async () => fakeDsm(10) });
  let last = '';
  await runner.volume({ ring: [[100, 100], [101, 100], [101, 101]], base: 'custom', custom: 0, flights: [{ dir: 'a', date: 'A' }] }, (t) => { last = t; });
  assert.match(last, /^Volume failed: The polygon is outside the DSM\.$/);
});

test('DSM handles: at most 3, least recently used released, block caches within the total', async () => {
  const { dsmCache, MAX_DSM_HANDLES, DSM_CACHE_BLOCKS, DSM_CACHE_BYTES } = await import('./measurerun.js');
  const { DSM_BLOCK_BYTES } = await import('./volume.js');
  assert.equal(MAX_DSM_HANDLES, 3);
  assert.ok(DSM_CACHE_BLOCKS * DSM_BLOCK_BYTES * MAX_DSM_HANDLES <= DSM_CACHE_BYTES);
  const released = [];
  const opened = [];
  const c = dsmCache({ open: async (url) => { opened.push(url); return { url }; }, release: (h) => released.push(h.url) });
  await c.get('a'); await c.get('b'); await c.get('c');
  await c.get('a'); // a is now the most recent
  await c.get('d'); // pushes out b
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(released, ['b']);
  assert.equal(c.size, 3);
  assert.ok(c.has('a') && c.has('c') && c.has('d'));
  await c.get('b'); // opened again
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(released, ['b', 'c']);
  assert.deepEqual(opened, ['a', 'b', 'c', 'd', 'b']);
});

test('a canceled volume shows no error; a new run cancels the old', async () => {
  const runner = createMeasureRunner({ crs, flightFile, origin: '', open: async () => fakeDsm(10, 5) });
  const shown = [];
  const opts = { ring: square, base: 'custom', custom: 8, flights: [{ dir: 'a', date: 'A' }] };
  const run = runner.volume(opts, (t) => shown.push(t));
  assert.equal(runner.cancelVolume(), true);
  assert.equal(await run, null);
  assert.ok(!shown.some((t) => /failed/i.test(t)), shown.join(' | '));
  assert.equal(runner.cancelVolume(), false); // nothing running
  const first = runner.volume(opts, () => {});
  const second = runner.volume(opts, (t) => shown.push(t));
  assert.equal(await first, null);
  assert.ok(await second);
});

test('each flight\'s analysis DSM opens with its own height factor', async () => {
  const seen = {};
  const runner = createMeasureRunner({ crs: { hToFt: 1, vToFt: 1 }, flightFile, origin: '', open: async (url, o) => { seen[url] = o.zScale; return fakeDsm(1); } });
  await runner.getDsm({ dir: 'old' });
  await runner.getDsm({ dir: 'new', heights: { toFt: 3937 / 1200 } });
  assert.deepEqual(seen, { '/d/old/dsm_native.cog.tif': 1, '/d/new/dsm_native.cog.tif': 3937 / 1200 });
});

test('after a flight is replaced, failed runs say so instead of a fetch error', async () => {
  const { FLIGHT_UPDATED } = await import('./flightfiles.js');
  const runner = createMeasureRunner({ crs, flightFile, origin: '', open: async () => { throw new Error('Error fetching data.'); }, updated: () => true });
  let last = '';
  await runner.volume({ ring: square, base: 'custom', custom: 0, flights: [{ dir: 'a', date: 'A' }] }, (t) => { last = t; });
  assert.equal(last, FLIGHT_UPDATED);
  await runner.profile({ flights: [{ dir: 'a', date: 'A' }], corners: [[1, 1], [5, 5]] }, { show: (t) => { last = t; }, done: () => {} });
  assert.equal(last, FLIGHT_UPDATED);
  await assert.rejects(runner.volumeMarkup({ dir: 'a', date: 'A' }, square, null), { message: FLIGHT_UPDATED });
});

test('a date with photos only has no surface: nothing is fetched and a volume says why', async () => {
  let opened = 0;
  const runner = createMeasureRunner({ crs, flightFile, origin: '', open: async () => { opened++; return fakeDsm(10); } });
  await assert.rejects(runner.volumeMarkup({ dir: '20261228', mediaOnly: true }, square, null), /photos and videos only/);
  assert.equal(opened, 0);
});

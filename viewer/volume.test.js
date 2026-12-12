import test from 'node:test';
import assert from 'node:assert/strict';
import { computeVolume, computeChange } from './volume.js';
import { compareVolumeText, volumeText } from './measure.js';

// A fake DSM: a 20 × 20 grid of `res`-sized pixels, origin (0, 20 * res), all one height.
function fakeDsm(res, height, { zScale = 1, xyScale = 1 } = {}) {
  const w = 20, h = 20, data = new Float32Array(w * h).fill(height);
  const img = { readRasters: async ({ window: [c0, r0, c1, r1] }) => {
    const out = new Float32Array((c1 - c0) * (r1 - r0)).fill(height); return [out];
  } };
  return { levels: [{ index: 0, img, rx: res, ry: res, width: w, height: h }], ox: 0, oy: h * res, zScale, xyScale, nodata: NaN, data };
}
const square = (a, b) => [[a, a], [b, a], [b, b], [a, b]];

test('ftUS site: xyScale 1 gives the same numbers as before xyScale existed', async () => {
  const dsm = fakeDsm(0.5, 10);
  const a = await computeVolume(dsm, square(2, 6), { base: 'custom', custom: 8 });
  const { xyScale, ...old } = dsm; // as openDsm returned it before
  const b = await computeVolume(old, square(2, 6), { base: 'custom', custom: 8 });
  assert.equal(a.cutFt3, b.cutFt3);
  assert.equal(a.polygonAreaFt2, b.polygonAreaFt2);
  assert.equal(a.resolutionFt, b.resolutionFt);
  assert.equal(a.cutFt3, 16 * 2); // 4 × 4 ft × 2 ft above the base
  assert.equal(a.polygonAreaFt2, 16);
  assert.equal(a.resolutionFt, 0.5);
});

test('meters site: pixel area and polygon area become ft² through xyScale', async () => {
  const M = 1 / 0.3048;
  const dsm = fakeDsm(0.5, 10, { zScale: M, xyScale: M }); // 0.5 m pixels, heights in m
  const r = await computeVolume(dsm, square(2, 6), { base: 'custom', custom: 8 * M }); // 4 m × 4 m polygon, base 8 m
  const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-6 * Math.max(1, Math.abs(y)), `${x} vs ${y}`);
  near(r.polygonAreaFt2, 16 * M * M);
  near(r.cutFt3, 16 * 2 * M ** 3); // 16 m² × 2 m
  near(r.resolutionFt, 0.5 * M);
});

test('computeChange scales area by xyScale too', async () => {
  const M = 1 / 0.3048;
  const A = fakeDsm(0.5, 10, { zScale: M, xyScale: M }), B = fakeDsm(0.5, 11, { zScale: M, xyScale: M });
  const r = await computeChange(A, B, square(2, 6));
  const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-6 * y, `${x} vs ${y}`);
  near(r.addedFt3, 16 * 1 * M ** 3);
  near(r.polygonAreaFt2, 16 * M * M);
  near(r.meanChangeFt, M);
});

test('partial footprint reports actual sampled area and suppresses stockpile difference', async () => {
  const A = fakeDsm(1, 10), B = fakeDsm(1, 11);
  const ring = [[-4, 0], [4, 0], [4, 4], [-4, 4]];
  const a = await computeVolume(A, ring, { base: 'custom', custom: 8 });
  const ch = await computeChange(A, B, ring);
  assert.equal(a.polygonAreaFt2, 32);
  assert.equal(a.coveredAreaFt2, 16);
  assert.equal(ch.comparedAreaFt2, 16);
  assert.equal(ch.nodataPixels, 0);
  assert.match(volumeText(a, { date: 'A' }), /Partial coverage:[\s\S]*16.0 ft² of 32.0 ft²/);
  assert.match(compareVolumeText(ch, a, a, { date: 'A' }, { date: 'B' }), /Stockpile difference not shown/);
});

test('second raster footprint loss is separate from NoData', async () => {
  const A = fakeDsm(1, 10), B = { ...fakeDsm(1, 11), ox: 4 };
  const ch = await computeChange(A, B, square(2, 6));
  assert.equal(ch.comparedAreaFt2, 8);
  assert.equal(ch.nodataPixels, 0);
  assert.equal(ch.outsideFootprint, true);
});

test('no valid samples is a failure rather than zero change', async () => {
  const A = fakeDsm(1, 10), empty = fakeDsm(1, NaN);
  await assert.rejects(computeVolume(empty, square(2, 6), { base: 'custom', custom: 8 }), /No valid DSM samples/);
  await assert.rejects(computeChange(A, empty, square(2, 6)), /No overlapping valid DSM samples/);
});

// A sloped fake DSM for profiles: height = column index (ft), 0.5-unit pixels, 40 × 40.
function slopeDsm() {
  const w = 40, h = 40, res = 0.5;
  const img = { readRasters: async ({ window: [c0, r0, c1, r1] }) => {
    const out = new Float32Array((c1 - c0) * (r1 - r0));
    for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) out[(r - r0) * (c1 - c0) + (c - c0)] = c === 10 ? NaN : c;
    return [out];
  } };
  return { levels: [{ index: 0, img, rx: res, ry: res, width: w, height: h }], ox: 0, oy: h * res, zScale: 1, xyScale: 1, nodata: NaN };
}

test('profileAlong: one sample per pixel, heights from the DSM, gaps filled from neighbors', async () => {
  const { profileAlong } = await import('./volume.js');
  const p = await profileAlong(slopeDsm(), [0.25, 5], [10.25, 5]);
  assert.equal(p.length, 21); // 10 units at 0.5 per pixel, both ends
  assert.equal(p[0].d, 0);
  assert.equal(p.at(-1).d, 10);
  assert.equal(p[0].z, 0);
  assert.equal(p[4].z, 4);
  assert.ok(Number.isFinite(p[10].z)); // column 10 has no data: nearest valid neighbor
  assert.equal(p.at(-1).z, 20);
});

test('profileAlong: chunked reads give the same answer', async () => {
  const { profileAlong } = await import('./volume.js');
  const one = await profileAlong(slopeDsm(), [0.25, 1], [19.25, 19]);
  const many = await profileAlong(slopeDsm(), [0.25, 1], [19.25, 19], { maxWindowPixels: 200 });
  assert.deepEqual(many, one);
});

test('profileAlong: outside the DSM gives NaN, not an error', async () => {
  const { profileAlong } = await import('./volume.js');
  const p = await profileAlong(slopeDsm(), [100, 100], [110, 100]);
  assert.ok(p.every((s) => Number.isNaN(s.z)));
});

// A varied fake DSM: deterministic heights with some NoData, `delay` ms per read; counts reads.
function variedDsm({ w = 60, h = 60, res = 1, ox = 0, oy = 60, seed = 1, delay = 0 } = {}) {
  let a = seed;
  const rnd = () => { a = (a * 16807) % 2147483647; return a / 2147483647; };
  const data = new Float32Array(w * h).map((_, i) => (rnd() < 0.03 ? NaN : 100 + 10 * rnd() + (i % w) * 0.05));
  const dsm = { levels: [], ox, oy, zScale: 1, xyScale: 1, nodata: NaN, reads: 0 };
  const img = { readRasters: async ({ window: [c0, r0, c1, r1], signal }) => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    signal?.throwIfAborted();
    dsm.reads++;
    const out = new Float32Array((c1 - c0) * (r1 - r0));
    for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) out[(r - r0) * (c1 - c0) + (c - c0)] = data[r * w + c];
    return [out];
  } };
  dsm.levels.push({ index: 0, img, rx: res, ry: res, width: w, height: h });
  return dsm;
}
const poly = [[3.3, 4.1], [40.7, 6.2], [55.1, 30.3], [30.2, 52.8], [8.9, 41.4], [20.5, 25.5]];
const noMs = ({ ms, ...r }) => r;

test('row strips: a many-strip run gives the same numbers as one window', async () => {
  for (const base of ['triangulated', 'plane', 'lowest', 'custom']) {
    const one = await computeVolume(variedDsm(), poly, { base, custom: 104, stripPixels: Infinity });
    const many = await computeVolume(variedDsm(), poly, { base, custom: 104, stripPixels: 100 });
    assert.deepEqual(noMs(many), noMs(one), base);
  }
  const B = () => variedDsm({ w: 130, h: 130, res: 0.5, ox: -1.3, oy: 61.2, seed: 9 });
  const one = await computeChange(variedDsm(), B(), poly, { stripPixels: Infinity });
  const many = await computeChange(variedDsm(), B(), poly, { stripPixels: 100 });
  assert.deepEqual(noMs(many), noMs(one));
});

test('compare reads each date once and matches two volumes and a change', async () => {
  const { computeCompare } = await import('./volume.js');
  const A = variedDsm(), B = variedDsm({ ox: 0.4, oy: 60.3, seed: 5 });
  const opts = { maxPixels: 16e6, stripPixels: 300 };
  const A1 = variedDsm(), B1 = variedDsm({ ox: 0.4, oy: 60.3, seed: 5 });
  const ra = await computeVolume(A1, poly, opts);
  const rb = await computeVolume(B1, poly, opts);
  const ch = await computeChange(variedDsm(), variedDsm({ ox: 0.4, oy: 60.3, seed: 5 }), poly, opts);
  const c = await computeCompare(A, B, poly, opts);
  assert.deepEqual(noMs(c.ra), noMs(ra));
  assert.deepEqual(noMs(c.rb), noMs(rb));
  assert.deepEqual(noMs(c.ch), noMs(ch));
  // Each date's strips are read once: as many reads as that date's volume alone (not volume + change).
  assert.ok(A1.reads > 1);
  assert.equal(A.reads, A1.reads);
  assert.equal(B.reads, B1.reads);
});

test('pixel ceiling: full resolution on a too-large area uses the finest level under it and says so', async () => {
  const { pickLevel, MAX_READ_PIXELS } = await import('./volume.js');
  const flat = (rx, w) => ({ index: 0, rx, ry: rx, width: w, height: w, img: { readRasters: async ({ window: [c0, r0, c1, r1] }) => [new Float32Array((c1 - c0) * (r1 - r0)).fill(10)] } });
  // 10 × 10 ft polygon: 1e8 px at 0.001 ft (over the ceiling), 1.6e7 at 0.0025, 100 at 1 ft.
  const dsm = { levels: [flat(0.001, 20000), { ...flat(0.0025, 8000), index: 1 }, { ...flat(1, 20), index: 2 }], ox: 0, oy: 20, zScale: 1, xyScale: 1, nodata: NaN };
  const bb = { minx: 2, miny: 2, maxx: 12, maxy: 12 };
  assert.equal(MAX_READ_PIXELS, 64e6);
  assert.deepEqual(pickLevel(dsm, bb, Infinity), { L: dsm.levels[1], capped: true });
  assert.deepEqual(pickLevel(dsm, bb, 16e6), { L: dsm.levels[1], capped: false }); // quick budget: as before, no note
  assert.deepEqual(pickLevel(dsm, bb, 4e6), { L: dsm.levels[2], capped: false });
  const small = { ...dsm, levels: [{ ...flat(1, 20), index: 0 }] };
  assert.equal(pickLevel(small, bb, Infinity).capped, false); // native level fits: full resolution
  const big = { ...dsm, levels: [dsm.levels[0], dsm.levels[2]] };
  const r = await computeVolume(big, square(2, 12), { base: 'custom', custom: 8, maxPixels: Infinity });
  assert.equal(r.levelIndex, 2);
  assert.equal(r.capped, true);
  assert.match(volumeText(r, { date: 'A' }), /Computed at 1\.00 ft pixels: the area is too large for full resolution in the browser\./);
});

test('abort: a canceled run stops between strips with an AbortError', async () => {
  const ctl = new AbortController();
  let calls = 0;
  const run = computeVolume(variedDsm({ delay: 1 }), poly, { base: 'custom', custom: 104, stripPixels: 100, signal: ctl.signal, onProgress: () => { if (++calls === 2) ctl.abort(); } });
  await assert.rejects(run, { name: 'AbortError' });
  assert.equal(calls, 2);
  const pre = new AbortController(); pre.abort();
  await assert.rejects(computeChange(variedDsm(), variedDsm(), poly, { signal: pre.signal }), { name: 'AbortError' });
  const { profileAlong } = await import('./volume.js');
  await assert.rejects(profileAlong(slopeDsm(), [0.25, 1], [19.25, 19], { signal: pre.signal }), { name: 'AbortError' });
});

test('progress reaches 100% in order', async () => {
  const seen = [];
  await computeVolume(variedDsm(), poly, { base: 'custom', custom: 104, stripPixels: 300, onProgress: (f) => seen.push(f) });
  assert.ok(seen.length > 1);
  assert.deepEqual([...seen].sort((x, y) => x - y), seen);
  assert.equal(seen.at(-1), 1);
});

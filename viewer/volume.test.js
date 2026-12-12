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

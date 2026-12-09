import { test } from 'node:test';
import assert from 'node:assert/strict';
import { binned, profileStats, profileCsv, computeProfile, zoomRange, panRange } from './profile.js';

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);

test('stats on a ramp: rise, fall, ends and length along the ground', () => {
  const d = [], z = [];
  for (let i = 0; i <= 100; i++) { d.push(i * 0.1); z.push(100 + i * 0.03); } // 10 ft, +3 ft
  const s = profileStats(d, z);
  near(s.start, 100); near(s.end, 103);
  near(s.low, 100); near(s.lowAt, 0);
  near(s.high, 103); near(s.highAt, 10);
  near(s.horizontal, 10);
  near(s.fall, 0);
  near(s.ground, Math.hypot(10, 3), 0.05);
  assert.equal(s.gaps, 0);
});

test('stats ignore pixel noise smaller than the 1 ft steps', () => {
  const d = [], z = [];
  for (let i = 0; i <= 1000; i++) { d.push(i * 0.1); z.push(50 + (i % 2 ? 0.05 : -0.05)); } // flat with ±0.05 ft jitter
  const s = profileStats(d, z);
  assert.ok(s.rise < 0.05, `rise ${s.rise}`);
  near(s.ground, 100, 0.05);
});

test('gaps are skipped and counted', () => {
  const s = profileStats([0, 1, 2, 3], [1, NaN, 3, 4]);
  assert.equal(s.gaps, 1);
  near(s.start, 1); near(s.end, 4);
  assert.equal(profileStats([0, 1], [NaN, NaN]), null);
});

test('binned averages each foot', () => {
  assert.deepEqual(binned([0, 0.5, 1, 1.5], [2, 4, 6, 8]), [[0.25, 3], [1.25, 7]]);
});

test('CSV has one elevation column per date and blanks for missing heights', () => {
  const csv = profileCsv({ d: [0, 1], x: [10, 11], y: [20, 20], z: [[5, NaN], [6, 7]] }, ['2026-11-03', '2026-11-17'], { label: 'ftUS' });
  assert.equal(csv, 'distance_ft,easting_ftUS,northing_ftUS,elevation_ft_2026-11-03,elevation_ft_2026-11-17\n0.000,10.000,20.000,5.000,6.000\n1.000,11.000,20.000,,7.000\n');
});

// Fake DSM: height = column index, 1-unit pixels, 50 × 50.
const fake = (k = 1) => ({ levels: [{ index: 0, rx: 1, ry: 1, width: 50, height: 50, img: { readRasters: async ({ window: [c0, r0, c1, r1] }) => {
  const out = new Float32Array((c1 - c0) * (r1 - r0));
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) out[(r - r0) * (c1 - c0) + (c - c0)] = c * k;
  return [out];
} } }], ox: 0, oy: 50, zScale: 1, nodata: NaN });

test('computeProfile joins segments without repeating corners and lines up two dates', async () => {
  const p = await computeProfile([{ dsm: fake(1) }, { dsm: fake(2) }], [[0.5, 10], [10.5, 10], [10.5, 20]], { hToFt: 1 });
  assert.deepEqual(p.cornerD, [0, 10, 20]);
  assert.equal(p.d.length, 21); // 10 + 10 steps, shared corner once
  assert.equal(p.z[0].length, p.z[1].length);
  near(p.d.at(-1), 20);
  near(p.z[0][5], 5); near(p.z[1][5], 10);
  assert.ok(p.d.every((v, i) => i === 0 || v > p.d[i - 1]));
});

test('computeProfile reports feet on a metre site', async () => {
  const p = await computeProfile([{ dsm: fake() }], [[0.5, 10], [10.5, 10]], { hToFt: 1 / 0.3048 });
  near(p.d.at(-1), 10 / 0.3048, 1e-9);
});

test('CSV header text with commas or quotes stays in its own column (audit F-03)', () => {
  const csv = profileCsv({ d: [0], x: [1], y: [2], z: [[3]] }, ['a,"b"'], { label: '=1+1' });
  const head = csv.split('\n')[0];
  assert.equal(head, 'distance_ft,easting_=1+1,northing_=1+1,"elevation_ft_a,""b"""');
});

test('zooming the chart keeps the anchor in place and stays on the line', () => {
  const full = [0, 100];
  assert.deepEqual(zoomRange(full, full, 0.5, 50), [25, 75]);
  assert.deepEqual(zoomRange(full, full, 0.5, 0), [0, 50]); // anchored at the start
  assert.deepEqual(zoomRange([25, 75], full, 0.5, 75), [50, 75]); // anchored at the right edge
  assert.deepEqual(zoomRange([25, 75], full, 10, 50), [0, 100]); // can't zoom out past the line
  assert.deepEqual(zoomRange([40, 44], full, 0.1, 42, 2), [41, 43]); // not below the minimum
  const [a, b] = zoomRange([0, 10], full, 2, 0); // zooming out at the start stays at the start
  assert.deepEqual([a, b], [0, 20]);
});

test('sliding a zoomed chart stops at the ends of the line', () => {
  const full = [0, 100];
  assert.deepEqual(panRange([20, 40], full, 10), [30, 50]);
  assert.deepEqual(panRange([20, 40], full, -50), [0, 20]);
  assert.deepEqual(panRange([20, 40], full, 500), [80, 100]);
});

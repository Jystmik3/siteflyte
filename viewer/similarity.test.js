import test from 'node:test';
import assert from 'node:assert/strict';
import { applySimilarity, fitSimilarity, invertSimilarity } from './similarity.js';

// The same numbers as the portal's src/client/lib/similarity.test.ts.
const deg = Math.PI / 180;
const known = { a: 1.00028 * Math.cos(0.3 * deg), b: 1.00028 * Math.sin(0.3 * deg), tx: 912.4, ty: -431.7 };
const FROM = [[3165143.2, 1667772.9], [3165480.1, 1667412.4], [3164990.7, 1667101.3], [3165802.5, 1667990.0], [3165300.0, 1667600.0]];
const close = (a, b, eps) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('recovers a known transform', () => {
  const fit = fitSimilarity(FROM.map((from) => ({ from, to: applySimilarity(known, from) })));
  close(fit.scale, 1.00028, 1e-9);
  close(fit.rotationDeg, 0.3, 1e-7);
  for (const r of fit.residuals) assert.ok(r < 1e-6);
});

test('only moves with one pair', () => {
  const fit = fitSimilarity([{ from: [10, 20], to: [110, 220] }]);
  assert.deepEqual([fit.a, fit.b, fit.tx, fit.ty], [1, 0, 100, 200]);
  assert.deepEqual(fit.residuals, [0]);
});

test('inverts so a point round-trips', () => {
  const p = [3165143.2, 1667772.9];
  const back = applySimilarity(invertSimilarity(known), applySimilarity(known, p));
  close(back[0], p[0], 1e-6);
  close(back[1], p[1], 1e-6);
});

test('nothing for no pairs or one spot', () => {
  assert.equal(fitSimilarity([]), null);
  assert.equal(fitSimilarity([{ from: [1, 1], to: [2, 2] }, { from: [1, 1], to: [3, 3] }]), null);
  assert.equal(fitSimilarity([{ from: [1, 1], to: [0, 0] }, { from: [5, 2], to: [0, 0] }, { from: [3, 9], to: [0, 0] }]), null);
});

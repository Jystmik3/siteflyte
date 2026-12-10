import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meshCacheBytes, sizeMeshCache } from './meshcache.js';

const GB = 2 ** 30;

test('a desktop gets room for the middle level and the finest tiles in view', () => {
  const { min, max } = meshCacheBytes({ deviceMemory: 8, coarsePointer: false });
  // 1.5 GB for the middle level of the Dec 1 mesh, plus at least ten finest tiles of 80 MB.
  assert.ok(max >= 1.5 * GB + 10 * 80e6);
  assert.ok(min < max);
});

test('the same when the browser reports no memory size', () => {
  assert.deepEqual(meshCacheBytes(), meshCacheBytes({ deviceMemory: 8, coarsePointer: false }));
});

test('smaller on a phone or a low-memory device, but above the library default', () => {
  const desktop = meshCacheBytes({}).max;
  assert.ok(meshCacheBytes({ coarsePointer: true }).max < desktop);
  assert.ok(meshCacheBytes({ deviceMemory: 4 }).max < desktop);
  assert.ok(meshCacheBytes({ deviceMemory: 4 }).max > 0.4 * GB);
});

test('sizeMeshCache sets both limits from the device', () => {
  const cache = { minBytesSize: 0.3 * GB, maxBytesSize: 0.4 * GB };
  sizeMeshCache(cache, { navigator: { deviceMemory: 16 }, matchMedia: () => ({ matches: false }) });
  assert.deepEqual(cache, { minBytesSize: 2.5 * GB, maxBytesSize: 3 * GB });
  sizeMeshCache(cache, { navigator: {}, matchMedia: () => ({ matches: true }) });
  assert.equal(cache.maxBytesSize, GB);
});

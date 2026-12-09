import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carouselOf, stepIndex } from './carousel.js';

const all = [
  { id: 'a', kind: 'photo', flightDir: 'f1', takenAt: '2026-12-01T09:10:00' },
  { id: 'b', kind: 'pano', flightDir: 'f1', takenAt: '2026-12-01T09:00:00' },
  { id: 'c', kind: 'photo', flightDir: 'f1', takenAt: '2026-12-01T09:05:00' },
  { id: 'd', kind: 'photo', flightDir: 'f2', takenAt: '2026-12-15T09:00:00' },
  { id: 'e', kind: 'photo', flightDir: 'f1', takenAt: null },
  { id: 'f', kind: 'video', flightDir: 'f1', takenAt: '2026-12-01T09:01:00' },
  { id: 'g', flightDir: 'f1', takenAt: '2026-12-01T08:00:00' }, // an older row with no kind: a panorama
];

test('a photo steps through its own flight\'s photos, in the order taken', () => {
  const { list, index } = carouselOf(all, all[0]);
  assert.deepEqual(list.map((p) => p.id), ['c', 'a', 'e']);
  assert.equal(index, 1);
});

test('panoramas step through panoramas only', () => {
  const { list, index } = carouselOf(all, all[1]);
  assert.deepEqual(list.map((p) => p.id), ['g', 'b']);
  assert.equal(index, 1);
});

test('stepping goes round at both ends', () => {
  assert.equal(stepIndex(3, 2, 1), 0);
  assert.equal(stepIndex(3, 0, -1), 2);
  assert.equal(stepIndex(3, 1, 1), 2);
  assert.equal(stepIndex(1, 0, 1), 0);
  assert.equal(stepIndex(0, 0, 1), 0);
});

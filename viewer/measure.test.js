import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planarLength, planarArea, slopeLength, distanceText, areaText, vertexZFt, pointText } from './measure.js';

const ftUS = { hToFt: 1, vToFt: 1 };
const metres = { hToFt: 1 / 0.3048, vToFt: 1 / 0.3048 };

test('planar length and area ignore heights', () => {
  assert.equal(planarLength([[0, 0, 5], [3, 4, 50]]), 5);
  assert.equal(planarArea([[0, 0], [10, 0], [10, 10], [0, 10]]), 100);
  assert.equal(planarArea([[0, 0], [10, 0], [10, 10], [0, 10]], 2), 400);
});

test('slope length needs a height on every point', () => {
  assert.equal(slopeLength([[0, 0], [3, 4]], ftUS), null);
  assert.equal(slopeLength([[0, 0, 0], [3, 4, NaN]], ftUS), null);
  assert.equal(slopeLength([[0, 0, 0], [3, 0, 4]], ftUS), 5);
});

test('distance text: 2D wording without heights, slope and grade with them', () => {
  assert.equal(distanceText([[0, 0], [100, 0]], ftUS), 'Distance: 100.00 ft');
  const t = distanceText([[0, 0, 10], [100, 0, 5]], ftUS);
  assert.match(t, /^Distance: 100\.00 ft \(horizontal\)/);
  assert.match(t, /Slope distance: 100\.12 ft/);
  assert.match(t, /Height change: −5\.00 ft · grade −5\.0%/);
});

test('metre sites report feet', () => {
  assert.equal(distanceText([[0, 0], [0.3048, 0]], metres), 'Distance: 1.00 ft');
});

test('area text closes the ring for the perimeter', () => {
  assert.equal(areaText([[0, 0], [10, 0], [10, 10], [0, 10]], ftUS), 'Area: 100 ft²  (0.002 ac)\nPerimeter: 40.00 ft');
});

test('vertex heights in feet only when every point has one', () => {
  assert.deepEqual(vertexZFt([[0, 0, 1], [1, 0, 2], [0, 1, 3]], metres).map((z) => +z.toFixed(4)), [3.2808, 6.5617, 9.8425]);
  assert.equal(vertexZFt([[0, 0, 1], [1, 0], [0, 1, 3]], ftUS), null);
});

test('point readout: site units for x and y, feet for elevation, a reason when there is no height', () => {
  assert.equal(pointText(3123456.7891, 1712345.6, 5280.123, 'ftUS'),
    'X (easting): 3,123,456.789 ftUS\nY (northing): 1,712,345.600 ftUS\nElevation: 5,280.12 ft');
  assert.match(pointText(1, 2, NaN, 'ftUS'), /Elevation: no surface here$/);
  assert.match(pointText(1, 2, NaN, 'ftUS', 'reading…'), /Elevation: reading…$/);
});

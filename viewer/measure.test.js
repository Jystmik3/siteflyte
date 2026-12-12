import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planarLength, planarArea, slopeLength, distanceText, areaText, vertexZFt, pointText, suspectText, datumCautionText, heightsCaution, volumeText, compareVolumeText } from './measure.js';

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

const H = (o) => ({ datum: 'NAVD88', tagged: true, unit: 'ftUS', toFt: 1, displayFt: 1, offsetFromPreviousFt: 0.1, previousDir: '', suspect: false, ...o });
const vol = { base: 'b', capped: false, coveredAreaFt2: 1, polygonAreaFt2: 1, cutYd3: 1, cutFt3: 27, fillYd3: 0, fillFt3: 0, netYd3: 1, terrain: [1, 2], baseRange: [1, 1], pixels: 1, resolutionFt: 1, ms: { total: 1 } };
const chg = { addedYd3: 1, removedYd3: 0, netYd3: 1, comparedAreaFt2: 1, polygonAreaFt2: 1, meanChangeFt: 0.1, capped: false };

test('height cautions: none for matching dates or older flights without facts', () => {
  const a = { date: 'A', heights: H() }, b = { date: 'B', heights: H() };
  assert.equal(datumCautionText(a, b), '');
  assert.equal(datumCautionText({ date: 'A' }, { date: 'B' }), '');
  assert.equal(datumCautionText({ date: 'A' }, b), ''); // only one has facts: nothing to compare
  assert.equal(suspectText(a), '');
  assert.equal(suspectText({ date: 'A' }), '');
  assert.doesNotMatch(compareVolumeText(chg, vol, vol, a, b), /Caution/);
  assert.doesNotMatch(volumeText(vol, a), /Caution/);
});

test('height cautions: suspect, different datum, one tagged', () => {
  const ok = { date: 'A', heights: H() };
  const sus = { date: 'B', heights: H({ suspect: true, offsetFromPreviousFt: -3.26 }) };
  assert.equal(datumCautionText(ok, sus), 'Caution: these two dates may not share a height datum (B is about 3.3 ft off the flight before it). Check before relying on the change.');
  const other = { date: 'B', heights: H({ datum: 'none', tagged: false }) };
  assert.match(datumCautionText(ok, other), /\(A: NAVD88; B: no height datum on record\)/);
  const untagged = { date: 'B', heights: H({ tagged: false }) };
  assert.match(datumCautionText(ok, untagged), /\(only A has its height datum recorded in the file\)/);
  assert.equal(heightsCaution([ok, untagged]), datumCautionText(ok, untagged));
  const t = compareVolumeText(chg, vol, vol, ok, sus);
  assert.match(t, /^Caution: these two dates may not share a height datum/);
  assert.equal(t.match(/Caution/g).length, 1); // once, not again under each date
});

test('single date: a suspect flight gets one caution line', () => {
  const sus = { date: 'B', heights: H({ suspect: true, offsetFromPreviousFt: 2.04 }) };
  assert.equal(suspectText(sus), 'Caution: heights on B differ from the previous flight by about 2.0 ft across the site.');
  assert.equal(suspectText({ date: 'C', heights: H({ suspect: true, offsetFromPreviousFt: null }) }), 'Caution: heights on C may not match the previous flight.');
  assert.match(volumeText(vol, sus), /^Caution: heights on B differ[^\n]*\nVolume · B/);
  assert.equal(heightsCaution([sus]), suspectText(sus));
});

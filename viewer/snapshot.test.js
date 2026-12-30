import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapshotName } from './snapshot.js';

test('a snapshot is named after the site, the date and the view', () => {
  assert.equal(snapshotName('Main St Lot', '2026-11-17', '2D'), 'Main St Lot 2026-11-17 2D.png');
  assert.equal(snapshotName('A/B: "Phase 2"', '2026-11-17', '3D'), 'A B Phase 2 2026-11-17 3D.png');
  assert.equal(snapshotName('', '…', '2D'), 'SiteFlyte … 2D.png');
  assert.equal(snapshotName(null, null, '3D'), 'SiteFlyte 3D.png');
});

test('a very long site name still ends in .png', () => {
  const name = snapshotName('x'.repeat(300), '2026-11-17', '2D');
  assert.ok(name.endsWith('.png'));
  assert.ok(name.length <= 144);
});

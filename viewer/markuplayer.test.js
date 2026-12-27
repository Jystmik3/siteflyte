import test from 'node:test';
import assert from 'node:assert/strict';
import { markupShown, readMarkupsOn, setupMarkupLayer, isNote, isPin, pinLabel, markupMapText, markupRowText } from './markuplayer.js';

const store = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
};

test('off hides every markup but the open one', () => {
  assert.equal(markupShown(true, false), true);
  assert.equal(markupShown(false, false), false);
  assert.equal(markupShown(false, true), true);
});

test('the switch starts on, is remembered per site, and goes back on', () => {
  const s = store();
  const toggle = {}, count = {};
  let changes = 0;
  const layer = setupMarkupLayer({ dataBase: '/data/a', toggle, count, changed: () => { changes++; }, storage: () => s });
  assert.equal(toggle.checked, true);
  toggle.checked = false; toggle.onchange();
  assert.equal(layer.on, false);
  assert.equal(layer.shows(false), false);
  assert.equal(changes, 1);
  assert.equal(readMarkupsOn('/data/a', () => s), false); // 3D, or the next visit
  assert.equal(readMarkupsOn('/data/b', () => s), true);
  toggle.checked = true; toggle.onchange();
  assert.equal(readMarkupsOn('/data/a', () => s), true);
  layer.setCount(3); assert.equal(count.textContent, ' (3)');
  layer.setCount(0); assert.equal(count.textContent, '');
});

test('blocked storage still switches, and starts on', () => {
  const blocked = () => { throw new Error('denied'); };
  const toggle = {};
  const layer = setupMarkupLayer({ dataBase: '/data/a', toggle, count: {}, changed() {}, storage: blocked });
  assert.equal(toggle.checked, true);
  toggle.checked = false; toggle.onchange();
  assert.equal(layer.on, false);
});

test('numberBadge: the number in its own element, apart from the value', async () => {
  const { fillNumbered } = await import('./markuplayer.js');
  const made = [];
  const doc = {
    createElement: (tag) => { const el = { tag, style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }; made.push(el); return el; },
    createTextNode: (text) => ({ text }),
  };
  let children;
  const target = { replaceChildren: (...c) => { children = c; } };
  fillNumbered(target, 1, '30.94 ft', '#14171c', '#ffcc00', doc);
  assert.equal(children.length, 2);
  assert.equal(children[0].className, 'mnum');
  assert.equal(children[0].textContent, '1');
  assert.equal(children[0].style.background, '#14171c');
  assert.equal(children[0].style.color, '#ffcc00');
  assert.equal(children[1].text, '30.94 ft');
});

test('notes show only their name; measurements show the measurement', () => {
  assert.equal(isNote('Note'), true);
  assert.equal(isNote('Area'), false);
  assert.equal(markupMapText('Note', '', 'Note'), '');
  assert.equal(markupMapText('Note', 'Crack', 'Note'), 'Crack');
  assert.equal(markupMapText('Area', '', '120 ft²'), '120 ft²');
  assert.equal(markupMapText('Area', 'Pile', '120 ft²'), 'Pile · 120 ft²');
  assert.equal(markupRowText('Note', '', 'Note'), 'Note');
  assert.equal(markupRowText('Note', 'Crack', 'Note'), 'Crack');
  assert.equal(markupRowText('Volume', '', 'Volume · 4.0 yd³ cut'), 'Volume: 4.0 yd³ cut');
  assert.equal(markupRowText('Distance', 'Curb', '30.94 ft'), 'Curb: 30.94 ft');
});

test('a Point pin shows its name on the map and its elevation in the list', () => {
  assert.ok(isPin('Point') && !isPin('Note') && !isNote('Point'));
  const fmt = (v, d) => v.toFixed(d);
  assert.equal(pinLabel(5280.123, fmt), 'El. 5280.12 ft');
  assert.equal(pinLabel(NaN, fmt), 'No elevation');
  assert.equal(markupMapText('Point', '', 'El. 5280.12 ft'), '');
  assert.equal(markupMapText('Point', 'Manhole', 'El. 5280.12 ft'), 'Manhole');
  assert.equal(markupRowText('Point', '', 'El. 5280.12 ft'), 'Point: El. 5280.12 ft');
  assert.equal(markupRowText('Point', 'Manhole', 'El. 5280.12 ft'), 'Manhole: El. 5280.12 ft');
});

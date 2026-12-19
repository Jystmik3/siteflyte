import test from 'node:test';
import assert from 'node:assert/strict';
import { NORMAL, SMALLEST, fitWidth, dragWidth, keyWidth, readWidth, setupVideoSize } from './videosize.js';

// The map the player sits on, and the height of the player's header and hint around the video.
const desktop = { width: 1200, height: 800, extra: 80 };

test('a size that fits the map is kept', () => {
  assert.equal(fitWidth(700, desktop), 700);
});

test('never smaller than the smallest size', () => {
  assert.equal(fitWidth(40, desktop), SMALLEST);
});

test('never wider than the map, less the margins', () => {
  assert.equal(fitWidth(5000, { width: 600, height: 2000, extra: 80 }), 576);
});

test('never taller than the map: the whole 16:9 video, header and hint stay in view', () => {
  const w = fitWidth(5000, { width: 2000, height: 800, extra: 80 });
  assert.ok(w * 9 / 16 + 80 <= 800 - 24);
  assert.ok((w + 1) * 9 / 16 + 80 > 800 - 24);
});

test('a map too small for the smallest size still gets a player inside its width', () => {
  assert.equal(fitWidth(NORMAL, { width: 200, height: 800, extra: 80 }), 176);
});

test('a low map never shrinks the player below the smallest size', () => {
  assert.equal(fitWidth(NORMAL, { width: 1200, height: 120, extra: 80 }), SMALLEST);
});

test('dragging along the corner diagonal keeps the corner under the pointer', () => {
  assert.equal(Math.round(dragWidth(440, 160, 90)), 600);
  assert.equal(Math.round(dragWidth(440, -80, -45)), 360);
});

test('dragging only sideways or only down resizes too', () => {
  assert.ok(dragWidth(440, 100, 0) > 440);
  assert.ok(dragWidth(440, 0, 100) > 440);
  assert.ok(dragWidth(440, -100, 0) < 440);
});

test('arrow keys: right and down grow, left and up shrink, others do nothing', () => {
  assert.ok(keyWidth(440, 'ArrowRight') > 440);
  assert.ok(keyWidth(440, 'ArrowDown') > 440);
  assert.ok(keyWidth(440, 'ArrowLeft') < 440);
  assert.ok(keyWidth(440, 'ArrowUp') < 440);
  assert.equal(keyWidth(440, 'a'), null);
});

test('the remembered size: nothing or nonsense means the normal size', () => {
  assert.equal(readWidth('612'), 612);
  for (const bad of [null, '', 'wide', '-5', '0', 'Infinity']) assert.equal(readWidth(bad), NORMAL);
});

test('closing the player in the middle of a drag keeps the size it had', () => {
  const saved = new Map();
  globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
  globalThis.ResizeObserver = class { observe() {} };
  // As in the page: a hidden element measures 0.
  let width = NORMAL;
  const box = {
    hidden: false,
    style: { setProperty: (_, v) => { width = parseFloat(v); } },
    get offsetWidth() { return this.hidden ? 0 : width; },
    get offsetHeight() { return this.hidden ? 0 : width * 9 / 16 + 80; },
  };
  const player = { get offsetHeight() { return box.hidden ? 0 : width * 9 / 16; } };
  const grip = Object.assign(new EventTarget(), { setPointerCapture() {} });
  const send = (type, x, y) => grip.dispatchEvent(Object.assign(new Event(type), { button: 0, pointerId: 1, clientX: x, clientY: y }));
  const fit = setupVideoSize({ box, player, grip, area: { clientWidth: 1200, clientHeight: 800 } });
  fit();

  send('pointerdown', 0, 0);
  send('pointermove', 160, 90);
  const dragged = box.offsetWidth;
  box.hidden = true;
  send('pointermove', 170, 95);
  send('lostpointercapture', 170, 95);
  box.hidden = false;
  fit();

  assert.equal(Math.round(dragged), 600);
  assert.equal(box.offsetWidth, dragged);
  assert.equal(Math.round(Number([...saved.values()][0])), 600);
});

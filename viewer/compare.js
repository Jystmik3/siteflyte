// Compare mode, shared by the 2D and 3D pages: two flights in one view, split by a draggable divider
// (like Pix4Dcloud's compare). Flight 1 is left/top, flight 2 right/bottom.
// URL hash: #<dir1>~<dir2> (left | right) or #<dir1>~<dir2>~v (top / bottom).
import { currentFlight } from './site.js';
import { mapped } from './flightfiles.js';

export function parseView(site) {
  const [a, b, s] = location.hash.slice(1).split('~');
  const find = (d) => mapped(site.flights).find((f) => f.dir === d);
  if (find(a) && find(b)) return { compare: true, a: find(a), b: find(b), split: s === 'v' ? 'v' : 'h' };
  return { compare: false, flight: currentFlight(site) };
}

export const viewHash = (v) =>
  v.compare ? `#${v.a.dir}~${v.b.dir}${v.split === 'v' ? '~v' : ''}` : `#${v.flight.dir}`;

const label = (f) => f.short ?? f.date;

// Divider over `container`. onMove(pos) gets 0..1 (fraction across for 'h', down for 'v').
export function makeSwipe(container, onMove) {
  const el = document.createElement('div');
  el.className = 'swipe';
  el.innerHTML = '<div class="swipe-line"></div><button class="swipe-handle" aria-label="Drag to compare">‹›</button>' +
    '<span class="swipe-badge b1">1</span><span class="swipe-badge b2">2</span>';
  container.append(el);
  let pos = 0.5, split = 'h';
  const place = () => {
    el.dataset.split = split;
    el.style.setProperty('--pos', `${pos * 100}%`);
    onMove(pos, split);
  };
  const drag = (e) => {
    const r = container.getBoundingClientRect();
    const p = split === 'h' ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
    pos = Math.min(0.98, Math.max(0.02, p));
    place();
  };
  const handle = el.querySelector('.swipe-handle');
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = drag;
    handle.onpointerup = () => { handle.onpointermove = null; };
  });
  handle.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -0.02, ArrowUp: -0.02, ArrowRight: 0.02, ArrowDown: 0.02 }[e.key];
    if (d) { pos = Math.min(0.98, Math.max(0.02, pos + d)); place(); e.preventDefault(); }
  });
  return {
    show(on, s) { el.hidden = !on; if (s) split = s; place(); },
    get pos() { return pos; },
    get split() { return split; },
  };
}

// Panel section: "Compare two dates" button, or the two date pickers + split direction + exit.
export function setupComparePanel(el, site, view, onChange) {
  const dates = mapped(site.flights); // a date with photos only has nothing to compare
  if (dates.length < 2) { el.hidden = true; return; }
  el.innerHTML = `
    <h2>Compare</h2>
    <div class="cmp-off"><div class="tools"><button id="cmp-start">Compare two dates</button></div></div>
    <div class="cmp-on">
      <label class="cmp-pick"><span class="badge">1</span><select id="cmp-a"></select></label>
      <label class="cmp-pick"><span class="badge">2</span><select id="cmp-b"></select></label>
      <div class="tools">
        <button data-split="h" title="Split left | right">◫ Left | Right</button>
        <button data-split="v" title="Split top / bottom">⊟ Top / Bottom</button>
        <button id="cmp-exit">Exit compare</button>
      </div>
    </div>`;
  const opts = dates.map((f) => `<option value="${f.dir}">${label(f)} (${f.isoDate ?? f.date})</option>`).join('');
  el.querySelector('#cmp-a').innerHTML = opts;
  el.querySelector('#cmp-b').innerHTML = opts;
  const find = (d) => dates.find((f) => f.dir === d);
  let v = view;
  const render = () => {
    el.querySelector('.cmp-off').hidden = v.compare;
    el.querySelector('.cmp-on').hidden = !v.compare;
    if (v.compare) {
      el.querySelector('#cmp-a').value = v.a.dir;
      el.querySelector('#cmp-b').value = v.b.dir;
      el.querySelectorAll('[data-split]').forEach((b) => b.classList.toggle('on', b.dataset.split === v.split));
    }
  };
  const set = (nv) => { v = nv; render(); onChange(nv); };
  el.querySelector('#cmp-start').onclick = () => {
    // Default: the date on screen against the one before it (or after it, for the first flight).
    const cur = v.flight.mediaOnly ? dates.at(-1) : v.flight, i = dates.indexOf(cur);
    const other = dates[i > 0 ? i - 1 : 1];
    const [a, b] = [cur, other].sort((x, y) => x.dir.localeCompare(y.dir));
    set({ compare: true, a, b, split: 'h' });
  };
  el.querySelector('#cmp-a').onchange = (e) => set({ ...v, a: find(e.target.value) });
  el.querySelector('#cmp-b').onchange = (e) => set({ ...v, b: find(e.target.value) });
  el.querySelectorAll('[data-split]').forEach((b) => { b.onclick = () => set({ ...v, split: b.dataset.split }); });
  el.querySelector('#cmp-exit').onclick = () => set({ compare: false, flight: v.b });
  render();
}

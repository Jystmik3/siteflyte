// Measuring in the 3D view: Point, Distance, Area and Volume, picked on the point cloud.
//
// - Points are the point cloud's own coordinates: the site CRS, heights in its vertical units.
// - Saved markups are the same ones the 2D map shows (portal /markups). A markup made here stores
//   [lon, lat, z] per point, z in the site's vertical units; one made in 2D has no z and is laid on
//   the DSM here. A volume made here uses its picked heights for the base, in 2D too.
// - The math and wording come from measure.js / volume.js, and the runs from measurerun.js, shared with 2D.
import { Group, Points, BufferGeometry, Float32BufferAttribute, PointsMaterial, Vector2, Vector3 } from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import proj4 from 'proj4';
import { sampleHeights, profileAlong } from './volume.js';
import { renderProfile } from './profile.js';
import { fmt, planarLength, planarArea, distanceText, areaText, vertexZFt, pointText } from './measure.js';
import { createMeasureRunner } from './measurerun.js';
import { setupMarkupLayer, HIDDEN_NOTE, fillNumbered, isNote, isPin, pinLabel, markupMapText, markupRowText } from './markuplayer.js';

const SAVED = '#ffcc00', SCRATCH = '#4fd1ff', DRAFT = '#ffffff';
const PALETTE = [
  ['#ffcc00', 'Yellow'], ['#ff8c1a', 'Orange'], ['#ff3b30', 'Red'], ['#ff4fd8', 'Pink'],
  ['#a970ff', 'Purple'], ['#4fd1ff', 'Blue'], ['#34c759', 'Green'], ['#ffffff', 'White'], ['#000000', 'Black'],
];
const MIN_PTS = { Distance: 2, Area: 3, Volume: 3, Note: 3, Point: 1 };

export function setupMeasure3d({ instance, site, siteDef, view, sets, flightFile, dataBase, $ }) {
  const P = proj4(siteDef.proj4);
  const toSite = ([lon, lat]) => P.forward([lon, lat]);
  const toLonLat = ([x, y]) => P.inverse([x, y]);
  const shown = view.compare ? view.a : view.flight;
  const MARKUPS_URL = `${dataBase}/markups`;
  let mode = 'local'; // 'edit' | 'view' | 'local', as in 2D
  const markups = [];
  let scratchCount = 0;
  let selected = null;
  const markupLayer = setupMarkupLayer({
    dataBase, toggle: $('lyr-markups'), count: $('markup-count'),
    changed: () => {
      if (!markupLayer.on && selected) closeDetails(); // the open one goes too
      markups.forEach(paint);
      renderList();
    },
  });

  // ---------- DSM (volumes, and heights for markups drawn in 2D) and the measurement runs, shared with 2D
  const runner = createMeasureRunner({ crs: siteDef, flightFile });
  const getDsm = (f = shown) => runner.getDsm(f);

  // ---------- drawing objects
  const resolution = new Vector2(1, 1);
  const lineMats = new Set();
  instance.addEventListener('before-render', () => {
    const el = instance.domElement;
    resolution.set(el.clientWidth || 1, el.clientHeight || 1);
    for (const m of lineMats) m.resolution.copy(resolution);
  });

  /** A polyline (closed for areas) with dots at the vertices, drawn over the point cloud. */
  function makeShape(pts, closed, color, opacity = 1, handles = false, path = null) {
    const g = new Group();
    const o = pts[0];
    g.position.set(o[0], o[1], o[2]);
    const rel = pts.map((p) => [p[0] - o[0], p[1] - o[1], p[2] - o[2]]);
    if (rel.length >= 2) {
      // The line follows `path` (laid on the surface) when there is one, else runs straight between corners.
      const line = path ? path.map((p) => [p[0] - o[0], p[1] - o[1], p[2] - o[2]]) : closed ? [...rel, rel[0]] : rel;
      const geom = new LineGeometry();
      geom.setPositions(line.flat());
      const mat = new LineMaterial({ color, linewidth: 2.5, transparent: true, opacity, depthTest: false, resolution });
      lineMats.add(mat);
      const l2 = new Line2(geom, mat);
      l2.computeLineDistances();
      l2.renderOrder = 10;
      g.add(l2);
    }
    const dots = new BufferGeometry();
    dots.setAttribute('position', new Float32BufferAttribute(rel.flat(), 3));
    const dm = new Points(dots, new PointsMaterial({ color, size: 7, sizeAttenuation: false, transparent: true, opacity, depthTest: false }));
    dm.renderOrder = 11;
    g.add(dm);
    if (handles && rel.length >= 2) { // editing: a hollow-looking dot in the middle of each segment
      const mids = [];
      const n = closed ? rel.length : rel.length - 1;
      for (let i = 0; i < n; i++) { const a = rel[i], b = rel[(i + 1) % rel.length]; mids.push((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2); }
      const mg = new BufferGeometry();
      mg.setAttribute('position', new Float32BufferAttribute(mids, 3));
      const mm = new Points(mg, new PointsMaterial({ color: '#ffffff', size: 6, sizeAttenuation: false, transparent: true, opacity: 0.9, depthTest: false }));
      mm.renderOrder = 12;
      g.add(mm);
      dm.material.size = 10; // bigger corners to grab
    }
    g.updateMatrixWorld(true);
    return g;
  }
  function dispose(g) {
    if (!g) return;
    instance.remove(g);
    g.traverse((o) => { o.geometry?.dispose(); if (o.material) { lineMats.delete(o.material); o.material.dispose(); } });
  }

  // Labels: HTML tags placed over the canvas at each markup's middle, every frame.
  const labelLayer = document.createElement('div');
  labelLayer.className = 'm3-labels';
  instance.domElement.parentElement.append(labelLayer);
  const tmp = new Vector3();
  instance.addEventListener('after-render', () => {
    const cam = instance.view.camera;
    const w = instance.domElement.clientWidth, h = instance.domElement.clientHeight;
    for (const m of markups) {
      if (!m.labelEl) continue;
      if (!m.anchor) { m.labelEl.hidden = true; continue; }
      tmp.set(...m.anchor).project(cam);
      const off = tmp.z > 1 || tmp.z < -1;
      m.labelEl.hidden = off;
      if (!off) m.labelEl.style.transform = `translate(${((tmp.x + 1) / 2) * w}px, ${((1 - tmp.y) / 2) * h}px) translate(-50%, -50%)`;
    }
  });

  const colorOf = (m) => m.color || (m.saved || mode !== 'view' ? SAVED : SCRATCH);
  const opacityOf = (m) => Math.min(100, Math.max(10, Number(m.opacity) || 100)) / 100;
  const inkOn = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? '#14171c' : '#ffffff';
  };

  function paint(m) {
    if (!markupLayer.shows(m === selected)) { unpaint(m); return; }
    dispose(m.obj);
    m.obj = null;
    if (!m.pts.every((p) => Number.isFinite(p[2]))) return; // heights still loading
    const key = ptsKey(m.pts);
    if (m.pathKey !== key) { m.path = null; if (isPin(m.kind)) m.pathKey = key; else if (drag) m.pathKey = null; else drapeLine(m, key); } // a pin has no line to lay // re-drape once the drag ends, even if it is undone
    m.obj = makeShape(m.pts, m.kind !== 'Distance', colorOf(m), opacityOf(m), editing(m), m.path);
    instance.add(m.obj);
    // Label at the middle of a line's middle segment, or at the centroid of an area's vertices.
    if (m.kind === 'Distance') {
      const i = Math.max(0, Math.floor((m.pts.length - 2) / 2));
      const a = m.pts[i], b = m.pts[Math.min(i + 1, m.pts.length - 1)];
      m.anchor = [0, 1, 2].map((k) => (a[k] + b[k]) / 2);
    } else m.anchor = [0, 1, 2].map((k) => m.pts.reduce((s, p) => s + p[k], 0) / m.pts.length);
    if (!m.labelEl) {
      m.labelEl = document.createElement('button');
      m.labelEl.className = 'm3-label';
      m.labelEl.onclick = () => openDetails(m);
      labelLayer.append(m.labelEl);
    }
    // The number in its own circle, in the contrasting color (as on the 2D map).
    fillNumbered(m.labelEl, m.n, markupMapText(m.kind, m.name, m.label), inkOn(colorOf(m)), colorOf(m));
    m.labelEl.style.background = colorOf(m);
    m.labelEl.style.color = inkOn(colorOf(m));
    m.labelEl.classList.toggle('selected', m === selected);
    instance.notifyChange();
  }
  // Lines and outlines are laid on the DSM between corners (corners keep their picked heights), so they
  // follow the ground instead of cutting straight through it.
  const ptsKey = (pts) => pts.map((p) => p.map((v) => v.toFixed(3)).join(',')).join(';');
  async function drapeLine(m, key) {
    m.pathKey = key;
    const pts = m.pts.map((p) => [...p]);
    const segs = m.kind === 'Distance' ? pts.length - 1 : pts.length;
    let dsm;
    try { dsm = await getDsm(); } catch { return; }
    const path = [];
    for (let i = 0; i < segs; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      let prof;
      try { prof = await profileAlong(dsm, a, b, { maxSamples: 1500 }); } catch { return; }
      const len = prof.at(-1).d || 1;
      prof.forEach((s, j) => {
        if (j === 0 && i > 0) return; // shared corner
        const t = s.d / len;
        // Ends at the corners; in between the DSM, or a straight line across gaps in it.
        const z = j === 0 ? a[2] : j === prof.length - 1 ? b[2] : Number.isFinite(s.z) ? s.z / siteDef.vToFt : a[2] + (b[2] - a[2]) * t;
        path.push([s.x, s.y, z]);
      });
    }
    if (m.pathKey !== key || !markups.includes(m)) return; // moved or removed meanwhile
    m.path = path;
    paint(m);
  }
  function unpaint(m) { dispose(m.obj); m.obj = null; m.labelEl?.remove(); m.labelEl = null; instance.notifyChange(); }

  // ---------- markups from the portal
  async function api(url, opts = {}) {
    const headers = opts.body ? { 'content-type': 'application/json' } : {};
    const res = await fetch(url, { cache: 'no-store', ...opts, headers });
    if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
    return res.json();
  }
  const coordsOf = (g) => (g.type === 'Point' ? [g.coordinates] : g.type === 'LineString' ? g.coordinates : g.type === 'Polygon' ? g.coordinates[0] : []);
  function fromSaved(s) {
    let c = coordsOf(s.geometry);
    if (s.geometry.type === 'Polygon' && c.length > 1 && c[0][0] === c.at(-1)[0] && c[0][1] === c.at(-1)[1]) c = c.slice(0, -1);
    const picked = c.length > 0 && c.every((p) => Number.isFinite(p[2]));
    const pts = c.map((p) => { const [x, y] = toSite(p); return [x, y, picked ? p[2] : NaN]; });
    return { saved: true, id: s.id, n: s.n, kind: s.kind, label: s.label, detail: s.detail, name: s.name ?? '', description: s.description ?? '',
      color: s.color ?? '', opacity: s.opacity ?? 100, by: s.by, createdAt: s.createdAt, mine: s.mine, pts, picked };
  }
  // Markups drawn in 2D have no heights: lay their points on this flight's DSM.
  async function drape(list) {
    const need = list.filter((m) => !m.picked);
    if (!need.length) return;
    let dsm = null;
    try { dsm = await getDsm(); } catch (e) { console.warn('No DSM for heights', e); }
    const box = sets.find((s) => s.box)?.box;
    const fallback = box ? box.min.z : 0;
    for (const m of need) {
      const z = dsm ? await sampleHeights(dsm, m.pts).catch(() => m.pts.map(() => NaN)) : m.pts.map(() => NaN);
      m.pts.forEach((p, i) => { p[2] = Number.isFinite(z[i]) ? z[i] / siteDef.vToFt : fallback; });
      if (markups.includes(m)) paint(m);
    }
  }
  async function loadSaved() {
    const data = await api(MARKUPS_URL);
    const keep = selected?.saved ? selected.id : null;
    for (const m of markups.filter((x) => x.saved)) unpaint(m);
    const scratch = markups.filter((x) => !x.saved);
    markups.length = 0;
    const fresh = data.markups.map(fromSaved);
    markups.push(...fresh, ...scratch);
    fresh.forEach(paint);
    scratch.forEach(paint);
    selected = keep ? fresh.find((m) => m.id === keep) ?? null : selected;
    if (selected) paint(selected); // its edit handles
    if (profileOf?.saved) { const nm = fresh.find((m) => m.id === profileOf.id); if (nm) openProfile(nm); else closeProfile(); } // fresh object, latest shape
    renderList();
    if (keep && !selected) closeDetails();
    drape(fresh);
  }

  // ---------- picking
  const pickTmp = new Vector3();
  function pickAt(e) {
    const where = sets.filter((s) => s.cloud?.visible).map((s) => s.cloud);
    if (!where.length) return null;
    const res = instance.pickObjectsAt(e, { radius: 4, where });
    if (!res.length) return null;
    // Of the points near the cursor, the one closest to it on screen, then closest to the camera.
    const rect = instance.domElement.getBoundingClientRect();
    const cam = instance.view.camera;
    let best = null, bestScore = Infinity;
    for (const r of res) {
      pickTmp.copy(r.point).project(cam);
      const sx = ((pickTmp.x + 1) / 2) * rect.width + rect.left, sy = ((1 - pickTmp.y) / 2) * rect.height + rect.top;
      const score = Math.hypot(sx - e.clientX, sy - e.clientY) * 1e6 + r.distance;
      if (score < bestScore) { bestScore = score; best = r; }
    }
    return [best.point.x, best.point.y, best.point.z];
  }

  // ---------- tools
  let tool = 'none';
  let draft = null; // { kind, pts, obj }
  let lastVolume = null; // { ring, z } of the volume shown in the result box
  const result = (t) => { $('result').textContent = t; };
  const ft = (z) => z * siteDef.vToFt;

  function setTool(t) {
    cancelDraft();
    tool = t;
    document.querySelectorAll('.tools button[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
    $('vol-opts').hidden = t !== 'Volume' && !(selected?.kind === 'Volume');
    instance.domElement.style.cursor = t === 'none' ? '' : 'crosshair';
    if (selected && markups.includes(selected)) paint(selected);
    if (t === 'none') return;
    result(t === 'Point'
      ? 'Click the point cloud to drop a pin. It keeps the spot\'s coordinates and elevation.'
      : 'Click points on the point cloud. Double-click or press Enter to finish; Backspace removes the last point; Esc cancels.');
  }
  function cancelDraft() { if (draft) { dispose(draft.obj); draft = null; instance.notifyChange(); } }
  function redrawDraft() {
    dispose(draft.obj);
    draft.obj = makeShape(draft.pts, draft.kind !== 'Distance' && draft.pts.length > 2, DRAFT);
    instance.add(draft.obj);
    instance.notifyChange();
    if (draft.pts.length >= 2 && !isNote(draft.kind)) result(draft.kind === 'Distance' ? distanceText(draft.pts, siteDef) : draft.pts.length >= 3 ? areaText(draft.pts, siteDef) : `${draft.pts.length} points`);
  }
  function addPoint(p) {
    if (tool === 'Point') { // a pin: saved at once, like a finished markup
      cancelDraft();
      draft = { kind: 'Point', pts: [p], obj: null };
      finish();
      return;
    }
    if (!draft) draft = { kind: tool, pts: [], obj: null };
    const last = draft.pts.at(-1);
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) < 1e-3) return; // double-click repeats the point
    draft.pts.push(p);
    redrawDraft();
  }

  async function finish() {
    if (!draft) return;
    const d = draft;
    if (d.pts.length < MIN_PTS[d.kind]) { result(`${isNote(d.kind) ? 'Polygon' : d.kind} needs at least ${MIN_PTS[d.kind]} points.`); return; }
    draft = null;
    dispose(d.obj);
    const pts = d.pts;
    let label, detail;
    try { ({ label, detail } = await measureOf(d.kind, pts)); } catch (e) { result(`Volume failed: ${e.message}`); return; }
    const m = { saved: false, kind: d.kind, label, detail, name: '', description: '', color: '', opacity: 100, pts, picked: true };
    if (mode === 'edit') {
      try {
        const geometry = geometryOf(d.kind, pts);
        const s = await api(MARKUPS_URL, { method: 'POST', body: JSON.stringify({ kind: d.kind, label, detail, geometry }) });
        Object.assign(m, { saved: true, id: s.id, n: s.n, by: s.by, createdAt: new Date().toISOString(), mine: true });
      } catch (e) { result(`Not saved: ${e.message}`); return; }
    } else m.n = ++scratchCount;
    markups.push(m);
    paint(m);
    renderList();
    openDetails(m);
  }
  const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

  /** Label and detail of a measurement from its points (a volume is computed on this flight's DSM). */
  async function measureOf(kind, pts) {
    if (isNote(kind)) return { label: 'Note', detail: '' }; // Shape in 3D, or Circle/Rectangle/Shape in 2D: no measurement
    if (isPin(kind)) { const [p] = pts; return { label: pinLabel(ft(p[2]), fmt), detail: pointText(p[0], p[1], ft(p[2]), siteDef.label) }; }
    if (kind === 'Distance') return { label: `${fmt(planarLength(pts, siteDef.hToFt))} ft`, detail: distanceText(pts, siteDef) };
    if (kind === 'Area') return { label: `${fmt(planarArea(pts, siteDef.hToFt), 0)} ft²`, detail: areaText(pts, siteDef) };
    result('Computing volume…');
    const { label, detail } = await runner.volumeMarkup(shown, pts, vertexZFt(pts, siteDef));
    return { label, detail };
  }
  /** GeoJSON for the portal: [lon, lat, z], z in the site's vertical units; polygons closed. */
  function geometryOf(kind, pts) {
    const coordinates = pts.map((p) => { const [lon, lat] = toLonLat(p); return [round(lon, 9), round(lat, 9), round(p[2], 3)]; });
    if (isPin(kind)) return { type: 'Point', coordinates: coordinates[0] };
    return kind === 'Distance' ? { type: 'LineString', coordinates } : { type: 'Polygon', coordinates: [[...coordinates, coordinates[0]]] };
  }

  // ---------- adjusting a finished measurement: with Pan, drag a corner of the selected one to move it
  // (it snaps to the point cloud), drag a segment's middle dot to add a corner, Alt+click a corner to remove it.
  const editing = (m) => m === selected && tool === 'none' && canEdit(m);
  const projTmp = new Vector3();
  function handleAt(m, e) {
    const rect = instance.domElement.getBoundingClientRect();
    const cam = instance.view.camera;
    const screen = (p) => { projTmp.set(p[0], p[1], p[2]).project(cam); return [((projTmp.x + 1) / 2) * rect.width + rect.left, ((1 - projTmp.y) / 2) * rect.height + rect.top, projTmp.z]; };
    const near = (p) => { const [x, y, z] = screen(p); return z < 1 && z > -1 ? Math.hypot(x - e.clientX, y - e.clientY) : Infinity; };
    let best = null, bestD = 10; // px
    m.pts.forEach((p, i) => { const d = near(p); if (d < bestD) { bestD = d; best = { i, insert: false }; } });
    if (best) return best; // corners win over midpoints
    const n = m.kind === 'Distance' ? m.pts.length - 1 : m.pts.length;
    for (let i = 0; i < n; i++) {
      const a = m.pts[i], b = m.pts[(i + 1) % m.pts.length];
      const d = near([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
      if (d < bestD) { bestD = d; best = { i, insert: true }; }
    }
    return best;
  }
  let editBusy = false; // one edit at a time: the next waits until this one is saved
  async function commitEdit(m, before) {
    editBusy = true;
    try { await saveEdit(m, before, m.pts.map((p) => [...p])); } finally { editBusy = false; }
  }
  async function saveEdit(m, before, pts) {
    m.picked = true; // every point now has a height: picked, or laid on the DSM when it came from 2D
    let label, detail;
    try { ({ label, detail } = await measureOf(m.kind, pts)); } catch (e) { m.pts = before; paint(m); result(`Not changed: ${e.message}`); return; }
    if (m.saved) {
      try {
        const s = await api(`${MARKUPS_URL}/${m.id}`, { method: 'PATCH', body: JSON.stringify({ geometry: geometryOf(m.kind, pts), label, detail }) });
        Object.assign(m, { label: s.label, detail: s.detail });
      } catch (e) { m.pts = before; paint(m); renderList(); result(`Not saved: ${e.message}`); return; }
    } else Object.assign(m, { label, detail });
    paint(m);
    renderList();
    if (profileOf === m) openProfile(m);
    if (selected === m) {
      $('d-detail').textContent = m.detail;
      if (m.kind === 'Volume') { lastVolume = { ring: m.pts.map((p) => [p[0], p[1]]), z: vertexZFt(m.pts, siteDef) }; runVolume(); }
      else result(m.detail);
    }
  }
  let drag = null; // { m, i, insert, before, moved }
  const host = instance.domElement.parentElement;
  // Capture phase on the parent: a grab on a handle never reaches MapControls, so the view doesn't pan.
  host.addEventListener('pointerdown', (e) => {
    const m = selected;
    if (e.button !== 0 || !m || !m.obj || !editing(m)) return;
    const hit = handleAt(m, e);
    if (!hit) return;
    e.stopPropagation(); e.preventDefault();
    if (editBusy) { result('Saving the last change…'); return; }
    const before = m.pts.map((p) => [...p]);
    if (e.altKey) {
      if (hit.insert) return;
      if (m.pts.length <= MIN_PTS[m.kind]) { result(`${isNote(m.kind) ? 'Polygon' : m.kind} needs at least ${MIN_PTS[m.kind]} points.`); return; }
      m.pts.splice(hit.i, 1);
      paint(m);
      commitEdit(m, before);
      return;
    }
    drag = { m, ...hit, before, moved: false };
    try { host.setPointerCapture(e.pointerId); } catch {} // keep getting the release outside the view
    instance.domElement.style.cursor = 'grabbing';
  }, true);
  let pending = null;
  window.addEventListener('pointermove', (e) => {
    if (!drag) {
      if (tool === 'none' && selected?.obj && editing(selected)) instance.domElement.style.cursor = handleAt(selected, e) ? 'grab' : '';
      return;
    }
    pending = e;
    if (drag.frame) return;
    drag.frame = requestAnimationFrame(() => { if (drag) { drag.frame = null; applyDrag(drag, pending); } }); // one pick per frame
  });
  function applyDrag(d, ev) {
    const p = ev && pickAt(ev);
    if (!p) return;
    if (d.insert) { d.m.pts.splice(d.i + 1, 0, p); d.i += 1; d.insert = false; }
    else d.m.pts[d.i] = p;
    d.moved = true;
    paint(d.m);
    result(isNote(d.m.kind) ? '' : isPin(d.m.kind) ? pointText(p[0], p[1], ft(p[2]), siteDef.label) : d.m.kind === 'Distance' ? distanceText(d.m.pts, siteDef) : areaText(d.m.pts, siteDef));
  }
  const endDrag = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.frame) { cancelAnimationFrame(d.frame); if (e.type === 'pointerup') applyDrag(d, pending); } // the last position counts
    instance.domElement.style.cursor = '';
    if (e.type === 'pointercancel' && d.moved) { d.m.pts = d.before; paint(d.m); return; }
    if (d.moved) commitEdit(d.m, d.before);
  };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  async function runVolume() {
    if (!lastVolume) return;
    await runner.volume({
      ring: lastVolume.ring, vertexZ: lastVolume.z, base: $('vol-base').value, custom: parseFloat($('vol-custom').value),
      full: $('vol-full').checked, flights: view.compare ? [view.a, view.b] : [shown],
    }, result);
  }
  $('vol-base').onchange = () => { $('vol-custom-wrap').hidden = $('vol-base').value !== 'custom'; runVolume(); };
  $('vol-custom').onchange = runVolume;
  $('vol-full').onchange = runVolume;

  // Clicks (not drags) on the view add points; MapControls keeps the drags.
  let down = null, lastUp = null;
  instance.domElement.addEventListener('pointerdown', (e) => { down = e.button === 0 ? [e.clientX, e.clientY] : null; });
  instance.domElement.addEventListener('pointerup', (e) => {
    if (!down || tool === 'none' || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    // The second click of a double-click finishes (dblclick) and adds no point.
    const again = lastUp && e.timeStamp - lastUp.t < 400 && Math.hypot(e.clientX - lastUp.x, e.clientY - lastUp.y) < 6;
    lastUp = { t: e.timeStamp, x: e.clientX, y: e.clientY };
    if (again && (draft || tool === 'Point')) { down = null; lastUp = null; return; } // a double-click drops one pin, not two
    down = null;
    const p = pickAt(e);
    if (p) addPoint(p); else result('No point there: click on the point cloud.');
  });
  instance.domElement.addEventListener('dblclick', (e) => { if (draft) { e.preventDefault(); finish(); } });
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === 'Enter' && draft) finish();
    else if (e.key === 'Backspace' && draft) { draft.pts.pop(); if (draft.pts.length) redrawDraft(); else cancelDraft(); }
    else if (e.key === 'Escape') { stopVolume(); if (draft) { cancelDraft(); result('Canceled.'); } else if (!$('details').hidden) closeDetails(); }
  });
  document.querySelectorAll('.tools button[data-tool]').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });

  // ---------- elevation profile of a Distance line (both dates in compare)
  let profileOf = null, profileMarker = null;
  async function openProfile(m) {
    profileOf = m;
    const el = $('profile');
    el.hidden = false;
    const flights = view.compare ? [view.a, view.b] : [shown];
    await runner.profile({ flights, corners: m.pts }, { show: (t) => { el.textContent = t; }, done: (prof, caution) => {
      if (profileOf !== m) return;
      renderProfile(el, prof, {
        title: `${m.n} · ${m.name || 'Distance'}: elevation profile`,
        labels: flights.map((f) => f.date),
        crs: siteDef,
        csvName: `${String(site.site ?? 'site').toLowerCase()}-${m.n}-profile.csv`,
        onHover: showMarker,
        onClose: closeProfile,
        caution,
      });
    } });
  }
  function closeProfile() { profileOf = null; runner.cancelProfile(); $('profile').hidden = true; showMarker(null); }
  function showMarker(p) {
    dispose(profileMarker);
    profileMarker = null;
    if (p && Number.isFinite(p.z)) {
      profileMarker = makeShape([[p.x, p.y, p.z / siteDef.vToFt]], false, '#ffffff');
      profileMarker.children[0].material.size = 11;
      instance.add(profileMarker);
    }
    instance.notifyChange();
  }
  $('d-profile').onclick = () => { if (selected?.kind === 'Distance') openProfile(selected); };

  // ---------- list and details (as in 2D)
  const canEdit = (m) => (m.saved ? mode === 'edit' && m.mine !== false : true); // `mine`: see main.js
  const rowText = (m) => markupRowText(m.kind, m.name, m.label);
  const byNumber = (a, b) => (Number(a.n) || 1e9) - (Number(b.n) || 1e9);
  function row(m, canRemove) {
    const li = document.createElement('li');
    li.classList.toggle('scratch', !m.saved && mode === 'view');
    li.style.borderLeftColor = colorOf(m);
    li.classList.toggle('selected', m === selected);
    const t = document.createElement('button');
    t.className = 'row-open'; fillNumbered(t, m.n, rowText(m), colorOf(m), inkOn(colorOf(m))); t.title = 'Show details';
    t.onclick = () => openDetails(m);
    li.append(t);
    if (canRemove) {
      const del = document.createElement('button');
      del.className = 'row-del'; del.textContent = '×';
      del.title = `Remove ${m.saved ? 'saved markup' : 'measurement'} ${m.n}`;
      del.setAttribute('aria-label', del.title);
      del.onclick = () => remove(m);
      li.append(del);
    }
    return li;
  }
  function renderList() {
    const saved = markups.filter((m) => m.saved).sort(byNumber), mine = markups.filter((m) => !m.saved).sort(byNumber);
    const heading = (text) => { const h = document.createElement('li'); h.className = 'heading'; h.textContent = text; return h; };
    const rows = [];
    if (mode === 'edit') {
      if (saved.length || mine.length) rows.push(heading('Saved: everyone with access sees these'));
      rows.push(...[...saved, ...mine].map((m) => row(m, m.saved && canEdit(m))));
    } else if (mode === 'view') {
      if (saved.length) rows.push(heading('Saved markups'), ...saved.map((m) => row(m, false)));
      if (mine.length) rows.push(heading('Yours: until you leave this page'), ...mine.map((m) => row(m, true)));
    } else rows.push(...mine.map((m) => row(m, true)));
    markupLayer.setCount(markups.length);
    if (!markupLayer.on && rows.length) { const n = document.createElement('li'); n.className = 'note'; n.textContent = HIDDEN_NOTE; rows.unshift(n); }
    $('measure-list').hidden = rows.length === 0;
    $('measure-list').replaceChildren(...rows);
    for (const m of markups) m.labelEl?.classList.toggle('selected', m === selected);
  }
  async function remove(m) {
    if (m.saved) {
      try { await api(`${MARKUPS_URL}/${m.id}`, { method: 'DELETE' }); } catch (e) { result(`Not removed: ${e.message}`); return false; }
    }
    if (markups.includes(m)) markups.splice(markups.indexOf(m), 1);
    unpaint(m);
    if (m === selected) { closeDetails(); if (m.kind === 'Volume') { lastVolume = null; runner.cancelVolume(); } }
    renderList();
    return true;
  }

  const dStatus = (t) => { $('d-status').textContent = t; };
  let pendingText = null, pendingStyle = null;
  function localDateTime(s) {
    const t = String(s);
    const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.replace(' ', 'T')}Z`);
    if (Number.isNaN(d.getTime())) return t.slice(0, 10);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  }
  function showPanel(open) {
    $('details').hidden = !open;
    document.body.classList.toggle('details-open', open);
    const h = $('details-handle');
    h.textContent = open ? '›' : '‹';
    h.title = open ? 'Hide the details panel' : 'Show the details panel';
    h.setAttribute('aria-label', h.title);
    h.setAttribute('aria-expanded', String(open));
  }
  function syncStyle(m) {
    const c = colorOf(m);
    for (const b of $('d-colors').children) b.setAttribute('aria-checked', String(b.dataset.color === c));
    const pct = Math.round(opacityOf(m) * 100);
    $('d-opacity').value = String(pct);
    $('d-opacity-val').textContent = `${pct}%`;
  }
  function openDetails(m) {
    if (selected && selected !== m) { flushText(); flushStyle(); }
    const prev = selected;
    selected = m;
    const editable = canEdit(m);
    $('d-title').textContent = `${m.n} · ${m.kind}`;
    $('d-name').value = m.name ?? '';
    $('d-desc').value = m.description ?? '';
    $('d-edit').hidden = !editable;
    $('d-read').hidden = editable;
    $('d-read-name').textContent = m.name || 'Untitled';
    $('d-read-desc').textContent = m.description || 'No description.';
    $('d-detail').textContent = m.detail ?? '';
    $('d-detail').hidden = $('d-measure-h').hidden = isNote(m.kind); // a note has no measurement
    $('d-measure-h').textContent = isPin(m.kind) ? 'Location' : 'Measurement';
    const when = m.createdAt ? ` on ${localDateTime(m.createdAt)}` : '';
    $('d-meta').textContent = (m.saved
      ? `Saved by ${m.by ?? 'unknown'}${when}. ${mode === 'edit' ? 'Everyone with access sees it.' : 'Read-only on this link.'}`
      : 'Only on this page.') + (m.picked ? ' Points picked in 3D.' : ' Drawn in 2D; shown on the surface here.') +
      (editable ? (isPin(m.kind) ? ' To move it, use Pan and drag the pin.' : ' To adjust it, use Pan: drag a corner, drag a middle dot to add a corner, Alt+click a corner to remove it.') : '');
    $('d-delete').hidden = !editable;
    $('d-style').hidden = !editable;
    $('d-profile').hidden = m.kind !== 'Distance';
    if (profileOf && profileOf !== m) closeProfile();
    syncStyle(m);
    dStatus('');
    $('d-empty').hidden = true;
    $('d-body').hidden = false;
    showPanel(true);
    if (prev && prev !== m) paint(prev);
    paint(m);
    renderList();
    if (m.kind === 'Volume') {
      lastVolume = { ring: m.pts.map((p) => [p[0], p[1]]), z: m.picked ? vertexZFt(m.pts, siteDef) : null };
      $('vol-opts').hidden = false;
      runVolume();
    } else result(isNote(m.kind) ? 'Name it and describe what needs attention.' : m.detail ?? '');
  }
  // Escape, closing the details panel or a new run stops a running volume; it shows no error.
  function stopVolume() { if (runner.cancelVolume()) result('Volume canceled.'); }
  function closeDetails() {
    flushText(); flushStyle();
    closeProfile();
    stopVolume();
    const prev = selected;
    selected = null;
    showPanel(false);
    if (prev && markups.includes(prev)) paint(prev);
    renderList();
    if (tool !== 'Volume') $('vol-opts').hidden = true;
  }
  $('details-handle').onclick = () => {
    if (!$('details').hidden) { closeDetails(); return; }
    const m = markups.at(-1);
    if (m) openDetails(m);
    else {
      $('d-title').textContent = 'Details';
      $('d-empty').textContent = 'No markups yet. Measure with Distance, Area or Volume, or mark something with Point or Polygon (the tools on the view), then name it and add a description here.';
      $('d-empty').hidden = false;
      $('d-body').hidden = true;
      showPanel(true);
    }
  };
  $('d-close').onclick = closeDetails;
  showPanel(false);

  function queueText() {
    if (!selected || !canEdit(selected)) return;
    clearTimeout(pendingText?.timer);
    pendingText = { m: selected, timer: setTimeout(flushText, 700) };
    dStatus('Editing…');
  }
  async function flushText() {
    if (!pendingText) return;
    const { m, timer } = pendingText;
    clearTimeout(timer);
    pendingText = null;
    const name = $('d-name').value.trim(), description = $('d-desc').value.trim();
    if (name === (m.name ?? '') && description === (m.description ?? '')) { dStatus(''); return; }
    if (!m.saved) { Object.assign(m, { name, description }); paint(m); renderList(); dStatus('Kept on this page.'); return; }
    dStatus('Saving…');
    try {
      const s = await api(`${MARKUPS_URL}/${m.id}`, { method: 'PATCH', body: JSON.stringify({ name, description }) });
      Object.assign(m, { name: s.name, description: s.description });
      paint(m); renderList();
      if (selected === m) dStatus('Saved.');
    } catch (e) { if (selected === m) dStatus(`Not saved: ${e.message}`); }
  }
  function setStyle(patch) {
    const m = selected;
    if (!m || !canEdit(m)) return;
    Object.assign(m, patch);
    syncStyle(m); paint(m); renderList();
    clearTimeout(pendingStyle?.timer);
    pendingStyle = { m, timer: setTimeout(flushStyle, 500) };
    dStatus('Editing…');
  }
  async function flushStyle() {
    if (!pendingStyle) return;
    const { m, timer } = pendingStyle;
    clearTimeout(timer);
    pendingStyle = null;
    if (!m.saved) { if (selected === m) dStatus('Kept on this page.'); return; }
    if (selected === m) dStatus('Saving…');
    try {
      const s = await api(`${MARKUPS_URL}/${m.id}`, { method: 'PATCH', body: JSON.stringify({ color: m.color || '', opacity: Math.round(opacityOf(m) * 100) }) });
      Object.assign(m, { color: s.color, opacity: s.opacity });
      if (selected === m) dStatus('Saved.');
    } catch (e) { if (selected === m) dStatus(`Not saved: ${e.message}`); }
  }
  for (const [hex, name] of PALETTE) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'd-swatch'; b.dataset.color = hex; b.style.background = hex;
    b.title = name; b.setAttribute('aria-label', name); b.setAttribute('role', 'radio');
    b.onclick = () => setStyle({ color: selected && hex === (selected.saved || mode !== 'view' ? SAVED : SCRATCH) ? '' : hex });
    $('d-colors').append(b);
  }
  $('d-opacity').addEventListener('input', (e) => setStyle({ opacity: Number(e.target.value) }));
  $('d-opacity').addEventListener('change', flushStyle);
  $('d-name').addEventListener('input', queueText);
  $('d-desc').addEventListener('input', queueText);
  $('d-name').addEventListener('blur', flushText);
  $('d-desc').addEventListener('blur', flushText);
  $('d-delete').onclick = async () => {
    const m = selected;
    if (!m) return;
    if (m.saved && !confirm(`Delete markup ${m.n} for everyone with access to this site?`)) return;
    pendingText = null; pendingStyle = null;
    await remove(m);
  };

  $('clear').onclick = async () => {
    cancelDraft(); lastVolume = null;
    if (mode === 'edit') {
      // Only the markups this person may change, as in 2D.
      const saved = markups.filter((m) => m.saved && canEdit(m));
      if (!saved.length) { result('No markups of yours to clear.'); return; }
      if (!confirm(`Delete ${saved.length} saved markup${saved.length > 1 ? 's' : ''} you can change, for everyone with access to this site?`)) return;
      let failed = 0;
      for (const m of saved) if (!(await remove(m))) failed++;
      result(failed ? `Cleared, but ${failed} couldn't be removed.` : 'Cleared.');
      return;
    } else {
      for (const m of markups.filter((x) => !x.saved)) await remove(m);
      scratchCount = 0;
    }
    result('Cleared.');
  };

  // ---------- start
  (async () => {
    // Public links: no markups, no measuring (as in 2D).
    if (site.markups === 'none') return;
    if (site.markups === 'edit' || site.markups === 'view') {
      try {
        mode = site.markups;
        await loadSaved();
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !draft && !drag && !editBusy) loadSaved().catch(() => {}); });
      } catch (e) { mode = 'local'; console.warn('Saved markups unavailable', e); }
    }
    $('measure-hint').textContent = mode === 'edit'
      ? 'Measurements you finish are saved for everyone with access to this site, and show in 2D too.'
      : mode === 'view' ? 'Your measurements (blue) stay on this page. Click one to see details.' : 'Click a measurement to name it.';
    renderList();
  })();

  return { markups };
}

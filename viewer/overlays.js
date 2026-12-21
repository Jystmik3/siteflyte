// Plan overlays: plan sheets laid over the site, on every flight date. Each plan is an image
// pyramid of 512 px tiles (cut in the browser at upload; see the portal's
// src/client/lib/overlay.ts), drawn here by a small canvas layer that places the tiles with
// the plan's own scale and rotation, loading only the ones in view at the detail needed.
// Everyone gets a show/hide box and an opacity slider (remembered in this browser);
// admins can place a plan: drag to move, a corner to scale, the round handle to rotate.
// DXF plans (kind 'dxf', WET-75) are linework in the drawing's own coordinates, drawn by
// drawinglayer.js and placed by a similarity onto the site's system; admins line one up by
// matching points (a spot on the drawing, then the same spot on the ortho), and confirm a
// placement the server marked checkNeeded. Each CAD layer has its own show/hide box.
// The portal serves (src/server/overlays.ts):
//   <data base>/overlays                          { canEdit, overlays: [{ id, kind, name, width, height, tiles, transform, opacity, drawing, checkNeeded }] }
//   <data base>/overlays/<id>/linework            a DXF plan's linework (gzipped JSON)
//   <data base>/overlays/<id>/tiles/<z>_<c>_<r>   one tile; z = 0 is full size
//   PATCH <data base>/overlays/<id>               { transform, opacity } (admins); DXF: { transform, checkNeeded: false }
import Layer from 'ol/layer/Layer.js';
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';
import Polygon from 'ol/geom/Polygon.js';
import LineString from 'ol/geom/LineString.js';
import PointerInteraction from 'ol/interaction/Pointer.js';
import DoubleClickZoom from 'ol/interaction/DoubleClickZoom.js';
import { fromLonLat, toLonLat } from 'ol/proj.js';
import { Style, Stroke, Fill, Text, Circle as CircleStyle } from 'ol/style.js';
import proj4 from 'proj4';
import { drawingLayer } from './drawinglayer.js';
import { layerVisibilityKey, provisionalPlacement } from './drawings.js';
import { applySimilarity, fitSimilarity, invertSimilarity } from './similarity.js';

const FT_PER_M = 3.28084;
const D2R = Math.PI / 180;

// ---------- placement math
// A placement in the map's projection: center (x, y), k map units per plan pixel, theta
// radians clockwise. Stored as lon/lat, ground meters per pixel and degrees (Web Mercator
// stretches distances by 1 / cos(latitude)).
const toDraft = (t) => {
  const [x, y] = fromLonLat([t.lon, t.lat]);
  return { x, y, k: t.mpp / Math.cos(t.lat * D2R), theta: t.rotation * D2R };
};
const toStored = (d) => {
  const [lon, lat] = toLonLat([d.x, d.y]);
  return { lon, lat, mpp: d.k * Math.cos(lat * D2R), rotation: ((d.theta / D2R) % 360 + 360) % 360 };
};

// Plan pixel (u, v; v down) → map coordinate, as an affine [a, b, c, d, e, f]:
// X = a·u + c·v + e, Y = b·u + d·v + f.
function planToMap(d, w, h) {
  const cos = Math.cos(d.theta), sin = Math.sin(d.theta);
  const a = d.k * cos, b = -d.k * sin, c = -d.k * sin, dd = -d.k * cos;
  return [a, b, c, dd, d.x - a * w / 2 - c * h / 2, d.y - b * w / 2 - dd * h / 2];
}
const apply = (m, u, v) => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];
// m2 after m1.
const compose = (m2, m1) => [
  m2[0] * m1[0] + m2[2] * m1[1], m2[1] * m1[0] + m2[3] * m1[1],
  m2[0] * m1[2] + m2[2] * m1[3], m2[1] * m1[2] + m2[3] * m1[3],
  m2[0] * m1[4] + m2[2] * m1[5] + m2[4], m2[1] * m1[4] + m2[3] * m1[5] + m2[5],
];
function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}
/**
 * Best fit of a placement to matched points: each pair is a plan pixel { u, v } and the map
 * coordinate q where that spot really is. Least squares over all pairs, so with 3 or more a
 * single bad pick is averaged down (and shows up in its own error). The plan is never
 * stretched or skewed: only moved, turned and (unless keepK) scaled evenly.
 * 1 pair: move only. 2+: turn and scale too. Returns a new draft, or null.
 */
export function fitPairs(pairs, w, h, d, keepK = false) {
  const n = pairs.length;
  if (n === 0) return null;
  // Plan pixels with y up (v runs down), so both sides turn the same way.
  const P = pairs.map((p) => [p.u, -p.v]);
  const Q = pairs.map((p) => p.q);
  const mean = (a, i) => a.reduce((s, p) => s + p[i], 0) / n;
  const pu = mean(P, 0), pw = mean(P, 1), qx = mean(Q, 0), qy = mean(Q, 1);
  let A, B;
  if (n === 1) {
    const phi = -d.theta;
    A = d.k * Math.cos(phi); B = d.k * Math.sin(phi);
  } else {
    let sxx = 0, sxy = 0, spp = 0;
    for (let i = 0; i < n; i++) {
      const u = P[i][0] - pu, ww = P[i][1] - pw, X = Q[i][0] - qx, Y = Q[i][1] - qy;
      sxx += u * X + ww * Y;
      sxy += u * Y - ww * X;
      spp += u * u + ww * ww;
    }
    if (!(spp > 0)) return null; // all picks on the same plan pixel
    if (keepK) {
      const phi = Math.atan2(sxy, sxx);
      A = d.k * Math.cos(phi); B = d.k * Math.sin(phi);
    } else {
      A = sxx / spp; B = sxy / spp;
    }
  }
  const tx = qx - (A * pu - B * pw), ty = qy - (B * pu + A * pw);
  // Our placement is the plan's center (w/2, -h/2 with y up), scale and clockwise angle.
  const cu = w / 2, cw = -h / 2;
  return { x: A * cu - B * cw + tx, y: B * cu + A * cw + ty, k: Math.hypot(A, B), theta: -Math.atan2(B, A) };
}

const corners = (d, w, h) => {
  const m = planToMap(d, w, h);
  return [[0, 0], [w, 0], [w, h], [0, h]].map(([u, v]) => apply(m, u, v));
};

// ---------- one plan's tiles, drawn on a canvas layer
const tileCache = new Map(); // url → Image (loaded or loading)
function tile(url, onload) {
  let img = tileCache.get(url);
  if (!img) {
    img = new Image();
    img.decoding = 'async';
    img.onload = onload;
    img.src = url;
    tileCache.set(url, img);
    if (tileCache.size > 600) tileCache.delete(tileCache.keys().next().value);
  }
  return img.complete && img.naturalWidth ? img : null;
}

function planLayer(o, dataBase, getDraft) {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none';
  const { tile: T, format, levels } = o.tiles;
  const url = (z, c, r) => `${dataBase}/overlays/${o.id}/tiles/${z}_${c}_${r}`;
  let layer;
  const redraw = () => layer.changed();

  function drawLevel(ctx, z, range) {
    const l = levels[z];
    const sx = o.width / l.w, sy = o.height / l.h;
    for (let r = range[1]; r <= range[3]; r++) {
      for (let c = range[0]; c <= range[2]; c++) {
        const img = tile(url(z, c, r), redraw);
        if (!img) continue;
        // A hair of overlap hides the seams between tiles.
        ctx.drawImage(img, c * T * sx, r * T * sy, img.naturalWidth * sx + 0.6, img.naturalHeight * sy + 0.6);
      }
    }
  }

  layer = new Layer({
    render(frameState) {
      const ratio = frameState.pixelRatio;
      const [cssW, cssH] = frameState.size;
      const w = Math.round(cssW * ratio), h = Math.round(cssH * ratio);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      canvas.style.opacity = String(layer.getOpacity());
      const d = getDraft();
      if (!d) return canvas;
      // plan pixel → canvas pixel
      const m = compose([ratio, 0, 0, ratio, 0, 0], compose(frameState.coordinateToPixelTransform, planToMap(d, o.width, o.height)));
      ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      ctx.imageSmoothingQuality = 'high';
      // The detail the screen needs: one pyramid pixel per canvas pixel, or the full size.
      const pxPerPlanPx = Math.hypot(m[0], m[1]);
      const z = Math.max(0, Math.min(levels.length - 1, Math.floor(Math.log2(1 / pxPerPlanPx))));
      // The part of the plan in view (plan pixels), as tile ranges per level.
      const inv = invert(m);
      const pts = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => apply(inv, x, y));
      const u0 = Math.max(0, Math.min(...pts.map((p) => p[0]))), u1 = Math.min(o.width, Math.max(...pts.map((p) => p[0])));
      const v0 = Math.max(0, Math.min(...pts.map((p) => p[1]))), v1 = Math.min(o.height, Math.max(...pts.map((p) => p[1])));
      if (u0 >= u1 || v0 >= v1) return canvas;
      const rangeAt = (lz) => {
        const l = levels[lz], sx = o.width / l.w, sy = o.height / l.h;
        return [Math.floor(u0 / sx / T), Math.floor(v0 / sy / T),
          Math.min(l.cols - 1, Math.floor(u1 / sx / T)), Math.min(l.rows - 1, Math.floor(v1 / sy / T))];
      };
      const top = levels.length - 1;
      if (z === top) { drawLevel(ctx, top, [0, 0, 0, 0]); return canvas; }
      // The sharp tiles. Where one hasn't loaded yet, the one-tile overview stands in, clipped to
      // that tile only: plans are see-through, so drawn everywhere underneath, the blurry,
      // line-thickened overview showed through as dark smudges around dense linework.
      const range = rangeAt(z);
      const l = levels[z], sx = o.width / l.w, sy = o.height / l.h;
      const ready = [], missing = [];
      for (let r = range[1]; r <= range[3]; r++) {
        for (let c = range[0]; c <= range[2]; c++) {
          const img = tile(url(z, c, r), redraw);
          if (img) ready.push([c, r, img]); else missing.push([c * T * sx, r * T * sy, T * sx, T * sy]);
        }
      }
      if (missing.length) {
        ctx.save();
        ctx.beginPath();
        for (const [x, y, w2, h2] of missing) ctx.rect(x, y, w2, h2);
        ctx.clip();
        drawLevel(ctx, top, [0, 0, 0, 0]);
        ctx.restore();
      }
      for (const [c, r, img] of ready) {
        ctx.drawImage(img, c * T * sx, r * T * sy, img.naturalWidth * sx + 0.6, img.naturalHeight * sy + 0.6);
      }
      return canvas;
    },
  });
  layer.set('format', format);
  return layer;
}

// ---------- editor handles
const HANDLE = new Style({ image: new CircleStyle({ radius: 7, fill: new Fill({ color: '#ffffff' }), stroke: new Stroke({ color: '#2f8fff', width: 2.5 }) }) });
const ROTATE = new Style({ image: new CircleStyle({ radius: 8, fill: new Fill({ color: '#2f8fff' }), stroke: new Stroke({ color: '#ffffff', width: 2.5 }) }) });
const OUTLINE = new Style({ stroke: new Stroke({ color: '#2f8fff', width: 2, lineDash: [8, 6] }), fill: new Fill({ color: 'rgba(47,143,255,0.04)' }) });
// Matched points: the spot on the plan (orange ring, moves with the plan), where it really is on
// the map (cyan dot), and a line between them showing what's left after the fit.
const LINK = new Style({ stroke: new Stroke({ color: '#fbbf24', width: 2, lineDash: [4, 4] }) });
const numbered = (n, ring) => new Style({
  image: ring
    ? new CircleStyle({ radius: 9, fill: new Fill({ color: 'rgba(245,158,11,0.15)' }), stroke: new Stroke({ color: '#f59e0b', width: 3 }) })
    : new CircleStyle({ radius: 5, fill: new Fill({ color: '#22d3ee' }), stroke: new Stroke({ color: '#0b1220', width: 2 }) }),
  text: new Text({
    text: String(n), offsetX: 14, offsetY: -12, font: 'bold 12px system-ui, sans-serif',
    fill: new Fill({ color: '#fff' }), stroke: new Stroke({ color: '#0b1220', width: 3 }),
  }),
});
const matchStyle = (f) => {
  const role = f.get('role');
  if (role === 'link') return LINK;
  return numbered(f.get('n'), role === 'pp');
};

export function setupOverlays({ map, dataBase, list, section, below, onEditChange, crs = null, off = false }) {
  let overlays = [];
  let canEdit = false;
  const layers = new Map(); // id → layer
  const drafts = new Map(); // id → current placement (map units)
  const placements = new Map(); // DXF plan id → similarity, drawing → site system
  const hiddenLayers = new Map(); // DXF plan id → Set of CAD layer names switched off
  let editing = null; // { o, before }
  let dxfEdit = null; // { o, before, pairs: [{ from, to }], opacity }: lining up a DXF plan
  const isDxf = (o) => o.kind === 'dxf';
  // Site system ↔ map (EPSG:3857); only DXF plans need it.
  const conv = crs ? proj4(crs.key, 'EPSG:3857') : null;

  const handles = new VectorSource();
  const handleLayer = new VectorLayer({
    source: handles, zIndex: 30, visible: false,
    style: (f) => ({ corner: HANDLE, rotate: ROTATE, outline: OUTLINE })[f.get('role')] ?? matchStyle(f),
  });
  map.addLayer(handleLayer);

  const opacityKey = (id) => `wdd-plan-opacity-${id}`;
  const shownKey = (id) => `wdd-plan-shown-${id}`;
  const remembered = (k, fallback) => { try { return localStorage.getItem(k) ?? fallback; } catch { return fallback; } };
  const remember = (k, v) => { try { localStorage.setItem(k, String(v)); } catch { /* private mode */ } };

  function insertLayer(layer) {
    const all = map.getLayers();
    const at = below ? all.getArray().indexOf(below) : -1;
    if (at >= 0) all.insertAt(at, layer); else all.push(layer);
  }

  function render() {
    list.replaceChildren();
    section.hidden = overlays.length === 0;
    for (const o of overlays) {
      const row = document.createElement('div');
      row.className = 'plan-row';
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = remembered(shownKey(o.id), '1') === '1';
      label.append(box, ` ${o.name || 'Plan'}`);
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '10'; slider.max = '100'; slider.step = '5';
      slider.value = remembered(opacityKey(o.id), String(o.opacity));
      slider.setAttribute('aria-label', `Opacity of ${o.name || 'the plan'}`);
      const pct = document.createElement('span');
      pct.className = 'plan-pct';
      pct.textContent = `${slider.value}%`;
      const layer = layers.get(o.id);
      const placed = () => (isDxf(o) ? !!placements.get(o.id) : !!drafts.get(o.id));
      const apply = () => {
        layer.setVisible(box.checked && placed());
        layer.setOpacity(Number(slider.value) / 100);
        pct.textContent = `${slider.value}%`;
      };
      box.onchange = () => { remember(shownKey(o.id), box.checked ? '1' : '0'); apply(); };
      slider.oninput = () => { remember(opacityKey(o.id), slider.value); apply(); };
      apply();
      const controls = document.createElement('div');
      controls.className = 'plan-controls';
      controls.append(slider, pct);
      if (canEdit) {
        const btn = document.createElement('button');
        btn.className = 'plan-adjust';
        btn.textContent = o.transform ? 'Adjust' : isDxf(o) ? 'Line it up' : 'Place';
        btn.onclick = () => (isDxf(o) ? startDxfEdit(o.id) : startEdit(o.id));
        controls.append(btn);
      }
      row.append(label, controls);
      if (!o.transform) {
        const note = document.createElement('p');
        note.className = 'hint';
        note.textContent = 'Not placed yet: only admins see it.';
        row.append(note);
      } else if (isDxf(o) && o.checkNeeded && canEdit) {
        row.append(checkBanner(o));
      }
      if (isDxf(o)) {
        const layersEl = layerList(o, layer);
        if (layersEl) row.append(layersEl);
      }
      list.append(row);
    }
  }

  // A DXF plan's CAD layers: shown as the drawing came, or as this browser last left them.
  function hiddenOf(o) {
    let set = hiddenLayers.get(o.id);
    if (!set) {
      set = new Set();
      for (const l of o.drawing?.layers ?? []) {
        if (remembered(layerVisibilityKey(o.id, l.name), l.on === false ? '0' : '1') === '0') set.add(l.name);
      }
      hiddenLayers.set(o.id, set);
    }
    return set;
  }

  function layerList(o, layer) {
    const all = o.drawing?.layers ?? [];
    if (all.length < 2) return null;
    const hidden = hiddenOf(o);
    const details = document.createElement('details');
    details.className = 'plan-layers';
    const summary = document.createElement('summary');
    summary.textContent = `Layers (${all.length})`;
    details.append(summary);
    for (const l of all) {
      const lab = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !hidden.has(l.name);
      cb.onchange = () => {
        if (cb.checked) hidden.delete(l.name); else hidden.add(l.name);
        remember(layerVisibilityKey(o.id, l.name), cb.checked ? '1' : '0');
        layer.changed();
      };
      const swatch = document.createElement('span');
      swatch.className = 'plan-swatch';
      swatch.style.background = l.color;
      lab.append(cb, swatch, ` ${l.name}`);
      details.append(lab);
    }
    return details;
  }

  // A placement the server could not vouch for (weak project coordinates): admins look first.
  function checkBanner(o) {
    const box = document.createElement('div');
    box.className = 'plan-check';
    const p = document.createElement('p');
    p.textContent = 'Not checked yet: compare it with the ortho before others see it.';
    const ok = document.createElement('button');
    ok.className = 'plan-adjust';
    ok.textContent = 'Looks right';
    ok.onclick = async () => {
      ok.disabled = true;
      const res = await fetch(`${dataBase}/overlays/${o.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ transform: o.transform, checkNeeded: false }),
      });
      if (!res.ok) { ok.disabled = false; alert(`That wasn't saved: ${await res.text()}`); return; }
      o.checkNeeded = false;
      render();
    };
    const redo = document.createElement('button');
    redo.className = 'plan-adjust';
    redo.textContent = 'Line it up';
    redo.onclick = () => startDxfEdit(o.id);
    box.append(p, ok, redo);
    return box;
  }

  async function load() {
    if (off) { render(); return; } // public links have no plans; don't ask for them
    try {
      const res = await fetch(`${dataBase}/overlays`, { cache: 'no-store' });
      if (!res.ok) return;
      const body = await res.json();
      canEdit = !!body.canEdit;
      // DXF plans need the site's system; without one (the viewer stops earlier) leave them out.
      overlays = body.overlays.filter((o) => o.ready !== false && (!isDxf(o) || (conv && o.drawing)));
    } catch { overlays = []; }
    for (const o of overlays) {
      if (isDxf(o)) {
        if (!(dxfEdit && dxfEdit.o.id === o.id)) {
          if (o.transform) placements.set(o.id, o.transform); else placements.delete(o.id);
        }
        if (!layers.has(o.id)) {
          const layer = drawingLayer(o, dataBase, crs.key, () => placements.get(o.id), hiddenOf(o));
          layers.set(o.id, layer);
          insertLayer(layer);
        } else layers.get(o.id).place();
        continue;
      }
      if (!layers.has(o.id)) {
        const layer = planLayer(o, dataBase, () => drafts.get(o.id));
        layers.set(o.id, layer);
        insertLayer(layer);
      }
      if (o.transform && !(editing && editing.o.id === o.id)) drafts.set(o.id, toDraft(o.transform));
    }
    render();
    const place = new URLSearchParams(location.search).get('place');
    const target = place && canEdit && !editing && !dxfEdit && overlays.find((o) => o.id === place);
    if (target) whenSiteInView(() => (isDxf(target) ? startDxfEdit(place) : startEdit(place)));
  }

  // The map opens on the whole world and then zooms to the site; a first placement is sized
  // to the view, so wait for that.
  function whenSiteInView(go) {
    const check = () => {
      if (map.getView().getResolution() > 20) return false;
      map.un('moveend', check);
      go();
      return true;
    };
    if (!check()) map.on('moveend', check);
  }

  // ---------- editing
  const bar = document.getElementById('plan-edit');
  const rotIn = document.getElementById('plan-rot');
  const widthIn = document.getElementById('plan-width');

  function drawHandles() {
    handles.clear();
    if (!editing) return;
    const { o } = editing;
    const d = drafts.get(o.id);
    const cs = corners(d, o.width, o.height);
    const outline = new Feature(new Polygon([[...cs, cs[0]]]));
    outline.set('role', 'outline');
    handles.addFeature(outline);
    rotIn.value = (((d.theta / D2R) % 360 + 360) % 360).toFixed(1);
    widthIn.value = (o.width * d.k * Math.cos(toLonLat([d.x, d.y])[1] * D2R) * FT_PER_M).toFixed(0);
    if (match) { drawPairs(d, o); return; }
    cs.forEach((c, i) => { const f = new Feature(new Point(c)); f.set('role', 'corner'); f.set('i', i); handles.addFeature(f); });
    // The rotate handle: out from the middle of the top edge, 36 px on screen.
    const res = map.getView().getResolution();
    const top = [(cs[0][0] + cs[1][0]) / 2, (cs[0][1] + cs[1][1]) / 2];
    const up = [Math.sin(d.theta), Math.cos(d.theta)];
    const rot = new Feature(new Point([top[0] + up[0] * 36 * res, top[1] + up[1] * 36 * res]));
    rot.set('role', 'rotate');
    handles.addFeature(rot);
  }

  // ---------- matching points: click a spot on the plan, then where it really is on the map
  const matchBtn = document.getElementById('plan-match');
  const keepK = document.getElementById('plan-keep-width');
  const hint = document.getElementById('plan-edit-hint');
  const pairsEl = document.getElementById('plan-pairs');
  const HINT_DRAG = hint.textContent;
  let match = null; // { pairs: [{ u, v, q }], opacity } — q is null while waiting for the map click

  const groundFt = (d, mapDist) => mapDist * Math.cos(toLonLat([d.x, d.y])[1] * D2R) * FT_PER_M;
  const complete = () => match.pairs.filter((p) => p.q);
  const pending = () => match && match.pairs.length > 0 && !match.pairs.at(-1).q;

  function drawPairs(d, o) {
    const m = planToMap(d, o.width, o.height);
    match.pairs.forEach((p, i) => {
      const at = apply(m, p.u, p.v);
      if (p.q) {
        const link = new Feature(new LineString([at, p.q]));
        link.set('role', 'link');
        handles.addFeature(link);
        const mp = new Feature(new Point(p.q));
        mp.setProperties({ role: 'mp', i, n: i + 1 });
        handles.addFeature(mp);
      }
      const pp = new Feature(new Point(at));
      pp.setProperties({ role: 'pp', i, n: i + 1 });
      handles.addFeature(pp);
    });
  }

  // While picking on the plan it's mostly solid; while picking on the map, mostly clear.
  function showStep() {
    const layer = layers.get(editing.o.id);
    if (pending()) {
      hint.textContent = `Point ${match.pairs.length}: now click where that spot really is on the map (Esc: skip)`;
      layer.setOpacity(0.3);
    } else {
      hint.textContent = complete().length < 2
        ? `Click a sharp, easy-to-find spot on the plan (a building corner, curb return, manhole). ${complete().length ? '1 more point' : '2 points'} needed; far apart works best.`
        : 'Click another spot on the plan to add a point, or drag a dot to fine-tune.';
      layer.setOpacity(Math.max(0.85, match.opacity));
    }
    renderPairs();
  }

  function renderPairs() {
    pairsEl.replaceChildren();
    const done = complete();
    pairsEl.hidden = !match || match.pairs.length === 0;
    if (pairsEl.hidden) return;
    const { o } = editing;
    const d = drafts.get(o.id);
    const m = planToMap(d, o.width, o.height);
    const err = match.pairs.map((p) => (p.q ? groundFt(d, Math.hypot(...apply(m, p.u, p.v).map((c, j) => c - p.q[j]))) : null));
    const params = done.length === 1 ? 2 : keepK.checked ? 3 : 4; // what the fit solves for
    const checked = done.length * 2 > params; // more picks than unknowns: errors mean something
    let worst = -1;
    if (checked) err.forEach((e, i) => { if (e !== null && (worst < 0 || e > err[worst])) worst = i; });
    match.pairs.forEach((p, i) => {
      const chip = document.createElement('span');
      chip.className = 'plan-pair' + (i === worst && done.length >= 3 ? ' worst' : '');
      const b = document.createElement('b');
      b.textContent = String(i + 1);
      const x = document.createElement('button');
      x.textContent = '×';
      x.title = `Remove point ${i + 1}`;
      x.onclick = () => { match.pairs.splice(i, 1); refit(); };
      chip.append(b, p.q ? (checked ? ` off ${err[i].toFixed(1)} ft` : ' matched') : ' waiting for map click', x);
      pairsEl.append(chip);
    });
    const info = document.createElement('span');
    info.className = 'fit';
    if (checked) {
      const rms = Math.sqrt(done.reduce((s, p) => s + err[match.pairs.indexOf(p)] ** 2, 0) / done.length);
      info.textContent = `Best fit, ${done.length} points: average miss ${rms.toFixed(1)} ft.` +
        (done.length >= 3 ? ' Red is the worst; drag its dots or remove it if it was a bad pick.' : '');
    } else if (done.length === 2) {
      info.textContent = 'Two points always line up exactly, so a bad pick can’t show. Add a 3rd to check the fit.';
    } else if (done.length === 1) {
      info.textContent = 'Moved to match point 1.';
    }
    pairsEl.append(info);
    // Close-together picks: a small error at each end turns and scales the whole sheet.
    if (done.length >= 2) {
      const span = Math.max(...done.flatMap((a) => done.map((b) => Math.hypot(a.u - b.u, a.v - b.v))));
      if (span < 0.35 * Math.hypot(o.width, o.height)) {
        const warn = document.createElement('span');
        warn.className = 'warn';
        warn.textContent = 'These points are close together, so small pick errors swing and scale the whole plan. Add points near the far edges of the site.';
        pairsEl.append(warn);
      }
    }
  }

  function refit() {
    const { o } = editing;
    const d = drafts.get(o.id);
    const fit = fitPairs(complete(), o.width, o.height, d, keepK.checked);
    if (fit) Object.assign(d, fit);
    changed();
    showStep();
  }

  function setMatch(on) {
    if (!editing || !!match === on) return;
    const layer = layers.get(editing.o.id);
    if (on) match = { pairs: [], opacity: layer.getOpacity() };
    else { layer.setOpacity(match.opacity); match = null; hint.textContent = HINT_DRAG; pairsEl.hidden = true; }
    // Every click is a pick while matching, so two quick picks mustn't zoom the map.
    map.getInteractions().forEach((i) => { if (i instanceof DoubleClickZoom) i.setActive(!on); });
    matchBtn.setAttribute('aria-pressed', String(on));
    matchBtn.textContent = on ? 'Done matching' : 'Match points';
    if (on) showStep();
    changed();
  }
  matchBtn.onclick = () => setMatch(!match);
  keepK.onchange = () => { if (match && complete().length >= 2) refit(); };

  map.on('click', (e) => {
    if (!editing || !match) return;
    // Waiting for the map spot: it's often right next to the plan dot, so any click counts.
    const onDot = !pending() && map.forEachFeatureAtPixel(e.pixel, (f) => ['pp', 'mp'].includes(f.get('role')), { layerFilter: (l) => l === handleLayer, hitTolerance: 6 });
    if (onDot) return;
    const { o } = editing;
    if (pending()) {
      match.pairs.at(-1).q = e.coordinate;
      refit();
      return;
    }
    const [u, v] = apply(invert(planToMap(drafts.get(o.id), o.width, o.height)), ...e.coordinate);
    if (u < 0 || v < 0 || u > o.width || v > o.height) { hint.textContent = 'That’s off the plan: click a spot on the plan sheet first.'; return; }
    match.pairs.push({ u, v, q: null });
    changed();
    showStep();
  });
  map.getView().on('change:resolution', () => editing && drawHandles());

  // ---------- lining up a DXF plan: click a spot on the drawing, then the same spot on the map
  const toSite = (coord) => conv.inverse(coord);
  const toMap = (site) => conv.forward(site);
  const dxfComplete = () => dxfEdit.pairs.filter((p) => p.to);
  const dxfPending = () => !!dxfEdit && dxfEdit.pairs.length > 0 && !dxfEdit.pairs.at(-1).to;
  // Drawing coordinates under a map coordinate, with the drawing where it is now.
  const drawingAt = (coord) => applySimilarity(invertSimilarity(placements.get(dxfEdit.o.id)), toSite(coord));
  const unitToFt = () => crs?.hToFt ?? 1;

  // Clicks on the drawing snap to its nearest corner or line end within 10 px: picks are sharper.
  function snapOnDrawing(coord) {
    const layer = layers.get(dxfEdit.o.id);
    const tol = 10 * map.getView().getResolution();
    let best = null, bestD = tol;
    const hidden = hiddenOf(dxfEdit.o);
    for (const f of layer.getSource().getFeaturesInExtent([coord[0] - tol, coord[1] - tol, coord[0] + tol, coord[1] + tol])) {
      if (hidden.has(f.get('layer')) || f.get('kind') === 'label') continue;
      const g = f.getGeometry();
      const pts = g.getType() === 'Point' ? [g.getCoordinates()] : g.getCoordinates();
      for (const c of pts) {
        const d = Math.hypot(c[0] - coord[0], c[1] - coord[1]);
        if (d <= bestD) { bestD = d; best = c; }
      }
    }
    return best ?? coord;
  }

  function dxfRefit() {
    const { o } = dxfEdit;
    const done = dxfComplete();
    const cur = placements.get(o.id);
    if (done.length === 0) placements.set(o.id, { ...dxfEdit.start }); // every point removed: back to the start
    else if (done.length === 1) {
      // One pair: move only, keeping the current scale and turn.
      const [p] = done;
      const at = applySimilarity({ ...cur, tx: 0, ty: 0 }, p.from);
      placements.set(o.id, { a: cur.a, b: cur.b, tx: p.to[0] - at[0], ty: p.to[1] - at[1] });
    } else if (done.length >= 2) {
      const fit = fitSimilarity(done.map((p) => ({ from: p.from, to: p.to })));
      if (fit) placements.set(o.id, { a: fit.a, b: fit.b, tx: fit.tx, ty: fit.ty });
    }
    layers.get(o.id).place(true);
    dxfStep();
  }

  function drawDxfPairs() {
    handles.clear();
    if (!dxfEdit) return;
    const s = placements.get(dxfEdit.o.id);
    dxfEdit.pairs.forEach((p, i) => {
      const at = toMap(applySimilarity(s, p.from));
      if (p.to) {
        const q = toMap(p.to);
        const link = new Feature(new LineString([at, q]));
        link.set('role', 'link');
        handles.addFeature(link);
        const mp = new Feature(new Point(q));
        mp.setProperties({ role: 'mp', i, n: i + 1 });
        handles.addFeature(mp);
      }
      const pp = new Feature(new Point(at));
      pp.setProperties({ role: 'pp', i, n: i + 1 });
      handles.addFeature(pp);
    });
  }

  // Errors in feet once there are more picks than the fit has unknowns; the worst one red at 3+.
  function dxfStep() {
    const layer = layers.get(dxfEdit.o.id);
    const done = dxfComplete();
    const need = dxfEdit.before ? 1 : 2; // a new drawing needs its scale and turn from 2 points
    saveBtn.disabled = done.length < need;
    if (dxfPending()) {
      hint.textContent = `Point ${dxfEdit.pairs.length}: now click where that spot really is on the map (Esc: skip)`;
      layer.setOpacity(0.35);
    } else {
      hint.textContent = done.length < 2
        ? `Click a sharp, easy-to-find spot on the drawing (a building corner, curb return, manhole). ${done.length ? '1 more point' : '2 points'} needed; far apart works best.`
        : 'Click another spot on the drawing to add a point, or drag a dot to fine-tune.';
      layer.setOpacity(Math.max(0.9, dxfEdit.opacity));
    }
    drawDxfPairs();
    pairsEl.replaceChildren();
    pairsEl.hidden = dxfEdit.pairs.length === 0;
    if (pairsEl.hidden) return;
    const s = placements.get(dxfEdit.o.id);
    const err = dxfEdit.pairs.map((p) => {
      if (!p.to) return null;
      const at = applySimilarity(s, p.from);
      return Math.hypot(at[0] - p.to[0], at[1] - p.to[1]) * unitToFt();
    });
    const checked = done.length >= 3;
    let worst = -1;
    if (checked) err.forEach((e, i) => { if (e !== null && (worst < 0 || e > err[worst])) worst = i; });
    dxfEdit.pairs.forEach((p, i) => {
      const chip = document.createElement('span');
      chip.className = 'plan-pair' + (i === worst ? ' worst' : '');
      const b = document.createElement('b');
      b.textContent = String(i + 1);
      const x = document.createElement('button');
      x.textContent = '×';
      x.title = `Remove point ${i + 1}`;
      x.onclick = () => { dxfEdit.pairs.splice(i, 1); dxfRefit(); };
      chip.append(b, p.to ? (checked ? ` off ${err[i].toFixed(2)} ft` : ' matched') : ' waiting for map click', x);
      pairsEl.append(chip);
    });
    const info = document.createElement('span');
    info.className = 'fit';
    if (checked) {
      const rms = Math.sqrt(done.reduce((t, p) => t + err[dxfEdit.pairs.indexOf(p)] ** 2, 0) / done.length);
      info.textContent = `Best fit, ${done.length} points: average miss ${rms.toFixed(2)} ft. Red is the worst; drag its dots or remove it if it was a bad pick.`;
    } else if (done.length === 2) {
      info.textContent = 'Two points always line up exactly, so a bad pick can’t show. Add a 3rd to check the fit.';
    } else if (done.length === 1) {
      info.textContent = 'Moved to match point 1.';
    }
    pairsEl.append(info);
    if (done.length >= 2) {
      const k = Math.hypot(s.a, s.b); // site units per drawing unit
      const units = crs?.unit === 'm'
        ? (Math.abs(k - 0.3048) < 0.003 ? 'feet' : null)
        : (Math.abs(k - 3.28084) < 0.03 ? 'meters' : null);
      if (units) {
        const note = document.createElement('span');
        note.className = 'warn';
        note.textContent = `The drawing looks like it is in ${units}. That’s fine: it is scaled to fit.`;
        pairsEl.append(note);
      }
      const bbox = dxfEdit.o.drawing.bbox;
      const span = Math.max(...done.flatMap((a) => done.map((c) => Math.hypot(a.from[0] - c.from[0], a.from[1] - c.from[1]))));
      if (span < 0.35 * Math.hypot(bbox[2] - bbox[0], bbox[3] - bbox[1])) {
        const warn = document.createElement('span');
        warn.className = 'warn';
        warn.textContent = 'These points are close together, so small pick errors swing and scale the whole drawing. Add points near the far edges of the site.';
        pairsEl.append(warn);
      }
    }
  }

  function setEditBar(dxf) {
    for (const el of [rotIn.closest('label'), widthIn.closest('label'), keepK.closest('label'), matchBtn]) el.hidden = dxf;
    saveBtn.disabled = false;
  }

  async function startDxfEdit(id) {
    if (editing) await finishEdit(false);
    if (dxfEdit) await finishDxfEdit(false);
    const o = overlays.find((x) => x.id === id);
    if (!o || !conv) return;
    const layer = layers.get(id);
    await layer.ready;
    const before = placements.get(id) ?? null;
    if (!before) {
      // Not placed yet: at its own scale, with its middle in the middle of the view.
      placements.set(id, provisionalPlacement(o.drawing.bbox, toSite(map.getView().getCenter())));
    }
    dxfEdit = { o, before, start: { ...placements.get(id) }, pairs: [], opacity: layer.getOpacity() };
    layer.setVisible(true);
    layer.place(true);
    handleLayer.setVisible(true);
    map.getInteractions().forEach((i) => { if (i instanceof DoubleClickZoom) i.setActive(false); });
    document.getElementById('plan-edit-name').textContent = o.name || 'Plan';
    setEditBar(true);
    bar.hidden = false;
    dxfStep();
    onEditChange?.(true);
  }

  async function finishDxfEdit(save) {
    if (!dxfEdit) return;
    const { o, before, opacity } = dxfEdit;
    const layer = layers.get(o.id);
    if (save) {
      const s = placements.get(o.id);
      const transform = { a: s.a, b: s.b, tx: s.tx, ty: s.ty, source: 'eye' };
      const res = await fetch(`${dataBase}/overlays/${o.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ transform, checkNeeded: false }),
      });
      if (!res.ok) { alert(`The placement wasn't saved: ${await res.text()}`); return; }
      o.transform = transform;
      o.checkNeeded = false;
    } else if (before) placements.set(o.id, before);
    else placements.delete(o.id);
    dxfEdit = null;
    layer.setOpacity(opacity);
    layer.place();
    map.getInteractions().forEach((i) => { if (i instanceof DoubleClickZoom) i.setActive(true); });
    bar.hidden = true;
    pairsEl.hidden = true;
    hint.textContent = HINT_DRAG;
    setEditBar(false);
    handleLayer.setVisible(false);
    handles.clear();
    if (new URLSearchParams(location.search).has('place')) {
      const u = new URL(location.href);
      u.searchParams.delete('place');
      history.replaceState(null, '', u);
    }
    render();
    onEditChange?.(false);
  }

  map.on('click', (e) => {
    if (!dxfEdit) return;
    const onDot = !dxfPending() && map.forEachFeatureAtPixel(e.pixel, (f) => ['pp', 'mp'].includes(f.get('role')), { layerFilter: (l) => l === handleLayer, hitTolerance: 6 });
    if (onDot) return;
    if (dxfPending()) {
      dxfEdit.pairs.at(-1).to = toSite(e.coordinate);
      dxfRefit();
      return;
    }
    dxfEdit.pairs.push({ from: drawingAt(snapOnDrawing(e.coordinate)), to: null });
    dxfStep();
  });

  function changed() {
    drawHandles();
    layers.get(editing.o.id).changed();
    if (match) renderPairs();
  }

  async function startEdit(id) {
    if (dxfEdit) await finishDxfEdit(false);
    if (editing) await finishEdit(false);
    setEditBar(false);
    const o = overlays.find((x) => x.id === id);
    if (!o) return;
    let d = drafts.get(id);
    if (!d) {
      // First placement: in the middle of the view, 60% of its width, square to the screen.
      const view = map.getView();
      const [x, y] = view.getCenter();
      const [w] = map.getSize();
      d = { x, y, k: (w * 0.6 * view.getResolution()) / o.width, theta: -view.getRotation() };
      drafts.set(id, d);
    }
    editing = { o, before: { ...d } };
    const layer = layers.get(id);
    layer.setVisible(true);
    handleLayer.setVisible(true);
    document.getElementById('plan-edit-name').textContent = o.name || 'Plan';
    bar.hidden = false;
    drawHandles();
    layer.changed();
    onEditChange?.(true);
  }

  async function finishEdit(save) {
    if (!editing) return;
    const { o, before } = editing;
    const d = drafts.get(o.id);
    if (save) {
      const res = await fetch(`${dataBase}/overlays/${o.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ transform: toStored(d) }),
      });
      if (!res.ok) { alert(`The placement wasn't saved: ${await res.text()}`); return; }
      o.transform = toStored(d);
    } else if (o.transform) drafts.set(o.id, before);
    else drafts.delete(o.id);
    if (match) setMatch(false);
    editing = null;
    bar.hidden = true;
    handleLayer.setVisible(false);
    handles.clear();
    if (new URLSearchParams(location.search).has('place')) {
      const u = new URL(location.href);
      u.searchParams.delete('place');
      history.replaceState(null, '', u);
    }
    render();
    layers.get(o.id).changed();
    onEditChange?.(false);
  }

  const saveBtn = document.getElementById('plan-save');
  saveBtn.onclick = () => (dxfEdit ? finishDxfEdit(true) : finishEdit(true));
  document.getElementById('plan-cancel').onclick = () => (dxfEdit ? finishDxfEdit(false) : finishEdit(false));
  rotIn.onchange = () => {
    const v = Number(rotIn.value);
    if (!editing || !Number.isFinite(v)) return;
    drafts.get(editing.o.id).theta = v * D2R;
    changed();
  };
  widthIn.onchange = () => {
    const ft = Number(widthIn.value);
    if (!editing || !(ft > 0)) return;
    const d = drafts.get(editing.o.id);
    const lat = toLonLat([d.x, d.y])[1];
    d.k = ft / FT_PER_M / editing.o.width / Math.cos(lat * D2R);
    if (match && keepK.checked && match.pairs.some((p) => p.q)) refit(); // turn and move to fit at this width
    else changed();
  };

  // Drag inside to move, a corner to scale (about the center), the round handle to rotate.
  let drag = null;
  const inside = (d, o, coord) => {
    const [u, v] = apply(invert(planToMap(d, o.width, o.height)), coord[0], coord[1]);
    return u >= 0 && v >= 0 && u <= o.width && v <= o.height;
  };
  map.addInteraction(new PointerInteraction({
    handleDownEvent(e) {
      if (dxfEdit) {
        if (dxfPending()) return false;
        const hit = map.forEachFeatureAtPixel(e.pixel, (f) => (['pp', 'mp'].includes(f.get('role')) ? f : undefined),
          { layerFilter: (l) => l === handleLayer, hitTolerance: 6 });
        if (!hit) return false;
        drag = { role: hit.get('role'), i: hit.get('i'), dxf: true };
        return true;
      }
      if (!editing) return false;
      const { o } = editing;
      const d = drafts.get(o.id);
      const hit = map.forEachFeatureAtPixel(e.pixel, (f) => (f.get('role') === 'link' || f.get('role') === 'outline' ? undefined : f),
        { layerFilter: (l) => l === handleLayer, hitTolerance: 6 });
      const role = hit?.get('role');
      if (match) {
        // Matching: only the dots drag (to fine-tune a pick); anything else pans the map or clicks.
        if (pending() || (role !== 'pp' && role !== 'mp')) return false;
        drag = { role, i: hit.get('i') };
        return true;
      }
      if (role === 'corner' || role === 'rotate') drag = { role, start: e.coordinate, d0: { ...d } };
      else if (inside(d, o, e.coordinate)) drag = { role: 'move', start: e.coordinate, d0: { ...d } };
      else return false;
      return true;
    },
    handleDragEvent(e) {
      if (drag?.dxf && dxfEdit) {
        const p = dxfEdit.pairs[drag.i];
        if (drag.role === 'mp') { p.to = toSite(e.coordinate); dxfRefit(); return; }
        p.from = drawingAt(e.coordinate); // the drawing holds still until the drag ends
        drawDxfPairs();
        return;
      }
      if (!drag || !editing) return;
      const d = drafts.get(editing.o.id);
      if (drag.role === 'mp') { match.pairs[drag.i].q = e.coordinate; refit(); return; }
      if (drag.role === 'pp') {
        // Re-pick the plan spot; the plan holds still until the drag ends.
        const [u, v] = apply(invert(planToMap(d, editing.o.width, editing.o.height)), ...e.coordinate);
        Object.assign(match.pairs[drag.i], { u, v });
        changed();
        return;
      }
      const { d0, start } = drag;
      const [x, y] = e.coordinate;
      if (drag.role === 'move') { d.x = d0.x + x - start[0]; d.y = d0.y + y - start[1]; }
      else if (drag.role === 'corner') {
        const r0 = Math.hypot(start[0] - d0.x, start[1] - d0.y);
        const r1 = Math.hypot(x - d0.x, y - d0.y);
        if (r0 > 0 && r1 > 0) d.k = d0.k * (r1 / r0);
      } else {
        const a0 = Math.atan2(start[1] - d0.y, start[0] - d0.x);
        const a1 = Math.atan2(y - d0.y, x - d0.x);
        let theta = d0.theta - (a1 - a0); // map angles turn counterclockwise; ours clockwise
        if (e.originalEvent.shiftKey) theta = Math.round(theta / D2R / 15) * 15 * D2R; // Shift: 15° steps
        d.theta = theta;
      }
      changed();
    },
    handleUpEvent() {
      if (drag?.dxf) {
        if (dxfEdit && drag.role === 'pp') dxfRefit();
        drag = null;
        return false;
      }
      if (drag?.role === 'pp' && match.pairs[drag.i].q) refit();
      drag = null;
      return false;
    },
  }));

  // Esc steps back: an unfinished point, then matching, then the whole edit.
  function escape() {
    if (dxfEdit) {
      if (dxfPending()) { dxfEdit.pairs.pop(); dxfStep(); } else finishDxfEdit(false);
      return;
    }
    if (pending()) { match.pairs.pop(); changed(); showStep(); return; }
    if (match) { setMatch(false); return; }
    finishEdit(false);
  }

  load();
  return {
    reload: load,
    editing: () => !!editing || !!dxfEdit,
    cancelEdit: () => (dxfEdit ? finishDxfEdit(false) : finishEdit(false)),
    escape,
  };
}

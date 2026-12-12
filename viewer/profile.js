// Elevation profile along a measurement line, shared by the 2D map and the 3D view.
// Heights come from each flight's DSM (feet), one sample per DSM pixel along every segment.
// Summary numbers (rise, fall, length along the ground) use 1 ft steps, so DSM pixel noise
// does not inflate them.
import { profileAlong } from './volume.js';
import { fmt } from './measure.js';

/**
 * corners: [[x, y, ...], ...] in the site CRS. dsms: [{ dsm, label }] (one, or two in compare).
 * Returns { d: ft along the line (horizontal), x, y (site units), z: [[ft per sample] per DSM], cornerD }.
 */
export async function computeProfile(dsms, corners, crs, { maxSamplesPerSegment = 3000, signal } = {}) {
  const d = [], x = [], y = [], z = dsms.map(() => []), cornerD = [0];
  let offset = 0;
  for (let i = 0; i < corners.length - 1; i++) {
    const a = corners[i], b = corners[i + 1];
    const first = await profileAlong(dsms[0].dsm, a, b, { maxSamples: maxSamplesPerSegment, signal });
    const rest = await Promise.all(dsms.slice(1).map((s) => profileAlong(s.dsm, a, b, { samples: first.length - 1, signal })));
    first.forEach((s, j) => {
      if (j === 0 && i > 0) return; // the corner is the last sample of the previous segment
      d.push(offset + s.d * crs.hToFt);
      x.push(s.x);
      y.push(s.y);
      z[0].push(s.z);
      rest.forEach((r, k) => z[k + 1].push(r[j].z));
    });
    offset += first.at(-1).d * crs.hToFt;
    cornerD.push(offset);
  }
  return { d, x, y, z, cornerD };
}

/** Mean height in each `step`-ft bin (NaN-free bins only), for summary numbers. */
export function binned(d, z, step = 1) {
  const out = [];
  let bin = 0, sum = 0, cnt = 0, dSum = 0;
  const flush = () => { if (cnt) out.push([dSum / cnt, sum / cnt]); sum = cnt = dSum = 0; };
  for (let i = 0; i < d.length; i++) {
    const b = Math.floor(d[i] / step);
    if (b !== bin) { flush(); bin = b; }
    if (Number.isFinite(z[i])) { sum += z[i]; dSum += d[i]; cnt++; }
  }
  flush();
  return out;
}

/** Start, end, lowest, highest, rise, fall and length along the ground (ft) of one profile. */
export function profileStats(d, z, step = 1) {
  const valid = z.map((v, i) => [d[i], v]).filter(([, v]) => Number.isFinite(v));
  if (!valid.length) return null;
  let lo = valid[0], hi = valid[0];
  for (const p of valid) { if (p[1] < lo[1]) lo = p; if (p[1] > hi[1]) hi = p; }
  const bins = binned(d, z, step);
  let rise = 0, fall = 0, ground = 0;
  for (let i = 1; i < bins.length; i++) {
    const dz = bins[i][1] - bins[i - 1][1];
    if (dz > 0) rise += dz; else fall -= dz;
    ground += Math.hypot(bins[i][0] - bins[i - 1][0], dz);
  }
  const horizontal = d.at(-1) - d[0];
  // Bins start and end at bin centers: add the bit of line before the first and after the last.
  if (bins.length) ground += (bins[0][0] - d[0]) + (d.at(-1) - bins.at(-1)[0]);
  return {
    start: valid[0][1], end: valid.at(-1)[1], low: lo[1], lowAt: lo[0], high: hi[1], highAt: hi[0],
    rise, fall, ground, horizontal, gaps: z.length - valid.length,
  };
}

/** CSV text: distance, easting, northing and one elevation column per DSM. Missing heights are blank. */
export function profileCsv(prof, labels, crs) {
  // Header text comes from flight labels: keep a spreadsheet from reading it as a formula,
  // and quote anything that would break the columns (audit F-03).
  const cell = (v) => {
    let t = String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
    return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const head = ['distance_ft', `easting_${crs.label}`, `northing_${crs.label}`, ...labels.map((l) => `elevation_ft_${l}`)];
  const rows = prof.d.map((dd, i) => [dd.toFixed(3), prof.x[i].toFixed(3), prof.y[i].toFixed(3),
    ...prof.z.map((zs) => (Number.isFinite(zs[i]) ? zs[i].toFixed(3) : ''))].join(','));
  return [head.map(cell).join(','), ...rows].join('\n') + '\n';
}

const COLORS = ['#ffcc00', '#4fd1ff'];
let clipSeq = 0;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * The chart's visible stretch [a, b] (ft along the line) after a zoom by `factor` (< 1 zooms in),
 * keeping `anchor` at the same place on screen. Never outside `full`, never shorter than `minSpan`.
 */
export function zoomRange([a, b], [lo, hi], factor, anchor, minSpan = 0) {
  const span = clamp((b - a) * factor, Math.min(minSpan, hi - lo), hi - lo);
  const t = b > a ? clamp((anchor - a) / (b - a), 0, 1) : 0.5;
  const start = clamp(anchor - t * span, lo, hi - span);
  return [start, start + span];
}

/** The visible stretch slid by `delta` ft, stopped at the ends of the line. */
export function panRange([a, b], [lo, hi], delta) {
  const start = clamp(a + delta, lo, hi - (b - a));
  return [start, start + (b - a)];
}

/**
 * Draws the profile into `el` (the #profile panel): an SVG chart, summary numbers and a CSV button.
 * onHover({ x, y, z } | null) moves a marker on the map; onClose hides the panel.
 */
export function renderProfile(el, prof, { title, labels, crs, csvName, onHover, onClose, caution = '' }) {
  // viewBox = the panel's real width in px, so text and lines aren't stretched.
  const W = Math.max(360, (el.clientWidth || 1000) - 24), H = 190, L = 60, R = 12, T = 10, B = 24;
  const all = prof.z.flat().filter(Number.isFinite);
  el.replaceChildren();
  const head = document.createElement('div');
  head.className = 'profile-head';
  const h = document.createElement('strong');
  h.textContent = title;
  const read = document.createElement('span');
  read.className = 'profile-read';
  const csv = document.createElement('button');
  csv.textContent = 'Download CSV';
  csv.onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([profileCsv(prof, labels, crs)], { type: 'text/csv' }));
    a.download = csvName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const close = document.createElement('button');
  close.className = 'd-close';
  close.textContent = '×';
  close.title = 'Close the profile';
  close.setAttribute('aria-label', close.title);
  close.onclick = onClose;
  head.append(h, read, csv, close);
  el.append(head);
  if (!all.length) {
    const p = document.createElement('p');
    p.textContent = 'No elevation data along this line.';
    el.append(p);
    return;
  }
  const full = [prof.d[0], prof.d.at(-1) || 1];
  const minSpan = Math.min(full[1] - full[0], Math.max(2, 4 * (full[1] - full[0]) / Math.max(1, prof.d.length - 1)));
  let range = full.slice(); // the stretch of the line on screen, ft along it
  const zoomed = () => range[1] - range[0] < (full[1] - full[0]) * 0.999;
  const zoomBtn = (text, title, fn) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.onclick = fn;
    return b;
  };
  const mid = () => (range[0] + range[1]) / 2;
  const zoomOut = zoomBtn('−', 'Zoom out', () => setRange(zoomRange(range, full, 1.6, mid(), minSpan)));
  const zoomIn = zoomBtn('+', 'Zoom in', () => setRange(zoomRange(range, full, 1 / 1.6, mid(), minSpan)));
  const reset = zoomBtn('Whole line', 'Show the whole line again', () => setRange(full.slice()));
  csv.before(zoomOut, zoomIn, reset);

  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.classList.add('profile-chart');
  const clipId = `profile-clip-${++clipSeq}`;
  const add = (tag, attrs, parent = svg) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); parent.append(n); return n; };
  const nice = (span) => { const raw = span / 5, p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw); };
  let sx, cursor;
  // First sample at or after `target` ft.
  const indexAt = (target) => {
    let lo = 0, hi = prof.d.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (prof.d[m] < target) lo = m + 1; else hi = m; }
    return lo;
  };

  // Draws the stretch in `range`. Heights are scaled to that stretch, so a zoom shows small changes.
  function draw() {
    const [d0, d1] = range;
    const i0 = Math.max(0, indexAt(d0) - 1), i1 = Math.min(prof.d.length - 1, indexAt(d1) + 1);
    let zmin = Infinity, zmax = -Infinity;
    for (const zz of prof.z) for (let i = i0; i <= i1; i++) { const v = zz[i]; if (Number.isFinite(v)) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; } }
    if (zmin > zmax) for (const v of all) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; } // no heights in this stretch
    const pad = Math.max(0.5, (zmax - zmin) * 0.08);
    zmin -= pad; zmax += pad;
    sx = (d) => L + ((d - d0) / (d1 - d0 || 1)) * (W - L - R);
    const sy = (z) => T + (1 - (z - zmin) / (zmax - zmin)) * (H - T - B);
    svg.replaceChildren();
    add('rect', { x: L, y: T, width: W - L - R, height: H - T - B }, add('clipPath', { id: clipId }));
    // Grid and axis labels: ~5 nice steps each way.
    const zs = nice(zmax - zmin), ds = nice(d1 - d0);
    for (let v = Math.ceil(zmin / zs) * zs; v <= zmax; v += zs) {
      add('line', { x1: L, x2: W - R, y1: sy(v), y2: sy(v), class: 'grid' });
      add('text', { x: L - 6, y: sy(v) + 4, 'text-anchor': 'end', class: 'tick' }).textContent = fmt(v, zs < 1 ? 1 : 0);
    }
    for (let v = Math.ceil(d0 / ds) * ds; v <= d1; v += ds) {
      add('line', { x1: sx(v), x2: sx(v), y1: T, y2: H - B, class: 'grid' });
      add('text', { x: sx(v), y: H - 8, 'text-anchor': 'middle', class: 'tick' }).textContent = `${fmt(v, ds < 1 ? 1 : 0)} ft`;
    }
    for (const c of prof.cornerD.slice(1, -1)) if (c > d0 && c < d1) add('line', { x1: sx(c), x2: sx(c), y1: T, y2: H - B, class: 'corner' });
    // One line per DSM; gaps in the DSM break the line.
    prof.z.forEach((zz, k) => {
      let dAttr = '', pen = false;
      for (let i = i0; i <= i1; i++) {
        const v = zz[i];
        if (!Number.isFinite(v)) { pen = false; continue; }
        dAttr += `${pen ? 'L' : 'M'}${sx(prof.d[i]).toFixed(1)} ${sy(v).toFixed(1)}`;
        pen = true;
      }
      add('path', { d: dAttr, class: 'series', stroke: COLORS[k % COLORS.length], 'vector-effect': 'non-scaling-stroke', 'clip-path': `url(#${clipId})` });
    });
    cursor = add('line', { y1: T, y2: H - B, class: 'cursor', visibility: 'hidden', 'vector-effect': 'non-scaling-stroke' });
    reset.disabled = zoomOut.disabled = !zoomed();
    zoomIn.disabled = range[1] - range[0] <= minSpan * 1.001;
    svg.classList.toggle('zoomed', zoomed());
  }
  function setRange(r) { range = r; draw(); read.textContent = ''; onHover?.(null); }
  draw();
  el.append(svg);

  // Summary per DSM.
  const sum = document.createElement('div');
  sum.className = 'profile-stats';
  prof.z.forEach((zz, k) => {
    const s = profileStats(prof.d, zz);
    if (!s) return;
    const line = document.createElement('div');
    line.style.borderLeftColor = COLORS[k % COLORS.length];
    line.textContent = `${prof.z.length > 1 ? `${labels[k]}: ` : ''}start ${fmt(s.start)} ft · end ${fmt(s.end)} ft · ` +
      `low ${fmt(s.low)} ft at ${fmt(s.lowAt, 1)} ft · high ${fmt(s.high)} ft at ${fmt(s.highAt, 1)} ft · ` +
      `rise ${fmt(s.rise)} ft · fall ${fmt(s.fall)} ft · along the ground ${fmt(s.ground)} ft (horizontal ${fmt(s.horizontal)} ft)` +
      (s.gaps ? ` · ${fmt((100 * s.gaps) / zz.length, 1)}% no data` : '');
    sum.append(line);
  });
  if (caution) {
    const c = document.createElement('div');
    c.className = 'profile-caution';
    c.textContent = caution;
    sum.append(c);
  }
  const note = document.createElement('div');
  note.className = 'profile-note';
  note.textContent = 'Heights from the elevation model (DSM), one sample per pixel. Rise, fall and length along the ground are measured at 1 ft steps, over the whole line. ' +
    'Scroll or pinch on the chart to zoom, drag to slide along the line, double-click for the whole line.';
  sum.append(note);
  el.append(sum);

  // Pointer: the nearest sample is read out; the wheel (or a pinch) zooms on the pointer; a drag
  // slides a zoomed chart along the line; a double-click shows the whole line again.
  const dAt = (clientX) => {
    const r = svg.getBoundingClientRect();
    const vx = ((clientX - r.left) / r.width) * W;
    return range[0] + ((vx - L) / (W - L - R)) * (range[1] - range[0]);
  };
  const perPx = () => (range[1] - range[0]) / ((svg.getBoundingClientRect().width / W) * (W - L - R));
  function hover(clientX) {
    const target = Math.min(range[1], Math.max(range[0], dAt(clientX)));
    const hi = indexAt(target), lo = Math.max(0, hi - 1);
    const i = Math.abs(prof.d[lo] - target) <= Math.abs(prof.d[hi] - target) ? lo : hi;
    cursor.setAttribute('x1', sx(prof.d[i]));
    cursor.setAttribute('x2', sx(prof.d[i]));
    cursor.setAttribute('visibility', 'visible');
    const zText = prof.z.map((zz, k) => `${prof.z.length > 1 ? `${labels[k]} ` : ''}${Number.isFinite(zz[i]) ? `${fmt(zz[i])} ft` : 'no data'}`).join(' · ');
    read.textContent = `${fmt(prof.d[i], 1)} ft: ${zText}`;
    onHover?.({ x: prof.x[i], y: prof.y[i], z: prof.z[0][i] });
  }
  const down = new globalThis.Map(); // pointers held on the chart: id → clientX
  svg.addEventListener('pointerdown', (e) => { down.set(e.pointerId, e.clientX); svg.setPointerCapture?.(e.pointerId); });
  const up = (e) => { down.delete(e.pointerId); };
  svg.addEventListener('pointerup', up);
  svg.addEventListener('pointercancel', up);
  svg.addEventListener('pointermove', (e) => {
    if (down.has(e.pointerId)) {
      const before = [...down.values()];
      down.set(e.pointerId, e.clientX);
      const after = [...down.values()];
      if (after.length === 2) { // pinch: zoom on the point between the two fingers
        const gap0 = Math.abs(before[0] - before[1]), gap1 = Math.abs(after[0] - after[1]);
        if (gap0 > 4 && gap1 > 4) { range = zoomRange(range, full, gap0 / gap1, dAt((after[0] + after[1]) / 2), minSpan); draw(); }
        return;
      }
      if (zoomed() && before[0] !== after[0]) { range = panRange(range, full, (before[0] - after[0]) * perPx()); draw(); }
    }
    hover(e.clientX);
  });
  svg.addEventListener('wheel', (e) => {
    e.preventDefault(); // the chart zooms; the panel doesn't scroll
    if (!e.deltaY) return;
    range = zoomRange(range, full, e.deltaY < 0 ? 0.8 : 1.25, dAt(e.clientX), minSpan);
    draw();
    hover(e.clientX);
  }, { passive: false });
  svg.addEventListener('dblclick', () => setRange(full.slice()));
  svg.addEventListener('pointerleave', () => { cursor.setAttribute('visibility', 'hidden'); read.textContent = ''; onHover?.(null); });
}

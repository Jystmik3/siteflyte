// Stockpile / cut-fill volumes from a DSM Cloud-Optimized GeoTIFF in the SITE CRS.
//
// - The DSM COG must be in the site's projected CRS (for example EPSG:6428, ftUS), so pixel area is
//   exact grid area (resX × resY in the site's units²) and agrees with the 2D area tool.
// - Heights are multiplied by `zScale` to get feet (1 for a PIX4Dmatic DSM in its native ftUS CRS; 1/0.3048
//   for a DSM in meters; 3937/1200 if a DSM was reprojected to a CRS without a vertical datum and GDAL
//   converted heights to meters).
// - Pixel sizes and the polygon's x/y are in the site's horizontal units. `xyScale` turns them into feet
//   (1 for ftUS and ft sites, 1/0.3048 for meters); areas and volumes multiply by `xyScale ** 2`.
// - Convention (same as Pix4D): CUT = material ABOVE the base surface, FILL = space BELOW it.
import { fromUrl } from 'geotiff';
import Delaunator from 'delaunator';

export const US_FT_PER_M = 3937 / 1200;
const FT3_PER_YD3 = 27;

export async function openDsm(url, { zScale = 1, xyScale = 1 } = {}) {
  // geotiff.js's BlockedSource clears its evicted-block list on every fetch, so a read that needs more
  // blocks than the cache holds can come back truncated ("buffer error"). Bigger blocks + a bigger
  // cache keep one volume read inside the cache (256 KB × 512 = up to 128 MB). Bigger blocks also
  // mean fewer range requests, which matters on R2 (billed per request).
  const tiff = await fromUrl(url, { blockSize: 256 * 1024, cacheSize: 512 });
  const count = await tiff.getImageCount();
  const full = await tiff.getImage(0);
  const [ox, oy] = full.getOrigin();
  const levels = [];
  for (let i = 0; i < count; i++) {
    const img = i === 0 ? full : await tiff.getImage(i);
    const [rx, ry] = img.getResolution(full);
    levels.push({ index: i, img, rx: Math.abs(rx), ry: Math.abs(ry), width: img.getWidth(), height: img.getHeight() });
  }
  const nd = full.getGDALNoData();
  return { tiff, levels, ox, oy, zScale, xyScale, nodata: nd ?? NaN };
}

/**
 * DSM heights (ft) at points [[x, y], ...] in the site CRS: the nearest valid pixel within 3 px of the
 * finest level, NaN where there is none. Used to lay 2D markups on the surface in 3D.
 */
export async function sampleHeights(dsm, pts) {
  const L = dsm.levels[0];
  return Promise.all(pts.map(async ([x, y]) => {
    const c = Math.floor((x - dsm.ox) / L.rx), r = Math.floor((dsm.oy - y) / L.ry);
    const c0 = Math.max(0, c - 3), r0 = Math.max(0, r - 3);
    const c1 = Math.min(L.width, c + 4), r1 = Math.min(L.height, r + 4);
    if (c1 <= c0 || r1 <= r0) return NaN;
    const [data] = await L.img.readRasters({ window: [c0, r0, c1, r1], samples: [0] });
    const w = c1 - c0;
    let best = NaN, bestD = Infinity;
    for (let rr = r0; rr < r1; rr++) for (let cc = c0; cc < c1; cc++) {
      const v = data[(rr - r0) * w + (cc - c0)];
      if (!Number.isFinite(v) || v === dsm.nodata) continue;
      const d = (cc - c) ** 2 + (rr - r) ** 2;
      if (d < bestD) { bestD = d; best = v * dsm.zScale; }
    }
    return best;
  }));
}

/**
 * DSM heights along the segment a → b ([x, y] in the site CRS), for draping lines on the surface and for
 * elevation profiles. One sample per finest-level pixel (fewer on long segments: at most `maxSamples`),
 * each the nearest valid pixel within 3 px; z in feet (NaN where there is none). `d` is the horizontal
 * distance from a, in the site's horizontal units. Read in chunks so no single window gets large.
 */
export async function profileAlong(dsm, a, b, { maxSamples = 4000, maxWindowPixels = 2e6, samples } = {}) {
  const L = dsm.levels[0];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  // `samples` fixes the number of steps (so two flights' profiles line up sample for sample).
  const n = samples ?? Math.max(1, Math.min(maxSamples, Math.ceil(len / Math.min(L.rx, L.ry))));
  // Split into k chunks so each chunk's pixel window stays under maxWindowPixels.
  let k = 1;
  while ((Math.abs(dx) / k / L.rx + 8) * (Math.abs(dy) / k / L.ry + 8) > maxWindowPixels && k < n) k *= 2;
  const out = [];
  const per = Math.ceil((n + 1) / k);
  for (let start = 0; start <= n; start += per) {
    const idx = [];
    for (let i = start; i < Math.min(n + 1, start + per); i++) idx.push(i);
    const pts = idx.map((i) => [a[0] + (dx * i) / n, a[1] + (dy * i) / n, (len * i) / n]);
    const cols = pts.map((p) => Math.floor((p[0] - dsm.ox) / L.rx)), rows = pts.map((p) => Math.floor((dsm.oy - p[1]) / L.ry));
    const c0 = Math.max(0, Math.min(...cols) - 3), r0 = Math.max(0, Math.min(...rows) - 3);
    const c1 = Math.min(L.width, Math.max(...cols) + 4), r1 = Math.min(L.height, Math.max(...rows) + 4);
    let data = null;
    if (c1 > c0 && r1 > r0) [data] = await L.img.readRasters({ window: [c0, r0, c1, r1], samples: [0] });
    const w = c1 - c0, h = r1 - r0;
    pts.forEach((p, j) => {
      let z = NaN;
      if (data) {
        const c = cols[j] - c0, r = rows[j] - r0;
        search: for (let rad = 0; rad <= 3; rad++) for (let dr = -rad; dr <= rad; dr++) for (let dc = -rad; dc <= rad; dc++) {
          const cc = c + dc, rr = r + dr;
          if (cc < 0 || rr < 0 || cc >= w || rr >= h) continue;
          const v = data[rr * w + cc];
          if (Number.isFinite(v) && v !== dsm.nodata) { z = v * dsm.zScale; break search; }
        }
      }
      out.push({ x: p[0], y: p[1], d: p[2], z });
    });
  }
  return out;
}

function bboxOf(ring) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const [x, y] of ring) { if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; }
  return { minx, miny, maxx, maxy };
}

export function polygonArea(ring) {
  if (!ring.length) return 0;
  const [ox, oy] = ring[0];
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    s += (p[0] - ox) * (q[1] - oy) - (q[0] - ox) * (p[1] - oy);
  }
  return Math.abs(s / 2);
}

function extendsBeyondRaster(bb, dsm, level) {
  return bb.minx < dsm.ox || bb.maxx > dsm.ox + level.width * level.rx
    || bb.maxy > dsm.oy || bb.miny < dsm.oy - level.height * level.ry;
}

// Base surfaces. Each returns { describe, at(x, y) → elevation ft }.
function makeBase(kind, verts, custom) {
  const zs = verts.map((v) => v[2]);
  if (kind === 'lowest') { const z = Math.min(...zs); return { label: `Lowest vertex ${z.toFixed(2)} ft`, at: () => z }; }
  if (kind === 'highest') { const z = Math.max(...zs); return { label: `Highest vertex ${z.toFixed(2)} ft`, at: () => z }; }
  if (kind === 'average') { const z = zs.reduce((a, b) => a + b, 0) / zs.length; return { label: `Average of vertices ${z.toFixed(2)} ft`, at: () => z }; }
  if (kind === 'custom') {
    if (!Number.isFinite(custom)) throw new Error('Enter a custom base elevation (ft).');
    return { label: `Custom elevation ${custom.toFixed(2)} ft`, at: () => custom };
  }
  if (kind === 'plane') {
    // Least-squares plane z = a + b·dx + c·dy through the vertices (centred for precision).
    const cx = verts.reduce((s, v) => s + v[0], 0) / verts.length, cy = verts.reduce((s, v) => s + v[1], 0) / verts.length;
    let Sxx = 0, Sxy = 0, Syy = 0, Sx = 0, Sy = 0, Sz = 0, Sxz = 0, Syz = 0; const n = verts.length;
    for (const [x0, y0, z] of verts) { const x = x0 - cx, y = y0 - cy; Sxx += x * x; Sxy += x * y; Syy += y * y; Sx += x; Sy += y; Sz += z; Sxz += x * z; Syz += y * z; }
    // Solve [[n,Sx,Sy],[Sx,Sxx,Sxy],[Sy,Sxy,Syy]]·[a,b,c] = [Sz,Sxz,Syz]
    const M = [[n, Sx, Sy, Sz], [Sx, Sxx, Sxy, Sxz], [Sy, Sxy, Syy, Syz]];
    for (let i = 0; i < 3; i++) {
      let p = i; for (let r = i + 1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
      [M[i], M[p]] = [M[p], M[i]];
      for (let r = 0; r < 3; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let c = i; c < 4; c++) M[r][c] -= f * M[i][c]; }
    }
    const a = M[0][3] / M[0][0], b = M[1][3] / M[1][1], c = M[2][3] / M[2][2];
    if (![a, b, c].every(Number.isFinite)) return makeBase('average', verts);
    return { label: 'Best-fit plane through vertices', at: (x, y) => a + b * (x - cx) + c * (y - cy) };
  }
  // 'triangulated' (Pix4D's default): a Delaunay TIN over ALL the polygon's vertices (their convex hull),
  // not a triangulation of the polygon's interior. Verified on a concave stockpile: this
  // reproduces Pix4Dcloud's cut/fill exactly (764.22 / 1.938 yd³); an interior (earcut) triangulation gave 5% less.
  const cx = verts[0][0], cy = verts[0][1];
  const del = Delaunator.from(verts, (v) => v[0] - cx, (v) => v[1] - cy);
  const idx = [];
  for (let t = 0; t < del.triangles.length; t += 3) idx.push([del.triangles[t], del.triangles[t + 1], del.triangles[t + 2]]);
  const tris = idx.map(([i, j, k]) => {
    const A = verts[i], B = verts[j], C = verts[k];
    const det = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
    return { A, B, C, det, minx: Math.min(A[0], B[0], C[0]), maxx: Math.max(A[0], B[0], C[0]), miny: Math.min(A[1], B[1], C[1]), maxy: Math.max(A[1], B[1], C[1]) };
  }).filter((t) => Math.abs(t.det) > 1e-9);
  let last = tris[0];
  const bary = (t, x, y) => {
    const l1 = ((t.B[1] - t.C[1]) * (x - t.C[0]) + (t.C[0] - t.B[0]) * (y - t.C[1])) / t.det;
    const l2 = ((t.C[1] - t.A[1]) * (x - t.C[0]) + (t.A[0] - t.C[0]) * (y - t.C[1])) / t.det;
    return [l1, l2, 1 - l1 - l2];
  };
  const eps = -1e-6;
  const fallback = makeBase('plane', verts);
  return {
    label: `Triangulated (Delaunay, ${tris.length} triangles)`,
    at(x, y) {
      if (last) { const l = bary(last, x, y); if (l[0] >= eps && l[1] >= eps && l[2] >= eps) return l[0] * last.A[2] + l[1] * last.B[2] + l[2] * last.C[2]; }
      for (const t of tris) {
        if (x < t.minx || x > t.maxx || y < t.miny || y > t.maxy) continue;
        const l = bary(t, x, y);
        if (l[0] >= eps && l[1] >= eps && l[2] >= eps) { last = t; return l[0] * t.A[2] + l[1] * t.B[2] + l[2] * t.C[2]; }
      }
      return fallback.at(x, y); // pixel centre a hair outside every triangle (edge rounding)
    },
  };
}

/**
 * @param dsm   result of openDsm
 * @param ring  polygon in site CRS, [[x,y], ...] or [[x,y,z], ...] (open or closed)
 * @param opts  { base: 'triangulated'|'plane'|'lowest'|'highest'|'average'|'custom', custom?: ft, maxPixels?: number,
 *                level?: number, useRingZ?: boolean (take vertex heights from the ring's z), vertexZ?: number[] }
 */
export async function computeVolume(dsm, ringIn, opts = {}) {
  const { base = 'triangulated', custom, maxPixels = 4e6, level } = opts;
  const t0 = performance.now();
  const ring = ringIn.length > 1 && ringIn[0][0] === ringIn.at(-1)[0] && ringIn[0][1] === ringIn.at(-1)[1] ? ringIn.slice(0, -1) : ringIn.slice();
  if (ring.length < 3) throw new Error('A volume needs at least 3 points.');
  const bb = bboxOf(ring);

  // Pick the finest level that keeps the window under maxPixels.
  const L = level != null ? dsm.levels[level]
    : dsm.levels.find((l) => ((bb.maxx - bb.minx) / l.rx) * ((bb.maxy - bb.miny) / l.ry) <= maxPixels) ?? dsm.levels.at(-1);

  // Pixel window covering the polygon (+1 px margin for vertex sampling).
  const c0 = Math.max(0, Math.floor((bb.minx - dsm.ox) / L.rx) - 1);
  const r0 = Math.max(0, Math.floor((dsm.oy - bb.maxy) / L.ry) - 1);
  const c1 = Math.min(L.width, Math.ceil((bb.maxx - dsm.ox) / L.rx) + 1);
  const r1 = Math.min(L.height, Math.ceil((dsm.oy - bb.miny) / L.ry) + 1);
  if (c1 <= c0 || r1 <= r0) throw new Error('The polygon is outside the DSM.');
  const w = c1 - c0, h = r1 - r0;
  const [data] = await L.img.readRasters({ window: [c0, r0, c1, r1], samples: [0] });
  const tRead = performance.now();

  const zs = dsm.zScale;
  const isNo = (v) => !Number.isFinite(v) || v === dsm.nodata;
  const sample = (x, y) => { // nearest valid pixel within 3 px
    const c = Math.floor((x - dsm.ox) / L.rx) - c0, r = Math.floor((dsm.oy - y) / L.ry) - r0;
    for (let rad = 0; rad <= 3; rad++) for (let dr = -rad; dr <= rad; dr++) for (let dc = -rad; dc <= rad; dc++) {
      const cc = c + dc, rr = r + dr; if (cc < 0 || rr < 0 || cc >= w || rr >= h) continue;
      const v = data[rr * w + cc]; if (!isNo(v)) return v * zs;
    }
    return NaN;
  };
  // Vertex heights: sampled from the DSM, unless the caller supplies them (e.g. 3D vertices from Pix4D).
  const verts = ring.map(([x, y, z], i) => [x, y, Number.isFinite(opts.vertexZ?.[i]) ? opts.vertexZ[i] : Number.isFinite(z) && opts.useRingZ ? z : sample(x, y)]);
  const valid = verts.filter((v) => Number.isFinite(v[2]));
  if (base !== 'custom' && valid.length < 3) throw new Error('Too few polygon vertices fall on the DSM.');
  if (valid.length !== verts.length) { const avg = valid.reduce((s, v) => s + v[2], 0) / valid.length; verts.forEach((v) => { if (!Number.isFinite(v[2])) v[2] = avg; }); }
  const B = makeBase(base, verts, custom);

  // Scanline fill: a pixel counts when its centre is inside the polygon.
  let cut = 0, fill = 0, n = 0, nNo = 0, zMin = Infinity, zMax = -Infinity, bMin = Infinity, bMax = -Infinity;
  const xs = [];
  for (let r = 0; r < h; r++) {
    const y = dsm.oy - (r0 + r + 0.5) * L.ry;
    xs.length = 0;
    for (let i = 0; i < ring.length; i++) {
      const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length];
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const cs = Math.max(0, Math.ceil((xs[k] - dsm.ox) / L.rx - 0.5) - c0);
      const ce = Math.min(w - 1, Math.floor((xs[k + 1] - dsm.ox) / L.rx - 0.5) - c0);
      for (let c = cs; c <= ce; c++) {
        n++;
        const v = data[r * w + c];
        if (isNo(v)) { nNo++; continue; }
        const z = v * zs;
        const x = dsm.ox + (c0 + c + 0.5) * L.rx;
        const b = B.at(x, y);
        const d = z - b;
        if (d > 0) cut += d; else fill -= d;
        if (z < zMin) zMin = z; if (z > zMax) zMax = z; if (b < bMin) bMin = b; if (b > bMax) bMax = b;
      }
    }
  }
  if (n === nNo) throw new Error('No valid DSM samples inside the polygon.');
  const xy = dsm.xyScale ?? 1;
  const px = L.rx * L.ry * xy ** 2; // ft² per pixel
  cut *= px; fill *= px;
  return {
    base: B.label,
    cutFt3: cut, fillFt3: fill, netFt3: cut - fill,
    cutYd3: cut / FT3_PER_YD3, fillYd3: fill / FT3_PER_YD3, netYd3: (cut - fill) / FT3_PER_YD3,
    polygonAreaFt2: polygonArea(ring) * xy ** 2, coveredAreaFt2: (n - nNo) * px,
    outsideFootprint: extendsBeyondRaster(bb, dsm, L),
    pixels: n, nodataPixels: nNo, levelIndex: L.index, resolutionFt: L.rx * xy,
    terrain: [zMin, zMax], baseRange: [bMin, bMax], vertices: verts,
    ms: { read: Math.round(tRead - t0), total: Math.round(performance.now() - t0) },
  };
}

/**
 * Surface-to-surface change between two dates inside a polygon: dsmB − dsmA at dsmA's grid (the finest
 * level under maxPixels), dsmB sampled at each pixel centre (nearest pixel of its closest level).
 * Added = where B is above A (material placed), Removed = where B is below A (material taken away).
 * Pixels where either DSM has no data are skipped (reported as coverage).
 */
export async function computeChange(dsmA, dsmB, ringIn, opts = {}) {
  const { maxPixels = 16e6, minChangeFt = 0 } = opts;
  const t0 = performance.now();
  const ring = ringIn.length > 1 && ringIn[0][0] === ringIn.at(-1)[0] && ringIn[0][1] === ringIn.at(-1)[1] ? ringIn.slice(0, -1) : ringIn.slice();
  if (ring.length < 3) throw new Error('A change area needs at least 3 points.');
  const bb = bboxOf(ring);
  const LA = dsmA.levels.find((l) => ((bb.maxx - bb.minx) / l.rx) * ((bb.maxy - bb.miny) / l.ry) <= maxPixels) ?? dsmA.levels.at(-1);
  const LB = dsmB.levels.reduce((best, l) => (Math.abs(l.rx - LA.rx) < Math.abs(best.rx - LA.rx) ? l : best));
  const win = (d, L) => {
    const c0 = Math.max(0, Math.floor((bb.minx - d.ox) / L.rx) - 1);
    const r0 = Math.max(0, Math.floor((d.oy - bb.maxy) / L.ry) - 1);
    const c1 = Math.min(L.width, Math.ceil((bb.maxx - d.ox) / L.rx) + 1);
    const r1 = Math.min(L.height, Math.ceil((d.oy - bb.miny) / L.ry) + 1);
    return { c0, r0, c1, r1, w: c1 - c0, h: r1 - r0 };
  };
  const WA = win(dsmA, LA), WB = win(dsmB, LB);
  if (WA.w <= 0 || WA.h <= 0 || WB.w <= 0 || WB.h <= 0) throw new Error('The polygon is outside one of the DSMs.');
  const [[a], [b]] = await Promise.all([
    LA.img.readRasters({ window: [WA.c0, WA.r0, WA.c1, WA.r1], samples: [0] }),
    LB.img.readRasters({ window: [WB.c0, WB.r0, WB.c1, WB.r1], samples: [0] }),
  ]);
  const tRead = performance.now();
  const bad = (v, d) => !Number.isFinite(v) || v === d.nodata;
  let added = 0, removed = 0, n = 0, nNo = 0, outsidePixels = 0, sumD = 0, dMin = Infinity, dMax = -Infinity;
  const xs = [];
  for (let r = 0; r < WA.h; r++) {
    const y = dsmA.oy - (WA.r0 + r + 0.5) * LA.ry;
    const rb = Math.floor((dsmB.oy - y) / LB.ry) - WB.r0;
    xs.length = 0;
    for (let i = 0; i < ring.length; i++) {
      const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length];
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const cs = Math.max(0, Math.ceil((xs[k] - dsmA.ox) / LA.rx - 0.5) - WA.c0);
      const ce = Math.min(WA.w - 1, Math.floor((xs[k + 1] - dsmA.ox) / LA.rx - 0.5) - WA.c0);
      for (let c = cs; c <= ce; c++) {
        n++;
        const x = dsmA.ox + (WA.c0 + c + 0.5) * LA.rx;
        const cb = Math.floor((x - dsmB.ox) / LB.rx) - WB.c0;
        if (rb < 0 || rb >= WB.h || cb < 0 || cb >= WB.w) { outsidePixels++; continue; }
        const va = a[r * WA.w + c];
        const vb = b[rb * WB.w + cb];
        if (bad(va, dsmA) || bad(vb, dsmB)) { nNo++; continue; }
        const d = vb * dsmB.zScale - va * dsmA.zScale;
        sumD += d; if (d < dMin) dMin = d; if (d > dMax) dMax = d;
        if (Math.abs(d) < minChangeFt) continue;
        if (d > 0) added += d; else removed -= d;
      }
    }
  }
  const xy = dsmA.xyScale ?? 1;
  const px = LA.rx * LA.ry * xy ** 2, valid = n - nNo - outsidePixels;
  if (!valid) throw new Error('No overlapping valid DSM samples inside the polygon.');
  added *= px; removed *= px;
  return {
    addedFt3: added, removedFt3: removed, netFt3: added - removed,
    addedYd3: added / FT3_PER_YD3, removedYd3: removed / FT3_PER_YD3, netYd3: (added - removed) / FT3_PER_YD3,
    polygonAreaFt2: polygonArea(ring) * xy ** 2, comparedAreaFt2: valid * px,
    meanChangeFt: sumD / valid, changeRange: [dMin, dMax],
    outsideFootprint: extendsBeyondRaster(bb, dsmA, LA) || extendsBeyondRaster(bb, dsmB, LB),
    pixels: n, nodataPixels: nNo, resolutionFt: LA.rx * xy,
    ms: { read: Math.round(tRead - t0), total: Math.round(performance.now() - t0) },
  };
}

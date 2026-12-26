// Measuring math and wording shared by the 2D map and the 3D view, so both report the same numbers.
// Points are in the site CRS: [x, y] or [x, y, z], x/y in the site's horizontal units and z in its
// vertical units. Results are in US feet (via crs.hToFt / crs.vToFt). Plain functions, no DOM.

export const fmt = (n, d = 2) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

/** Grid (horizontal) length of a polyline, ft. */
export const planarLength = (pts, hToFt = 1) =>
  hToFt * pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);

/** Plan area of a ring (open or closed), ft². */
export const planarArea = (ring, hToFt = 1) => hToFt ** 2 * Math.abs(ring.reduce((s, p, i) => {
  const q = ring[(i + 1) % ring.length]; return s + p[0] * q[1] - q[0] * p[1];
}, 0) / 2);

const hasZ = (pts) => pts.length > 0 && pts.every((p) => Number.isFinite(p[2]));

/** True 3D length along a polyline whose points all have heights, ft; null otherwise. */
export function slopeLength(pts, crs) {
  if (!hasZ(pts)) return null;
  return pts.slice(1).reduce((s, p, i) => {
    const q = pts[i];
    return s + Math.hypot((p[0] - q[0]) * crs.hToFt, (p[1] - q[1]) * crs.hToFt, (p[2] - q[2]) * crs.vToFt);
  }, 0);
}

/** "Distance: 123.45 ft", plus slope distance and height change when the points have heights. */
export function distanceText(pts, crs) {
  const h = planarLength(pts, crs.hToFt);
  const s = slopeLength(pts, crs);
  if (s === null) return `Distance: ${fmt(h)} ft`;
  const dz = (pts.at(-1)[2] - pts[0][2]) * crs.vToFt;
  const sign = (x) => (x >= 0 ? '+' : '−');
  const grade = h > 0 ? ` · grade ${sign(dz)}${fmt(Math.abs((100 * dz) / h), 1)}%` : '';
  return `Distance: ${fmt(h)} ft (horizontal)\nSlope distance: ${fmt(s)} ft\n` +
    `Height change: ${sign(dz)}${fmt(Math.abs(dz))} ft${grade}`;
}

/**
 * One point's readout: easting and northing in the site's own units, elevation in feet.
 * `zFt` not finite: `noZ` says why (no surface there, or still reading).
 */
export const pointText = (x, y, zFt, units, noZ = 'no surface here') =>
  `X (easting): ${fmt(x, 3)} ${units}\nY (northing): ${fmt(y, 3)} ${units}\n` +
  `Elevation: ${Number.isFinite(zFt) ? `${fmt(zFt, 2)} ft` : noZ}`;

/** "Area: 1,234 ft²  (0.028 ac)\nPerimeter: 140.00 ft" for a ring (open). */
export function areaText(ring, crs) {
  const sqft = planarArea(ring, crs.hToFt);
  const closed = [...ring, ring[0]];
  return `Area: ${fmt(sqft, 0)} ft²  (${fmt(sqft / 43560, 3)} ac)\nPerimeter: ${fmt(planarLength(closed, crs.hToFt))} ft`;
}

/**
 * An Area drawn with the Circle or Rectangle tool: the usual area text, plus the radius and
 * diameter of a circle (the mean distance from its center to the edge) or the two sides of a
 * rectangle (its first two edges). `shape` is 'circle', 'box', or anything else for a plain area.
 */
export function shapeText(shape, ring, crs) {
  const base = areaText(ring, crs);
  const last = ring.at(-1);
  if (ring.length > 1 && last[0] === ring[0][0] && last[1] === ring[0][1]) ring = ring.slice(0, -1); // closed ring
  const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]) * crs.hToFt;
  if (shape === 'circle' && ring.length >= 3) {
    const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length;
    const cy = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    const r = ring.reduce((s, p) => s + len([cx, cy], p), 0) / ring.length;
    return `${base}\nRadius: ${fmt(r)} ft (diameter ${fmt(2 * r)} ft)`;
  }
  if (shape === 'box' && ring.length >= 3) return `${base}\nSides: ${fmt(len(ring[0], ring[1]))} ft × ${fmt(len(ring[1], ring[2]))} ft`;
  return base;
}

function coverageText(result, covered, footprintName) {
  const gaps = [result.outsideFootprint ? `polygon extends beyond ${footprintName}` : '',
    result.nodataPixels ? `${fmt(result.nodataPixels, 0)} NoData sample(s) inside the footprint` : ''].filter(Boolean);
  const area = `Sampled area: ${fmt(covered, 1)} ft² of ${fmt(result.polygonAreaFt2, 1)} ft² requested (pixel estimate)`;
  return gaps.length ? `Partial coverage: ${gaps.join('; ')}. Quantities cover valid samples only.\n${area}\n` : `${area}\n`;
}

// When "full resolution" was asked for an area too large to read at it in the browser.
const cappedText = (r) => (r.capped ? `Computed at ${fmt(r.resolutionFt, 2)} ft pixels: the area is too large for full resolution in the browser.\n` : '');

// ---- Height cautions, from each flight's `heights` facts (crs.js). Flights without them get none.
const datumName = (h) => (!h.datum || h.datum === 'none' ? 'no height datum on record' : h.datum);

/** One line for a single date whose heights look off next to the flight before it; '' otherwise. */
export function suspectText(f) {
  if (f?.heights?.suspect !== true) return '';
  const off = f.heights.offsetFromPreviousFt;
  return Number.isFinite(off)
    ? `Caution: heights on ${f.date} differ from the previous flight by about ${fmt(Math.abs(off), 1)} ft across the site.`
    : `Caution: heights on ${f.date} may not match the previous flight.`;
}

/** One line when two dates may not share a height datum; '' otherwise. */
export function datumCautionText(a, b) {
  const ha = a?.heights, hb = b?.heights;
  const why = [];
  for (const f of [a, b]) {
    if (f?.heights?.suspect === true) {
      const off = f.heights.offsetFromPreviousFt;
      why.push(Number.isFinite(off) ? `${f.date} is about ${fmt(Math.abs(off), 1)} ft off the flight before it` : `${f.date} does not match the flight before it`);
    }
  }
  if (ha && hb) {
    if ((ha.datum ?? 'none') !== (hb.datum ?? 'none')) why.push(`${a.date}: ${datumName(ha)}; ${b.date}: ${datumName(hb)}`);
    else if (!!ha.tagged !== !!hb.tagged) why.push(`only ${(ha.tagged ? a : b).date} has its height datum recorded in the file`);
  }
  return why.length ? `Caution: these two dates may not share a height datum (${why.join('; ')}). Check before relying on the change.` : '';
}

/** The caution line for a result over these flights (one or two), or ''. */
export const heightsCaution = (flights) => (flights.length > 1 ? datumCautionText(flights[0], flights[1]) : suspectText(flights[0]));

/** One volume result (from volume.js computeVolume) for a flight, with its caution line when it has one. */
export const volumeText = (r, f) => {
  const caution = suspectText(f);
  return `${caution ? `${caution}\n` : ''}${dateVolumeText(r, f)}`;
};

const dateVolumeText = (r, f) =>
  `Volume · ${f.date} — ${r.base}\n` +
  cappedText(r) +
  coverageText(r, r.coveredAreaFt2, 'the DSM footprint') +
  `Cut:  ${fmt(r.cutYd3, 1)} yd³  (${fmt(r.cutFt3, 0)} ft³)\n` +
  `Fill: ${fmt(r.fillYd3, 1)} yd³  (${fmt(r.fillFt3, 0)} ft³)\n` +
  `Net:  ${fmt(r.netYd3, 1)} yd³\n` +
  `Terrain ${fmt(r.terrain[0])}–${fmt(r.terrain[1])} ft · base ${fmt(r.baseRange[0])}–${fmt(r.baseRange[1])} ft\n` +
  `${fmt(r.pixels, 0)} px at ${r.resolutionFt.toFixed(3)} ft · ${r.ms.total} ms`;

/** Compare view: the surface change between two dates and each date's own volume. */
export function compareVolumeText(ch, ra, rb, a, b) {
  const d = (x) => `${x >= 0 ? '+' : '−'}${fmt(Math.abs(x), 1)}`;
  const caution = datumCautionText(a, b);
  return (caution ? `${caution}\n` : '') +
    `Surface change ${a.short ?? a.date} → ${b.short ?? b.date} (inside the polygon)\n` +
    cappedText(ch) +
    coverageText(ch, ch.comparedAreaFt2, 'the shared DSM footprint') +
    `Added:   ${fmt(ch.addedYd3, 1)} yd³  (higher on [2])\n` +
    `Removed: ${fmt(ch.removedYd3, 1)} yd³  (lower on [2])\n` +
    `Net:     ${d(ch.netYd3)} yd³\n` +
    `Mean ΔZ ${ch.meanChangeFt >= 0 ? '+' : '−'}${Math.abs(ch.meanChangeFt).toFixed(2)} ft\n\n` +
    `[1] ${dateVolumeText(ra, a)}\n\n[2] ${dateVolumeText(rb, b)}\n\n` +
    (ch.outsideFootprint || ch.nodataPixels || ra.outsideFootprint || ra.nodataPixels || rb.outsideFootprint || rb.nodataPixels
      ? 'Stockpile difference not shown: one or both dates have only partial coverage.'
      : `Stockpile change 1 → 2 (each date on its own base): cut ${d(rb.cutYd3 - ra.cutYd3)} yd³, net ${d(rb.netYd3 - ra.netYd3)} yd³`);
}

/**
 * Vertex heights in feet for computeVolume's `vertexZ`, from points picked in 3D (site vertical
 * units). null when any point has no height, so the DSM is sampled instead (the 2D behavior).
 */
export const vertexZFt = (ring, crs) => (hasZ(ring) ? ring.map((p) => p[2] * crs.vToFt) : null);

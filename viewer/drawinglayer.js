// A DXF plan on the map (WET-75): its linework (lines, points, labels per CAD layer), fetched
// once as gzipped JSON in the drawing's own coordinates and drawn as an OpenLayers vector layer,
// sharp at any zoom. Moving the drawing (a new placement) only recomputes where the vertices go.
// Also the project points view (?coords=1).
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';
import MultiPoint from 'ol/geom/MultiPoint.js';
import LineString from 'ol/geom/LineString.js';
import { Style, Stroke, Fill, Text, Circle as CircleStyle, RegularShape } from 'ol/style.js';
import { boundingExtent } from 'ol/extent.js';
import proj4 from 'proj4';
import { localAffine, scaleAndTurn, labelShows } from './drawings.js';
import { applySimilarity } from './similarity.js';

const D2R = Math.PI / 180;
// White lines (black and white in CAD) get a dark edge so they read over pale concrete too.
const CASING = new Style({ stroke: new Stroke({ color: 'rgba(0,0,0,0.6)', width: 3 }) });
const strokes = new Map();
const lineStyle = (color) => {
  let s = strokes.get(color);
  if (!s) {
    const line = new Style({ stroke: new Stroke({ color, width: 1.5 }) });
    s = color === '#ffffff' ? [CASING, line] : line;
    strokes.set(color, s);
  }
  return s;
};
const dots = new Map();
const pointStyle = (color) => {
  let s = dots.get(color);
  if (!s) {
    s = new Style({ image: new CircleStyle({ radius: 2.5, fill: new Fill({ color }), stroke: new Stroke({ color: 'rgba(0,0,0,0.6)', width: 1 }) }) });
    dots.set(color, s);
  }
  return s;
};

async function fetchLinework(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`linework ${res.status}`);
  const text = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(text);
}

/**
 * The layer for one DXF plan `o` ({ id, drawing: { bbox, layers }, ... }). `getPlacement()` gives
 * its current placement (or null: not drawn); `hidden` is the set of CAD layer names switched
 * off. Call `layer.place(quick)` after the placement changes: quick uses a local affine (exact
 * enough to line things up), otherwise every vertex goes through proj4.
 */
export function drawingLayer(o, dataBase, crsKey, getPlacement, hidden) {
  const source = new VectorSource();
  const colors = new Map((o.drawing?.layers ?? []).map((l) => [l.name, l.color]));
  const bbox = o.drawing?.bbox ?? [0, 0, 0, 0];
  const center = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
  let pieces = null; // [{ feature, flat }]
  let mapPerDrawing = 1;
  let turnDeg = 0;

  const style = (feature, resolution) => {
    const name = feature.get('layer');
    if (hidden.has(name)) return null;
    const color = colors.get(name) ?? '#ffffff';
    const kind = feature.get('kind');
    if (kind === 'line') return lineStyle(color);
    if (kind === 'points') return pointStyle(color);
    const h = feature.get('h');
    if (!labelShows(h, mapPerDrawing, resolution)) return null;
    const px = Math.min(48, (h * mapPerDrawing) / resolution);
    return new Style({
      text: new Text({
        text: feature.get('text'),
        font: `${px.toFixed(1)}px system-ui, sans-serif`,
        textAlign: 'left',
        textBaseline: 'bottom',
        rotation: -(feature.get('rot') + turnDeg) * D2R,
        rotateWithView: true,
        fill: new Fill({ color }),
        stroke: new Stroke({ color: 'rgba(0,0,0,0.7)', width: 3 }),
      }),
    });
  };

  const layer = new VectorLayer({ source, style, declutter: true, zIndex: 3 });

  layer.place = (quick = false) => {
    const placement = getPlacement();
    if (!pieces || !placement) return;
    const m = localAffine(placement, crsKey, center);
    ({ scale: mapPerDrawing, turnDeg } = scaleAndTurn(m));
    let to;
    if (quick) {
      to = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    } else {
      const conv = proj4(crsKey, 'EPSG:3857');
      to = (x, y) => conv.forward(applySimilarity(placement, [x, y]));
    }
    for (const { feature, flat } of pieces) {
      const coords = [];
      for (let i = 0; i < flat.length; i += 2) coords.push(to(flat[i], flat[i + 1]));
      const kind = feature.get('kind');
      if (kind === 'line') feature.setGeometry(new LineString(coords));
      else if (kind === 'points') feature.setGeometry(new MultiPoint(coords));
      else feature.setGeometry(new Point(coords[0]));
    }
    layer.changed();
  };

  layer.ready = fetchLinework(`${dataBase}/overlays/${o.id}/linework`)
    .then((lw) => {
      pieces = [];
      const features = [];
      for (const l of lw.layers) {
        if (!colors.has(l.name)) colors.set(l.name, l.color);
        for (const flat of l.lines) {
          const feature = new Feature({ layer: l.name, kind: 'line' });
          pieces.push({ feature, flat });
          features.push(feature);
        }
        if (l.points.length) {
          const feature = new Feature({ layer: l.name, kind: 'points' });
          pieces.push({ feature, flat: l.points });
          features.push(feature);
        }
        for (const [x, y, h, rot, text] of l.labels) {
          const feature = new Feature({ layer: l.name, kind: 'label', h, rot, text });
          pieces.push({ feature, flat: [x, y] });
          features.push(feature);
        }
      }
      layer.place();
      source.addFeatures(features);
    })
    .catch(() => { pieces = null; });
  return layer;
}

// ---------- project points (?coords=1): shots as circles, the surveyor's points moved onto the site as crosses
const SHOT = new Style({ image: new CircleStyle({ radius: 7, fill: new Fill({ color: 'rgba(34,211,238,0.25)' }), stroke: new Stroke({ color: '#22d3ee', width: 2 }) }) });
const CROSS = new Style({ image: new RegularShape({ points: 4, radius: 8, radius2: 0, angle: Math.PI / 4, stroke: new Stroke({ color: '#f59e0b', width: 2 }) }) });
const pointLabel = (text, bad) => new Style({
  text: new Text({
    text, offsetX: 12, offsetY: -12, textAlign: 'left', font: 'bold 12px system-ui, sans-serif',
    fill: new Fill({ color: bad ? '#fca5a5' : '#fff' }), stroke: new Stroke({ color: '#0b1220', width: 3 }),
  }),
});

/**
 * Shows the site's current project coordinates, if it has any and this is a signed-in staff
 * page. Resolves to the note to show, or null.
 */
export async function showProjectPoints(map, dataBase, crsKey, unitToFt) {
  let current;
  try {
    const res = await fetch(`${dataBase}/project-coords`, { cache: 'no-store' });
    if (!res.ok) return null;
    ({ current } = await res.json());
  } catch { return null; }
  if (!current) return 'This site has no project coordinates yet.';
  const conv = proj4(crsKey, 'EPSG:3857');
  const source = new VectorSource();
  const active = current.pairs.filter((p) => p.on);
  active.forEach((p, i) => {
    const errFt = (current.fit.residuals[i] ?? 0) * unitToFt;
    const shot = new Feature(new Point(conv.forward([p.to[0], p.to[1]])));
    shot.setStyle([SHOT, pointLabel(`${p.name}  ${errFt.toFixed(2)} ft`, errFt > 0.2)]);
    const moved = new Feature(new Point(conv.forward(applySimilarity(current.fit, [p.from[0], p.from[1]]))));
    moved.setStyle(CROSS);
    source.addFeatures([shot, moved]);
  });
  map.addLayer(new VectorLayer({ source, zIndex: 40 }));
  const coords = source.getFeatures().map((f) => f.getGeometry().getCoordinates());
  if (coords.length) map.getView().fit(boundingExtent(coords), { padding: [80, 80, 80, 80], maxZoom: 20 });
  return 'Project coordinates: shots (circles) and the surveyor\u2019s points moved onto the site (crosses).';
}

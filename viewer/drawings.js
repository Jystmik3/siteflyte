// DXF plans (WET-75): the math for putting a drawing on the map. A drawing's linework is in its
// own coordinates; its placement is a similarity onto the site's coordinate system, and proj4
// takes that to the map (EPSG:3857). Plain functions, no DOM, so `node --test` can load it.
// The OpenLayers layer that draws them is drawinglayer.js.
import proj4 from 'proj4';
import { applySimilarity } from './similarity.js';

/** A drawing point (x, y) on the map: the placement, then the site's system to Web Mercator. */
export function toMapCoords(placement, crsKey, x, y) {
  return proj4(crsKey, 'EPSG:3857').forward(applySimilarity(placement, [x, y]));
}

/**
 * Drawing → map as an affine [a, b, c, d, e, f] (X = a·x + c·y + e, Y = b·x + d·y + f), exact at
 * `center` (drawing coordinates) and very close across a site: used while lining a drawing up,
 * when it is redrawn on every pick, and for label size and turn.
 */
export function localAffine(placement, crsKey, center) {
  const conv = proj4(crsKey, 'EPSG:3857');
  const at = (x, y) => conv.forward(applySimilarity(placement, [x, y]));
  const h = 1;
  const [cx, cy] = center;
  const o = at(cx, cy);
  const px = at(cx + h, cy), py = at(cx, cy + h);
  const a = (px[0] - o[0]) / h, b = (px[1] - o[1]) / h, c = (py[0] - o[0]) / h, d = (py[1] - o[1]) / h;
  return [a, b, c, d, o[0] - a * cx - c * cy, o[1] - b * cx - d * cy];
}

/** Map units per drawing unit, and how far the drawing is turned on the map (degrees, counterclockwise). */
export function scaleAndTurn(m) {
  return { scale: Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])), turnDeg: Math.atan2(m[1], m[0]) * 180 / Math.PI };
}

/** A label shows once its letters would be at least 7 px tall. */
export const labelShows = (height, mapPerDrawing, resolution) => (height * mapPerDrawing) / resolution >= 7;

/** Where this browser remembers one layer of one plan being shown or hidden. */
export const layerVisibilityKey = (id, name) => `wdd-plan-layer-${id}-${name}`;

/** An unplaced drawing, at its own scale, with the middle of its box on `center` (site coordinates). */
export function provisionalPlacement(bbox, center) {
  const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2;
  return { a: 1, b: 0, tx: center[0] - cx, ty: center[1] - cy };
}

/** Each pair's error in feet: a fit's residuals are in site units. */
export const pairErrorsFt = (fit, unitToFt) => fit.residuals.map((r) => r * unitToFt);

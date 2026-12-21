// A 2D similarity (move, turn, one scale) fitted to point pairs by least squares. Used to
// work out a site's project coordinates from the surveyor's points and the pilot's shots,
// and to place DXF drawings (WET-75). The viewer has the same math in viewer/similarity.js.
import type { Fit, Similarity, XY } from "./dxf/types";

export function applySimilarity(s: Similarity, p: XY): XY {
  return [s.a * p[0] - s.b * p[1] + s.tx, s.b * p[0] + s.a * p[1] + s.ty];
}

export function invertSimilarity(s: Similarity): Similarity {
  const d = s.a * s.a + s.b * s.b;
  const a = s.a / d;
  const b = -s.b / d;
  return { a, b, tx: -(a * s.tx - b * s.ty), ty: -(b * s.tx + a * s.ty) };
}

/**
 * The similarity taking each `from` onto its `to`. No pairs: null. One pair: a move only.
 * Two or more: move, turn and one scale. `residuals[i]` is how far pair i lands from its
 * `to`, in the target's units. Null when every `from` is the same point.
 */
export function fitSimilarity(pairs: { from: XY; to: XY }[]): Fit | null {
  const n = pairs.length;
  if (n === 0) return null;
  let a = 1;
  let b = 0;
  // Centered on the means first: state plane coordinates run into the millions, and sums of
  // their raw products would lose the digits that matter.
  const mean = (pick: (p: { from: XY; to: XY }) => number) => pairs.reduce((s, p) => s + pick(p), 0) / n;
  const fx = mean((p) => p.from[0]);
  const fy = mean((p) => p.from[1]);
  const gx = mean((p) => p.to[0]);
  const gy = mean((p) => p.to[1]);
  if (n > 1) {
    let sxx = 0;
    let sxy = 0;
    let spp = 0;
    for (const p of pairs) {
      const u = p.from[0] - fx;
      const v = p.from[1] - fy;
      const X = p.to[0] - gx;
      const Y = p.to[1] - gy;
      sxx += u * X + v * Y;
      sxy += u * Y - v * X;
      spp += u * u + v * v;
    }
    if (!(spp > 1e-18)) return null;
    a = sxx / spp;
    b = sxy / spp;
    // Every `to` on one spot (a bad shots file): no usable fit, not a drawing shrunk to a point.
    if (!(Math.hypot(a, b) > 1e-6)) return null;
  }
  // The fit passes through the means: tx, ty from there, computed on centered values so the
  // millions cancel before the products.
  const tx = gx - (a * fx - b * fy);
  const ty = gy - (b * fx + a * fy);
  const s = { a, b, tx, ty };
  const residuals = pairs.map((p) => {
    // (from − mean) turned and scaled, plus the mean of `to`: same point, fewer lost digits.
    const u = p.from[0] - fx;
    const v = p.from[1] - fy;
    const x = a * u - b * v + gx;
    const y = b * u + a * v + gy;
    return Math.hypot(x - p.to[0], y - p.to[1]);
  });
  let rotationDeg = (Math.atan2(b, a) * 180) / Math.PI;
  if (rotationDeg <= -180) rotationDeg += 360;
  if (Object.is(rotationDeg, -0)) rotationDeg = 0;
  return {
    ...s,
    scale: Math.hypot(a, b),
    rotationDeg,
    residuals,
    rms: Math.sqrt(residuals.reduce((t, r) => t + r * r, 0) / n),
  };
}

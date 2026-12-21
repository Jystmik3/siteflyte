// A 2D similarity (move, turn, one scale) fitted to point pairs by least squares: the same
// math as the portal's src/client/lib/similarity.ts (the viewer is a separate package; both
// are pinned by the same test values). x' = a·x − b·y + tx, y' = b·x + a·y + ty.

export function applySimilarity(s, p) {
  return [s.a * p[0] - s.b * p[1] + s.tx, s.b * p[0] + s.a * p[1] + s.ty];
}

export function invertSimilarity(s) {
  const d = s.a * s.a + s.b * s.b;
  const a = s.a / d, b = -s.b / d;
  return { a, b, tx: -(a * s.tx - b * s.ty), ty: -(b * s.tx + a * s.ty) };
}

/**
 * The similarity taking each `from` onto its `to`: { a, b, tx, ty, scale, rotationDeg,
 * residuals, rms }. No pairs, or every `from` on one spot: null. One pair: a move only.
 */
export function fitSimilarity(pairs) {
  const n = pairs.length;
  if (n === 0) return null;
  // Centered first: state plane coordinates run into the millions.
  const mean = (f) => pairs.reduce((s, p) => s + f(p), 0) / n;
  const fx = mean((p) => p.from[0]), fy = mean((p) => p.from[1]);
  const gx = mean((p) => p.to[0]), gy = mean((p) => p.to[1]);
  let a = 1, b = 0;
  if (n > 1) {
    let sxx = 0, sxy = 0, spp = 0;
    for (const p of pairs) {
      const u = p.from[0] - fx, v = p.from[1] - fy, X = p.to[0] - gx, Y = p.to[1] - gy;
      sxx += u * X + v * Y;
      sxy += u * Y - v * X;
      spp += u * u + v * v;
    }
    if (!(spp > 1e-18)) return null;
    a = sxx / spp; b = sxy / spp;
    // Every `to` on one spot (a bad shots file): no usable fit, not a drawing shrunk to a point.
    if (!(Math.hypot(a, b) > 1e-6)) return null;
  }
  const tx = gx - (a * fx - b * fy), ty = gy - (b * fx + a * fy);
  const residuals = pairs.map((p) => {
    const u = p.from[0] - fx, v = p.from[1] - fy;
    return Math.hypot(a * u - b * v + gx - p.to[0], b * u + a * v + gy - p.to[1]);
  });
  let rotationDeg = Math.atan2(b, a) * 180 / Math.PI;
  if (rotationDeg <= -180) rotationDeg += 360;
  if (Object.is(rotationDeg, -0)) rotationDeg = 0;
  return {
    a, b, tx, ty,
    scale: Math.hypot(a, b),
    rotationDeg,
    residuals,
    rms: Math.sqrt(residuals.reduce((t, r) => t + r * r, 0) / n),
  };
}

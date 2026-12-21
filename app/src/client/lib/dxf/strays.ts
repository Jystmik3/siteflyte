// Drawings often carry a few pieces far from everything else (survey points left at 0,0, a
// title block off to one side). They would make the drawing's box huge and spoil placing it,
// so pieces well away from the main body of the drawing are removed.
import type { Linework, LineworkLayer } from "./types";

type Box = [number, number, number, number];

function lineBox(flat: number[]): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < flat.length; i += 2) {
    x0 = Math.min(x0, flat[i]);
    x1 = Math.max(x1, flat[i]);
    y0 = Math.min(y0, flat[i + 1]);
    y1 = Math.max(y1, flat[i + 1]);
  }
  return [x0, y0, x1, y1];
}

const pick = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];

/**
 * The core is the 5th to 95th percentile of the pieces' centers, in x and in y. A piece is
 * kept if its box touches the core grown by D on every side, D being the core's larger side
 * (at least 1). A long line that starts in the drawing is kept wherever it ends.
 */
export function removeStrays(lw: Linework): { linework: Linework; removed: number; bbox: Box } {
  const xs: number[] = [];
  const ys: number[] = [];
  const each = (fn: (box: Box) => void) => {
    for (const l of lw.layers) {
      for (const line of l.lines) fn(lineBox(line));
      for (let i = 0; i < l.points.length; i += 2) fn([l.points[i], l.points[i + 1], l.points[i], l.points[i + 1]]);
      for (const t of l.labels) fn([t[0], t[1], t[0], t[1]]);
    }
  };
  each((b) => {
    xs.push((b[0] + b[2]) / 2);
    ys.push((b[1] + b[3]) / 2);
  });
  if (xs.length === 0) return { linework: lw, removed: 0, bbox: [0, 0, 0, 0] };
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  const core: Box = [pick(xs, 0.05), pick(ys, 0.05), pick(xs, 0.95), pick(ys, 0.95)];
  const d = Math.max(core[2] - core[0], core[3] - core[1], 1);
  const keep: Box = [core[0] - d, core[1] - d, core[2] + d, core[3] + d];
  const inside = (b: Box) => b[2] >= keep[0] && b[0] <= keep[2] && b[3] >= keep[1] && b[1] <= keep[3];

  let removed = 0;
  const bbox: Box = [Infinity, Infinity, -Infinity, -Infinity];
  const grow = (b: Box) => {
    bbox[0] = Math.min(bbox[0], b[0]);
    bbox[1] = Math.min(bbox[1], b[1]);
    bbox[2] = Math.max(bbox[2], b[2]);
    bbox[3] = Math.max(bbox[3], b[3]);
  };
  const layers: LineworkLayer[] = [];
  for (const l of lw.layers) {
    const lines = l.lines.filter((line) => {
      const b = lineBox(line);
      if (!inside(b)) return (removed++, false);
      grow(b);
      return true;
    });
    const points: number[] = [];
    for (let i = 0; i < l.points.length; i += 2) {
      const b: Box = [l.points[i], l.points[i + 1], l.points[i], l.points[i + 1]];
      if (!inside(b)) {
        removed++;
        continue;
      }
      grow(b);
      points.push(l.points[i], l.points[i + 1]);
    }
    const labels = l.labels.filter((t) => {
      const b: Box = [t[0], t[1], t[0], t[1]];
      if (!inside(b)) return (removed++, false);
      grow(b);
      return true;
    });
    if (lines.length || points.length || labels.length) layers.push({ ...l, lines, points, labels });
  }
  return { linework: { v: 1, layers }, removed, bbox };
}

export const straysNote = (removed: number) =>
  `${removed.toLocaleString("en-US")} ${removed === 1 ? "piece" : "pieces"} far from the rest of the drawing ${removed === 1 ? "was" : "were"} removed (often survey points at 0,0).`;

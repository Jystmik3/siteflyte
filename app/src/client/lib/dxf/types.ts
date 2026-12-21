// Shared shapes for DXF drawings and project coordinates (WET-75). The viewer mirrors these
// informally (viewer/drawings.js, viewer/similarity.js): it is a separate package.

export type XY = [number, number];

/** A 2D similarity: x' = a·x − b·y + tx, y' = b·x + a·y + ty (move, turn, one scale). */
export type Similarity = { a: number; b: number; tx: number; ty: number };

/** A similarity worked out from point pairs, with how well each pair agrees. */
export type Fit = Similarity & { scale: number; rotationDeg: number; residuals: number[]; rms: number };

export type LineworkLayer = {
  name: string;
  color: string; // "#rrggbb", already made readable (colors.ts)
  on: boolean; // shown by default
  lines: number[][]; // each polyline flat: [x0, y0, x1, y1, ...], drawing coordinates, 3 decimals
  points: number[]; // flat [x, y, x, y, ...]
  labels: [number, number, number, number, string][]; // [x, y, heightInDrawingUnits, rotationDeg, text]
};
export type Linework = { v: 1; layers: LineworkLayer[] };

export type DrawingMeta = {
  bbox: [number, number, number, number]; // drawing coordinates, after strays
  layers: { name: string; color: string; on: boolean; count: number }[];
  notes: string[]; // plain sentences, shown on Manage
};

/**
 * Where a drawing sits: from drawing coordinates to the site's coordinate system.
 * same: already in the site's system. site: the site's project coordinates. own: its own
 * point pairs. eye: lined up by eye on the map.
 */
export type Placement = Similarity & { source: "same" | "site" | "own" | "eye"; coordsId?: string };

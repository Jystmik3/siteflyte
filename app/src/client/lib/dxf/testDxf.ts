// For tests only: small ASCII DXF files built in code (real drawings stay out of the repo).
type G = [number, string | number];
const out = (groups: G[]) => groups.map(([c, v]) => `${c}\n${v}\n`).join("");
const pt = (code: number, x: number, y: number, z = 0): G[] => [
  [code, x],
  [code + 10, y],
  [code + 20, z],
];

export const line = (layer: string, x1: number, y1: number, x2: number, y2: number): G[] => [
  [0, "LINE"],
  [8, layer],
  ...pt(10, x1, y1),
  ...pt(11, x2, y2),
];

export const lwpolyline = (layer: string, verts: [number, number, number?][], closed = false): G[] => [
  [0, "LWPOLYLINE"],
  [8, layer],
  [90, verts.length],
  [70, closed ? 1 : 0],
  ...verts.flatMap(([x, y, b]): G[] => [[10, x], [20, y], ...(b ? ([[42, b]] as G[]) : [])]),
];

export const arc = (layer: string, cx: number, cy: number, r: number, a0: number, a1: number): G[] => [
  [0, "ARC"],
  [8, layer],
  ...pt(10, cx, cy),
  [40, r],
  [50, a0],
  [51, a1],
];

export const point = (layer: string, x: number, y: number): G[] => [[0, "POINT"], [8, layer], ...pt(10, x, y)];

export const text = (layer: string, x: number, y: number, h: number, rot: number, s: string): G[] => [
  [0, "TEXT"],
  [8, layer],
  ...pt(10, x, y),
  [40, h],
  [1, s],
  [50, rot],
];

export const mtext = (layer: string, x: number, y: number, h: number, s: string): G[] => [
  [0, "MTEXT"],
  [8, layer],
  ...pt(10, x, y),
  [40, h],
  [1, s],
];

export const insert = (layer: string, name: string, x: number, y: number, scale = 1, rot = 0): G[] => [
  [0, "INSERT"],
  [8, layer],
  [2, name],
  ...pt(10, x, y),
  [41, scale],
  [42, scale],
  [50, rot],
];

export const spline = (layer: string, degree: number, knots: number[], ctrl: [number, number][]): G[] => [
  [0, "SPLINE"],
  [8, layer],
  [70, 8],
  [71, degree],
  [72, knots.length],
  [73, ctrl.length],
  [74, 0],
  ...knots.map((k): G => [40, k]),
  ...ctrl.flatMap(([x, y]) => pt(10, x, y)),
];

export const face = (layer: string, corners: [number, number, number][]): G[] => [
  [0, "3DFACE"],
  [8, layer],
  ...corners.flatMap(([x, y, z], i) => pt(10 + i, x, y, z)),
];

export type LayerDef = { name: string; color?: number; off?: boolean; frozen?: boolean };

export function dxf(opts: { layers?: LayerDef[]; blocks?: { name: string; base?: [number, number]; entities: G[][] }[]; entities: G[][] }): string {
  const groups: G[] = [];
  if (opts.layers?.length) {
    groups.push([0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LAYER"], [70, opts.layers.length]);
    for (const l of opts.layers)
      groups.push([0, "LAYER"], [2, l.name], [70, l.frozen ? 1 : 0], [62, (l.color ?? 7) * (l.off ? -1 : 1)], [6, "CONTINUOUS"]);
    groups.push([0, "ENDTAB"], [0, "ENDSEC"]);
  }
  if (opts.blocks?.length) {
    groups.push([0, "SECTION"], [2, "BLOCKS"]);
    for (const b of opts.blocks) {
      groups.push([0, "BLOCK"], [8, "0"], [2, b.name], [70, 0], ...pt(10, b.base?.[0] ?? 0, b.base?.[1] ?? 0), [3, b.name]);
      for (const e of b.entities) groups.push(...e);
      groups.push([0, "ENDBLK"]);
    }
    groups.push([0, "ENDSEC"]);
  }
  groups.push([0, "SECTION"], [2, "ENTITIES"]);
  for (const e of opts.entities) groups.push(...e);
  groups.push([0, "ENDSEC"], [0, "EOF"]);
  return out(groups);
}

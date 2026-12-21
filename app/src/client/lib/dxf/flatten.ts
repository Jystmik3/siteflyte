// Turns a parsed DXF into linework the map can draw: polylines, points and labels per layer,
// in the drawing's own coordinates (2D). Curves are cut into short straight pieces, blocks are
// expanded where they are inserted, and what can't be drawn yet is counted into a note.
import type { IDxf, IEntity } from "dxf-parser";
import { aciToHex, readableColor } from "./colors";
import type { Group, ParsedDxf, RawEntity } from "./read";
import type { Linework, LineworkLayer } from "./types";

/** x' = a·x + c·y + e, y' = b·x + d·y + f */
type M = [number, number, number, number, number, number];
const I: M = [1, 0, 0, 1, 0, 0];
const mul = (p: M, q: M): M => [
  p[0] * q[0] + p[2] * q[1],
  p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3],
  p[1] * q[2] + p[3] * q[3],
  p[0] * q[4] + p[2] * q[5] + p[4],
  p[1] * q[4] + p[3] * q[5] + p[5],
];
const at = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const turnOf = (m: M) => (Math.atan2(m[1], m[0]) * 180) / Math.PI;
const sizeOf = (m: M) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
/** Drawn with its extrusion pointing down (a mirrored object): x runs the other way. */
const MIRROR: M = [-1, 0, 0, 1, 0, 0];

const MAX_STEP = (5 * Math.PI) / 180;
const SAGITTA = 0.1;
const MAX_DEPTH = 16;
const round = (v: number) => Math.round(v * 1000) / 1000 || 0;

/** Points along a circular arc from angle a0, turning by `sweep` (radians, + = counterclockwise). */
function arcPoints(cx: number, cy: number, r: number, a0: number, sweep: number): [number, number][] {
  let step = MAX_STEP;
  if (r > SAGITTA / 2) step = Math.min(step, 2 * Math.acos(Math.max(-1, 1 - SAGITTA / r)));
  const n = Math.min(720, Math.max(1, Math.ceil(Math.abs(sweep) / step)));
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

/** The arc a polyline's bulge makes from p to q (bulge = tan(angle / 4), + = counterclockwise). */
export function bulgePoints(p: [number, number], q: [number, number], bulge: number): [number, number][] {
  const theta = 4 * Math.atan(bulge);
  const c = Math.hypot(q[0] - p[0], q[1] - p[1]);
  if (c === 0 || Math.abs(bulge) < 1e-9) return [p, q];
  const ux = (q[0] - p[0]) / c;
  const uy = (q[1] - p[1]) / c;
  const h = c / 2 / Math.tan(theta / 2);
  const cx = (p[0] + q[0]) / 2 - uy * h;
  const cy = (p[1] + q[1]) / 2 + ux * h;
  const r = Math.hypot(p[0] - cx, p[1] - cy);
  const pts = arcPoints(cx, cy, r, Math.atan2(p[1] - cy, p[0] - cx), theta);
  pts[pts.length - 1] = q;
  return pts;
}

/** A B-spline of `degree` through its control points and knots (de Boor), sampled. */
function splinePoints(ctrl: [number, number][], knots: number[], degree: number): [number, number][] {
  const n = ctrl.length;
  if (n < 2) return ctrl;
  const k = Math.max(1, Math.min(degree || 3, n - 1));
  if (knots.length !== n + k + 1) {
    // No usable knots: clamped and uniform.
    knots = [];
    for (let i = 0; i <= n + k; i++) knots.push(i <= k ? 0 : i >= n ? n - k : i - k);
  }
  const lo = knots[k];
  const hi = knots[n];
  const samples = Math.min(2000, Math.max(16, n * 10));
  const out: [number, number][] = [];
  for (let s = 0; s <= samples; s++) {
    const t = s === samples ? hi : lo + ((hi - lo) * s) / samples;
    let span = k;
    while (span < n - 1 && t >= knots[span + 1]) span++;
    const d = ctrl.slice(span - k, span + 1).map((p) => [p[0], p[1]] as [number, number]);
    for (let r = 1; r <= k; r++) {
      for (let j = k; j >= r; j--) {
        const i = span - k + j;
        const den = knots[i + k + 1 - r] - knots[i];
        const alpha = den === 0 ? 0 : (t - knots[i]) / den;
        d[j] = [(1 - alpha) * d[j - 1][0] + alpha * d[j][0], (1 - alpha) * d[j - 1][1] + alpha * d[j][1]];
      }
    }
    out.push(d[k]);
  }
  return out;
}

/** MTEXT without its formatting codes: "\PLine 2 {\fArial;x}" → "Line 2 x". */
export function plainText(s: string): string {
  return s
    .replace(/\\[Pp]/g, " ")
    .replace(/\\S([^;]*?)[\^/#]([^;]*?);/g, "$1/$2")
    .replace(/\\[ACFHQTWfacFhqtw][^;]*;/g, "")
    .replace(/\\[LlOoKkNX~]/g, (m) => (m === "\\~" ? " " : ""))
    .replace(/\\U\+([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\([\\{}])/g, "$1")
    .replace(/[{}]/g, "")
    .replace(/%%[cC]/g, "Ø")
    .replace(/%%[dD]/g, "°")
    .replace(/%%[pP]/g, "±")
    .replace(/%%[ouOU]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

type Layer = LineworkLayer & { pieces: number };
type Ctx = {
  doc: IDxf;
  layers: Map<string, Layer>;
  counts: { faces: Set<string>; triangles: number; meshes: number; tables: number; images: number; other: number };
};

function layerFor(ctx: Ctx, name: string): Layer {
  let l = ctx.layers.get(name);
  if (!l) {
    const def = ctx.doc.tables?.layer?.layers?.[name];
    const off =
      (def && (def.visible === false || def.frozen === true)) ||
      name.toLowerCase() === "defpoints" ||
      /nplt/i.test(name);
    l = {
      name,
      color: readableColor(aciToHex(def?.colorIndex ?? 7)),
      on: !off,
      lines: [],
      points: [],
      labels: [],
      pieces: 0,
    };
    ctx.layers.set(name, l);
  }
  return l;
}

function addLine(ctx: Ctx, layer: string, m: M, pts: [number, number][], closed = false) {
  if (pts.length < 2) return;
  const flat: number[] = [];
  for (const [x, y] of pts) {
    const [X, Y] = at(m, x, y);
    if (!Number.isFinite(X) || !Number.isFinite(Y)) return;
    flat.push(round(X), round(Y));
  }
  if (closed) flat.push(flat[0], flat[1]);
  const l = layerFor(ctx, layer);
  l.lines.push(flat);
  l.pieces++;
}

function addPoint(ctx: Ctx, layer: string, m: M, x: number, y: number) {
  const [X, Y] = at(m, x, y);
  if (!Number.isFinite(X) || !Number.isFinite(Y)) return;
  const l = layerFor(ctx, layer);
  l.points.push(round(X), round(Y));
  l.pieces++;
}

function addLabel(ctx: Ctx, layer: string, m: M, x: number, y: number, height: number, rotation: number, text: string) {
  const t = plainText(text);
  if (!t) return;
  const [X, Y] = at(m, x, y);
  if (!Number.isFinite(X) || !Number.isFinite(Y)) return;
  const l = layerFor(ctx, layer);
  const rot = ((((rotation || 0) + turnOf(m)) % 360) + 360) % 360;
  l.labels.push([round(X), round(Y), round((height || 1) * sizeOf(m)), round(rot), t.slice(0, 200)]);
  l.pieces++;
}

type P3 = { x: number; y: number; z?: number };
type Any = IEntity & Record<string, unknown>;

/** Group helpers for the raw entities (read.ts). */
function groupsReader(groups: Group[]) {
  let i = 0;
  return {
    /** The value of the next group with this code, from where we are. */
    seek(code: number): number | string | undefined {
      while (i < groups.length) {
        const g = groups[i++];
        if (g[0] === code) return g[1];
      }
      return undefined;
    },
    num(code: number) {
      const v = this.seek(code);
      return typeof v === "number" ? v : Number(v);
    },
    done: () => i >= groups.length,
  };
}

function first(groups: Group[], code: number): number | string | undefined {
  return groups.find((g) => g[0] === code)?.[1];
}

/** A hatch's outlines (the fill itself is left out). */
function hatchOutlines(groups: Group[]): [number, number][][] {
  const start = groups.findIndex((g) => g[0] === 91);
  if (start < 0) return [];
  const r = groupsReader(groups.slice(start));
  const paths = r.num(91);
  const out: [number, number][][] = [];
  for (let p = 0; p < paths && !r.done(); p++) {
    const flag = r.num(92);
    const pts: [number, number][] = [];
    if (flag & 2) {
      const hasBulge = r.num(72);
      const closed = r.num(73);
      const n = r.num(93);
      const verts: { x: number; y: number; b: number }[] = [];
      for (let v = 0; v < n; v++) {
        const x = r.num(10);
        const y = r.num(20);
        const b = hasBulge ? r.num(42) : 0;
        verts.push({ x, y, b });
      }
      for (let v = 0; v < verts.length; v++) {
        const a = verts[v];
        const b = verts[(v + 1) % verts.length];
        if (v === verts.length - 1 && !closed) {
          pts.push([a.x, a.y]);
          break;
        }
        const seg = bulgePoints([a.x, a.y], [b.x, b.y], a.b);
        pts.push(...seg.slice(0, -1));
        if (v === verts.length - 1) pts.push([b.x, b.y]);
      }
    } else {
      const edges = r.num(93);
      for (let e = 0; e < edges; e++) {
        const type = r.num(72);
        if (type === 1) {
          pts.push([r.num(10), r.num(20)], [r.num(11), r.num(21)]);
        } else if (type === 2) {
          const cx = r.num(10);
          const cy = r.num(20);
          const rad = r.num(40);
          let a0 = r.num(50);
          let a1 = r.num(51);
          const ccw = r.num(73);
          if (!ccw) [a0, a1] = [-a0, -a1];
          let sweep = a1 - a0;
          if (ccw) sweep = ((sweep % 360) + 360) % 360 || 360;
          else sweep = -(((-sweep % 360) + 360) % 360 || 360);
          pts.push(...arcPoints(cx, cy, rad, (a0 * Math.PI) / 180, (sweep * Math.PI) / 180));
        } else if (type === 3) {
          const cx = r.num(10);
          const cy = r.num(20);
          const mx = r.num(11);
          const my = r.num(21);
          const ratio = r.num(40);
          const a0 = (r.num(50) * Math.PI) / 180;
          let a1 = (r.num(51) * Math.PI) / 180;
          r.num(73);
          if (a1 <= a0) a1 += 2 * Math.PI;
          pts.push(...ellipsePoints(cx, cy, mx, my, ratio, a0, a1));
        } else if (type === 4) {
          r.num(94);
          r.num(73);
          r.num(74);
          const nk = r.num(95);
          const nc = r.num(96);
          for (let k = 0; k < nk; k++) r.num(40);
          for (let c = 0; c < nc; c++) pts.push([r.num(10), r.num(20)]);
        } else break;
      }
    }
    // Source boundary objects: a count, then their handles.
    if (pts.length > 1) out.push(pts);
  }
  return out;
}

function ellipsePoints(cx: number, cy: number, mx: number, my: number, ratio: number, t0: number, t1: number) {
  const major = Math.hypot(mx, my);
  const ang = Math.atan2(my, mx);
  const minor = major * (ratio || 1);
  let step = MAX_STEP;
  if (major > SAGITTA / 2) step = Math.min(step, 2 * Math.acos(Math.max(-1, 1 - SAGITTA / major)));
  const n = Math.min(720, Math.max(2, Math.ceil(Math.abs(t1 - t0) / step)));
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = t0 + ((t1 - t0) * i) / n;
    const x = major * Math.cos(t);
    const y = minor * Math.sin(t);
    out.push([cx + x * Math.cos(ang) - y * Math.sin(ang), cy + x * Math.sin(ang) + y * Math.cos(ang)]);
  }
  return out;
}

/** Is the object's extrusion pointing down (z < 0)? Read from either form dxf-parser gives. */
const down = (e: Any) => {
  const z = typeof e.extrusionDirectionZ === "number" ? e.extrusionDirectionZ : (e.extrusionDirection as P3 | undefined)?.z;
  return typeof z === "number" && z < 0;
};

function drawEntities(ctx: Ctx, entities: IEntity[], m: M, insertLayer: string | null, depth: number) {
  for (const raw of entities) {
    const e = raw as Any;
    if (e.inPaperSpace) continue;
    if (e.visible === false) continue;
    // Entities on layer 0 inside a block take the layer of the block's insert.
    const layer = insertLayer && (!e.layer || e.layer === "0") ? insertLayer : (e.layer as string) || "0";
    switch (e.type) {
      case "LINE": {
        const v = e.vertices as P3[];
        if (v?.length >= 2) addLine(ctx, layer, m, [[v[0].x, v[0].y], [v[1].x, v[1].y]]);
        break;
      }
      case "LWPOLYLINE":
      case "POLYLINE": {
        if (e.isPolyfaceMesh || e.is3dPolygonMesh) {
          ctx.counts.meshes++;
          ctx.counts.triangles += (e.vertices as Any[]).filter((v) => v.faceA !== undefined && v.faceA !== 0).length;
          break;
        }
        const v = ((e.vertices as (P3 & { bulge?: number; splineControlPoint?: boolean })[]) ?? []).filter(
          (p) => !p.splineControlPoint,
        );
        if (v.length < 2) break;
        const local = down(e) ? mul(m, MIRROR) : m;
        const pts: [number, number][] = [];
        const closed = Boolean(e.shape);
        const last = closed ? v.length : v.length - 1;
        for (let i = 0; i < last; i++) {
          const a = v[i];
          const b = v[(i + 1) % v.length];
          const seg = e.is3dPolyline ? [[a.x, a.y], [b.x, b.y]] as [number, number][] : bulgePoints([a.x, a.y], [b.x, b.y], a.bulge ?? 0);
          pts.push(...(pts.length ? seg.slice(1) : seg));
        }
        addLine(ctx, layer, local, pts);
        break;
      }
      case "ARC":
      case "CIRCLE": {
        const c = e.center as P3;
        const r = e.radius as number;
        if (!c || !(r > 0)) break;
        let a0 = e.type === "CIRCLE" ? 0 : (e.startAngle as number) ?? 0;
        let sweep = e.type === "CIRCLE" ? 2 * Math.PI : ((e.endAngle as number) ?? 0) - a0;
        if (e.type === "ARC") sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
        const local = down(e) ? mul(m, MIRROR) : m;
        addLine(ctx, layer, local, arcPoints(c.x, c.y, r, a0, sweep));
        break;
      }
      case "ELLIPSE": {
        const c = e.center as P3;
        const major = e.majorAxisEndPoint as P3;
        if (!c || !major) break;
        let t0 = (e.startAngle as number) ?? 0;
        let t1 = (e.endAngle as number) ?? 2 * Math.PI;
        if (t1 <= t0) t1 += 2 * Math.PI;
        addLine(ctx, layer, m, ellipsePoints(c.x, c.y, major.x, major.y, e.axisRatio as number, t0, t1));
        break;
      }
      case "SPLINE": {
        const ctrl = ((e.controlPoints as P3[]) ?? []).map((p) => [p.x, p.y] as [number, number]);
        const fit = ((e.fitPoints as P3[]) ?? []).map((p) => [p.x, p.y] as [number, number]);
        if (ctrl.length >= 2) addLine(ctx, layer, m, splinePoints(ctrl, (e.knotValues as number[]) ?? [], e.degreeOfSplineCurve as number));
        else if (fit.length >= 2) addLine(ctx, layer, m, fit);
        break;
      }
      case "POINT": {
        const p = e.position as P3;
        if (p) addPoint(ctx, layer, m, p.x, p.y);
        break;
      }
      case "TEXT": {
        const aligned = ((e.halign as number) || (e.valign as number)) && e.endPoint;
        const p = (aligned ? e.endPoint : e.startPoint) as P3;
        if (p) addLabel(ctx, layer, m, p.x, p.y, e.textHeight as number, e.rotation as number, String(e.text ?? ""));
        break;
      }
      case "MTEXT": {
        const p = e.position as P3;
        const dir = e.directionVector as P3 | undefined;
        const rot = dir ? (Math.atan2(dir.y, dir.x) * 180) / Math.PI : (e.rotation as number);
        if (p) addLabel(ctx, layer, m, p.x, p.y, e.height as number, rot, String(e.text ?? ""));
        break;
      }
      case "ATTRIB": {
        const g = (e as unknown as RawEntity).groups;
        if (Number(first(g, 70) ?? 0) & 1) break; // invisible
        const aligned = Number(first(g, 72) ?? 0) || Number(first(g, 74) ?? 0);
        const x = Number(first(g, aligned ? 11 : 10) ?? first(g, 10));
        const y = Number(first(g, aligned ? 21 : 20) ?? first(g, 20));
        addLabel(ctx, layer, m, x, y, Number(first(g, 40) ?? 1), Number(first(g, 50) ?? 0), String(first(g, 1) ?? ""));
        break;
      }
      case "LEADER": {
        const g = (e as unknown as RawEntity).groups;
        const xs = g.filter((x) => x[0] === 10).map((x) => Number(x[1]));
        const ys = g.filter((x) => x[0] === 20).map((x) => Number(x[1]));
        addLine(ctx, layer, m, xs.map((x, i) => [x, ys[i]] as [number, number]));
        break;
      }
      case "HATCH": {
        for (const path of hatchOutlines((e as unknown as RawEntity).groups)) addLine(ctx, layer, m, path);
        break;
      }
      case "SOLID": {
        const p = ((e.points as P3[]) ?? []).map((q) => [q.x, q.y] as [number, number]);
        // A SOLID's corners run 1, 2, 4, 3 around it.
        if (p.length === 4) addLine(ctx, layer, m, [p[0], p[1], p[3], p[2]], true);
        else if (p.length === 3) addLine(ctx, layer, m, p, true);
        break;
      }
      case "3DFACE": {
        ctx.counts.faces.add(layer);
        const v = (e.vertices as P3[]) ?? [];
        const quad = v.length === 4 && (v[2].x !== v[3].x || v[2].y !== v[3].y || v[2].z !== v[3].z);
        ctx.counts.triangles += quad ? 2 : 1;
        break;
      }
      case "INSERT":
      case "DIMENSION": {
        if (depth >= MAX_DEPTH) break;
        const name = (e.type === "INSERT" ? e.name : e.block) as string;
        const block = name ? ctx.doc.blocks?.[name] : undefined;
        if (!block?.entities?.length) break;
        if (e.type === "DIMENSION") {
          // A dimension's block is drawn where it is, in the drawing's own coordinates.
          drawEntities(ctx, block.entities, m, layer, depth + 1);
          break;
        }
        const pos = (e.position as P3) ?? { x: 0, y: 0 };
        const base = block.position ?? { x: 0, y: 0 };
        const sx = (e.xScale as number) ?? 1;
        const sy = (e.yScale as number) ?? 1;
        const rot = (((e.rotation as number) ?? 0) * Math.PI) / 180;
        const cols = Math.max(1, (e.columnCount as number) ?? 1);
        const rows = Math.max(1, (e.rowCount as number) ?? 1);
        const outer = down(e) ? mul(m, MIRROR) : m;
        for (let ci = 0; ci < Math.min(cols, 100); ci++)
          for (let ri = 0; ri < Math.min(rows, 100); ri++) {
            const dx = ci * ((e.columnSpacing as number) ?? 0);
            const dy = ri * ((e.rowSpacing as number) ?? 0);
            const cos = Math.cos(rot);
            const sin = Math.sin(rot);
            // Move the base point to 0,0, scale, step to this copy of an array, turn, then place.
            const local: M = [
              cos * sx,
              sin * sx,
              -sin * sy,
              cos * sy,
              pos.x + cos * (-base.x * sx + dx) - sin * (-base.y * sy + dy),
              pos.y + sin * (-base.x * sx + dx) + cos * (-base.y * sy + dy),
            ];
            drawEntities(ctx, block.entities, mul(outer, local), layer, depth + 1);
          }
        break;
      }
      case "ATTDEF":
        // An attribute's definition inside a block: its tag, not its value. Skipped.
        break;
      default:
        break;
    }
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

// Entity types read above or skipped on purpose; anything else in ENTITIES is "other".
const KNOWN = new Set([
  "LINE", "LWPOLYLINE", "POLYLINE", "VERTEX", "SEQEND", "ARC", "CIRCLE", "ELLIPSE", "SPLINE", "POINT", "TEXT",
  "MTEXT", "ATTRIB", "ATTDEF", "LEADER", "HATCH", "SOLID", "3DFACE", "INSERT", "DIMENSION", "VIEWPORT",
  "MESH", "ACAD_TABLE", "IMAGE",
]);

export function flattenDxf(doc: ParsedDxf): { linework: Linework; notes: string[] } {
  const ctx: Ctx = {
    doc,
    layers: new Map(),
    counts: { faces: new Set(), triangles: 0, meshes: 0, tables: 0, images: 0, other: 0 },
  };
  drawEntities(ctx, doc.entities ?? [], I, null, 0);
  const counts = doc.counts ?? {};
  ctx.counts.meshes += counts.MESH ?? 0;
  ctx.counts.tables = counts.ACAD_TABLE ?? 0;
  ctx.counts.images = counts.IMAGE ?? 0;
  ctx.counts.other = Object.entries(counts).reduce((s, [k, n]) => (KNOWN.has(k) ? s : s + n), 0);

  const left: string[] = [];
  const surfaces = ctx.counts.faces.size + ctx.counts.meshes;
  if (surfaces)
    left.push(
      `${plural(surfaces, "surface")}${ctx.counts.triangles ? ` (${plural(ctx.counts.triangles, "triangle")})` : ""}, not shown yet`,
    );
  if (ctx.counts.tables) left.push(plural(ctx.counts.tables, "table"));
  if (ctx.counts.images) left.push(plural(ctx.counts.images, "embedded image"));
  if (ctx.counts.other) left.push(`${plural(ctx.counts.other, "other object")} CAD exported without their shapes`);
  const notes = left.length ? [`Left out: ${left.join("; ")}.`] : [];

  const layers: LineworkLayer[] = [...ctx.layers.values()]
    .filter((l) => l.pieces > 0)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ pieces: _, ...l }) => l);
  return { linework: { v: 1, layers }, notes };
}

/** How many pieces (lines, points, labels) a layer holds. */
export const piecesOf = (l: LineworkLayer) => l.lines.length + l.points.length / 2 + l.labels.length;

import { describe, expect, it } from "vitest";
import { flattenDxf, plainText } from "./flatten";
import { BINARY_MESSAGE, NOT_DXF_MESSAGE, readDxf } from "./read";
import { NOTHING_MESSAGE, processDxf } from "./process";
import { arc, dxf, face, insert, line, lwpolyline, mtext, point, spline, text } from "./testDxf";
import type { Linework } from "./types";

function flat(source: string) {
  const r = readDxf(source);
  if (!r.ok) throw new Error(r.error);
  return flattenDxf(r.doc);
}
const layer = (lw: Linework, name: string) => lw.layers.find((l) => l.name === name)!;
const pairs = (f: number[]) => Array.from({ length: f.length / 2 }, (_, i) => [f[2 * i], f[2 * i + 1]]);

describe("reading a DXF", () => {
  it("refuses a binary DXF and a file that isn't one", () => {
    expect(readDxf("AutoCAD Binary DXF\r\n\u001a\u0000...")).toEqual({ ok: false, error: BINARY_MESSAGE });
    expect(readDxf("%PDF-1.7 not a drawing")).toEqual({ ok: false, error: NOT_DXF_MESSAGE });
  });
});

describe("flattening a DXF", () => {
  it("draws lines, and a polyline's bulge as an arc", () => {
    const { linework } = flat(
      dxf({
        entities: [line("C-SITE", 0, 0, 10, 0), lwpolyline("C-CURB", [[0, 0, 1], [10, 0]])],
      }),
    );
    expect(layer(linework, "C-SITE").lines).toEqual([[0, 0, 10, 0]]);
    const curb = pairs(layer(linework, "C-CURB").lines[0]);
    expect(curb[0]).toEqual([0, 0]);
    expect(curb.at(-1)).toEqual([10, 0]);
    // A bulge of 1 is a half circle, turning counterclockwise from (0,0) to (10,0): it dips to (5,-5).
    const mid = curb.reduce((best, p) => (p[1] < best[1] ? p : best));
    expect(mid[0]).toBeCloseTo(5, 2);
    expect(mid[1]).toBeCloseTo(-5, 2);
  });

  it("expands a block where it is inserted: moved, scaled 2 and turned 90°, and two deep", () => {
    const { linework } = flat(
      dxf({
        blocks: [
          { name: "TICK", entities: [line("0", 0, 0, 1, 0)] },
          { name: "PAIR", entities: [insert("0", "TICK", 10, 0)] },
        ],
        entities: [insert("C-SYMB", "TICK", 100, 200, 2, 90), insert("C-SYMB", "PAIR", 0, 0, 1, 0)],
      }),
    );
    const lines = layer(linework, "C-SYMB").lines;
    expect(lines[0][0]).toBeCloseTo(100, 6);
    expect(lines[0][1]).toBeCloseTo(200, 6);
    expect(lines[0][2]).toBeCloseTo(100, 6);
    expect(lines[0][3]).toBeCloseTo(202, 6);
    expect(lines[1]).toEqual([10, 0, 11, 0]);
  });

  it("cuts an arc into pieces no longer than the 5° rule allows, ending exactly on its ends", () => {
    const { linework } = flat(dxf({ entities: [arc("C-SITE", 0, 0, 10, 0, 90)] }));
    const p = pairs(layer(linework, "C-SITE").lines[0]);
    expect(p[0][0]).toBeCloseTo(10, 3);
    expect(p[0][1]).toBeCloseTo(0, 3);
    expect(p.at(-1)![0]).toBeCloseTo(0, 3);
    expect(p.at(-1)![1]).toBeCloseTo(10, 3);
    const maxChord = 2 * 10 * Math.sin((5 * Math.PI) / 180 / 2) + 0.002;
    for (let i = 1; i < p.length; i++) expect(Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1])).toBeLessThanOrEqual(maxChord);
  });

  it("draws a spline from its first control point to its last", () => {
    const { linework } = flat(
      dxf({ entities: [spline("C-SITE", 2, [0, 0, 0, 1, 2, 2, 2], [[0, 0], [5, 10], [10, 0], [15, 5]])] }),
    );
    const p = pairs(layer(linework, "C-SITE").lines[0]);
    expect(p[0]).toEqual([0, 0]);
    expect(p.at(-1)![0]).toBeCloseTo(15, 6);
    expect(p.at(-1)![1]).toBeCloseTo(5, 6);
  });

  it("keeps text and multi-line text as labels, without formatting codes", () => {
    const { linework } = flat(
      dxf({
        entities: [text("C-ANNO", 1, 2, 2.5, 30, "MH-1 RIM 6083.4"), mtext("C-ANNO", 5, 6, 1.5, "Line 1\\PLine 2 {\\fArial|b0;x}")],
      }),
    );
    expect(layer(linework, "C-ANNO").labels).toEqual([
      [1, 2, 2.5, 30, "MH-1 RIM 6083.4"],
      [5, 6, 1.5, 0, "Line 1 Line 2 x"],
    ]);
    expect(plainText("45%%d {\\H0.7x;\\S1/2;}")).toBe("45° 1/2");
  });

  it("switches off layers that don't print, and takes a layer's color", () => {
    const { linework } = flat(
      dxf({
        layers: [
          { name: "C-SITE", color: 1 },
          { name: "C-WORK-NPLT", color: 3 },
          { name: "Defpoints" },
          { name: "C-OLD", frozen: true },
          { name: "C-HIDE", off: true },
        ],
        entities: ["C-SITE", "C-WORK-NPLT", "Defpoints", "C-OLD", "C-HIDE"].map((n) => line(n, 0, 0, 1, 1)),
      }),
    );
    const on = Object.fromEntries(linework.layers.map((l) => [l.name, l.on]));
    expect(on).toEqual({ "C-HIDE": false, "C-OLD": false, "C-SITE": true, "C-WORK-NPLT": false, Defpoints: false });
    expect(layer(linework, "C-SITE").color).toBe("#ff0000");
  });

  it("counts a surface it can't draw yet, and refuses a drawing with nothing else", () => {
    const source = dxf({
      entities: [
        face("SURFACE", [[0, 0, 1], [1, 0, 1], [0, 1, 1], [0, 1, 1]]),
        face("SURFACE", [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 1, 1]]),
      ],
    });
    const { linework, notes } = flat(source);
    expect(linework.layers).toEqual([]);
    expect(notes).toEqual(["Left out: 1 surface (2 triangles), not shown yet."]);
    expect(processDxf(source)).toEqual({
      type: "error",
      error: `${NOTHING_MESSAGE} Left out: 1 surface (2 triangles), not shown yet.`,
    });
  });

  it("describes a drawing: its box, layers with counts, and notes", () => {
    const r = processDxf(dxf({ entities: [line("C-SITE", 0, 0, 10, 5), point("C-PNTS", 2, 2)] }));
    expect(r).toMatchObject({
      type: "done",
      meta: {
        bbox: [0, 0, 10, 5],
        layers: [
          { name: "C-PNTS", count: 1, on: true },
          { name: "C-SITE", count: 1, on: true },
        ],
        notes: [],
      },
    });
  });
});

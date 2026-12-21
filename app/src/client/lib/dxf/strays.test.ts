import { describe, expect, it } from "vitest";
import { removeStrays, straysNote } from "./strays";
import type { Linework } from "./types";

function drawing(cx: number, cy: number, extra: Partial<{ points: number[]; lines: number[][] }> = {}): Linework {
  const lines: number[][] = [];
  for (let i = 0; i < 200; i++) {
    const x = cx + (i % 20) * 25;
    const y = cy + Math.floor(i / 20) * 25;
    lines.push([x, y, x + 20, y + 10]);
  }
  return {
    v: 1,
    layers: [
      { name: "C-SITE", color: "#ffffff", on: true, lines: [...lines, ...(extra.lines ?? [])], points: [], labels: [] },
      { name: "V-PNTS", color: "#ffffff", on: true, lines: [], points: extra.points ?? [], labels: [] },
    ],
  };
}
const zeros = Array.from({ length: 20 }, () => 0);

describe("removing strays", () => {
  it("drops survey points left at 0,0 in a state plane drawing", () => {
    const r = removeStrays(drawing(3_165_000, 1_667_500, { points: zeros }));
    expect(r.removed).toBe(10);
    expect(r.bbox[0]).toBeGreaterThan(3_000_000);
    expect(r.linework.layers.map((l) => l.name)).toEqual(["C-SITE"]);
  });

  it("drops them on a 5000,5000 local grid too", () => {
    const r = removeStrays(drawing(5000, 5000, { points: zeros }));
    expect(r.removed).toBe(10);
    expect(r.bbox[0]).toBeGreaterThanOrEqual(5000);
  });

  it("keeps a long line that starts in the drawing", () => {
    // The drawing is about 495 × 235; this runs three times that far out.
    const r = removeStrays(drawing(5000, 5000, { lines: [[5100, 5100, 5100 + 1500, 5100]] }));
    expect(r.removed).toBe(0);
    expect(r.bbox[2]).toBe(6600);
  });

  it("says what it removed in plain words", () => {
    expect(straysNote(10)).toBe("10 pieces far from the rest of the drawing were removed (often survey points at 0,0).");
    expect(straysNote(1)).toBe("1 piece far from the rest of the drawing was removed (often survey points at 0,0).");
  });
});

import { describe, expect, it } from "vitest";
import { applySimilarity, fitSimilarity, invertSimilarity } from "./similarity";
import type { XY } from "./dxf/types";

const deg = Math.PI / 180;
const known = { a: 1.00028 * Math.cos(0.3 * deg), b: 1.00028 * Math.sin(0.3 * deg), tx: 912.4, ty: -431.7 };
const FROM: XY[] = [
  [3165143.2, 1667772.9],
  [3165480.1, 1667412.4],
  [3164990.7, 1667101.3],
  [3165802.5, 1667990.0],
  [3165300.0, 1667600.0],
];

describe("2D similarity fit", () => {
  it("recovers a known transform", () => {
    const fit = fitSimilarity(FROM.map((from) => ({ from, to: applySimilarity(known, from) })))!;
    expect(fit.scale).toBeCloseTo(1.00028, 9);
    expect(fit.rotationDeg).toBeCloseTo(0.3, 7);
    for (const r of fit.residuals) expect(r).toBeLessThan(1e-6);
  });

  it("fits ground to grid about 0,0", () => {
    const k = 0.99972323;
    const fit = fitSimilarity(FROM.map((from) => ({ from, to: [from[0] * k, from[1] * k] as XY })))!;
    expect(fit.scale).toBeCloseTo(k, 9);
    expect(Math.abs(fit.tx)).toBeLessThan(1e-3);
    expect(Math.abs(fit.ty)).toBeLessThan(1e-3);
    expect(fit.rotationDeg).toBeCloseTo(0, 7);
  });

  it("only moves with one pair", () => {
    const fit = fitSimilarity([{ from: [10, 20], to: [110, 220] }])!;
    expect(fit).toMatchObject({ a: 1, b: 0, tx: 100, ty: 200, scale: 1, rotationDeg: 0 });
    expect(fit.residuals).toEqual([0]);
  });

  it("fits two pairs exactly", () => {
    const fit = fitSimilarity([
      { from: [0, 0], to: [5000, 5000] },
      { from: [100, 0], to: [5000, 5100] },
    ])!;
    for (const r of fit.residuals) expect(r).toBeLessThan(1e-9);
    expect(fit.rotationDeg).toBeCloseTo(90, 9);
  });

  it("shows a bad point in its own residual", () => {
    const pairs = FROM.slice(0, 4).map((from) => ({ from, to: applySimilarity(known, from) }));
    const bad = applySimilarity(known, FROM[4]);
    pairs.push({ from: FROM[4], to: [bad[0] + 2, bad[1]] });
    const fit = fitSimilarity(pairs)!;
    const worst = fit.residuals.indexOf(Math.max(...fit.residuals));
    expect(worst).toBe(4);
    expect(fit.residuals[4]).toBeGreaterThan(1);
  });

  it("inverts so a point round-trips", () => {
    const p: XY = [3165143.2, 1667772.9];
    const back = applySimilarity(invertSimilarity(known), applySimilarity(known, p));
    expect(back[0]).toBeCloseTo(p[0], 6);
    expect(back[1]).toBeCloseTo(p[1], 6);
  });

  it("gives nothing for no pairs, or every from-point on one spot", () => {
    expect(fitSimilarity([])).toBeNull();
    expect(
      fitSimilarity([
        { from: [1, 1], to: [2, 2] },
        { from: [1, 1], to: [3, 3] },
      ]),
    ).toBeNull();
  });

  it("gives nothing when every to-point is on one spot (a drawing would shrink to a point)", () => {
    const zeros: XY = [0, 0];
    expect(
      fitSimilarity([
        { from: [1, 1], to: zeros },
        { from: [5, 2], to: zeros },
        { from: [3, 9], to: zeros },
      ]),
    ).toBeNull();
  });
});

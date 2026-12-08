import { describe, expect, it } from "vitest";
import { clearWhite, keepLineWeight, pdfScale, pyramidLevels } from "@/client/lib/overlay";
import { originalExt, parseNew, parsePyramid, parseTransform, tileIndex } from "./overlays";

// A set of grading sheets as one image: 11406 × 9302 at 300 dpi.
const W = 11406;
const H = 9302;
const levels = pyramidLevels(W, H);
const total = levels.reduce((s, l) => s + l.cols * l.rows, 0);
const pack = (n: number) => Array.from({ length: n }, (_, i) => [i * 100, 100]);

describe("plan pyramid", () => {
  it("halves down to one tile", () => {
    expect(levels[0]).toEqual({ w: 11406, h: 9302, cols: 23, rows: 19 });
    expect(levels.at(-1)).toEqual({ w: 357, h: 291, cols: 1, rows: 1 });
    expect(levels).toHaveLength(6);
    expect(total).toBe(437 + 120 + 30 + 9 + 4 + 1);
  });

  it("accepts the pyramid the browser makes and finds each tile", () => {
    const p = parsePyramid({ tile: 512, format: "webp", levels, tiles: pack(total) }, W, H)!;
    expect(p).not.toBeNull();
    expect(tileIndex(p, 0, 0, 0)).toBe(0);
    expect(tileIndex(p, 0, 22, 18)).toBe(436);
    expect(tileIndex(p, 1, 0, 0)).toBe(437);
    expect(tileIndex(p, 5, 0, 0)).toBe(total - 1);
    expect(tileIndex(p, 0, 23, 0)).toBeNull();
    expect(tileIndex(p, 6, 0, 0)).toBeNull();
  });

  it("refuses a pyramid that doesn't match the image", () => {
    const good = { tile: 512, format: "webp", levels, tiles: pack(total) };
    expect(parsePyramid(good, W + 1, H)).toBeNull();
    expect(parsePyramid({ ...good, levels: levels.slice(0, -1) }, W, H)).toBeNull(); // no one-tile level
    expect(parsePyramid({ ...good, tiles: pack(total - 1) }, W, H)).toBeNull();
    expect(parsePyramid({ ...good, format: "gif" }, W, H)).toBeNull();
    expect(parseNew({ name: "C201-204", width: W, height: H, tiles: good })).toMatchObject({ name: "C201-204", opacity: 70 });
  });

  it("keeps a placement in range and turns rotation into 0–360°", () => {
    expect(parseTransform({ lon: -100.0387, lat: 40.0254, mpp: 0.0254, rotation: -12.5 })).toEqual({
      lon: -100.0387,
      lat: 40.0254,
      mpp: 0.0254,
      rotation: 347.5,
    });
    expect(parseTransform({ lon: -100.0387, lat: 40.0254, mpp: 0, rotation: 0 })).toBeNull();
    expect(parseTransform({ lon: -200, lat: 39.5, mpp: 1, rotation: 0 })).toBeNull();
  });

  it("keeps line weight on smaller levels but leaves full size and solid fills alone", () => {
    const px = () => new Uint8ClampedArray([0, 0, 0, 60, 0, 0, 0, 255, 0, 0, 0, 0]);
    const full = px();
    keepLineWeight(full, 0);
    expect([full[3], full[7], full[11]]).toEqual([60, 255, 0]);
    const small = px();
    keepLineWeight(small, 4); // 4× at most
    expect([small[3], small[7], small[11]]).toEqual([240, 255, 0]);
  });

  it("keeps a PDF, PNG or JPG as the original, and nothing else", () => {
    expect(originalExt("application/pdf")).toBe("pdf");
    expect(originalExt("image/jpeg; charset=binary")).toBe("jpg");
    expect(originalExt("image/png")).toBe("png");
    expect(originalExt("image/gif")).toBeNull();
    expect(originalExt("text/html")).toBeNull();
  });

  it("draws PDF sheets at 300 dpi unless the canvas would be too big", () => {
    const pt = (inches: number) => inches * 72;
    // 36 × 24 in (ARCH D): 300 dpi fits (10800 × 7200 px).
    expect(pdfScale(pt(36), pt(24)) * 72).toBeCloseTo(300);
    // 48 × 36 in (ARCH E): 300 dpi would be 155 MP, so it drops to 100 MP (about 241 dpi).
    const e = pdfScale(pt(48), pt(36));
    expect(pt(48) * e * pt(36) * e).toBeLessThanOrEqual(100e6 + 1);
    expect(e * 72).toBeGreaterThan(230);
    // A long strip: no side over 16000 px.
    expect(pt(120) * pdfScale(pt(120), pt(6))).toBeLessThanOrEqual(16000.001);
  });

  it("makes a white background clear but keeps the lines", () => {
    // white paper, a black line, a red line, faint paper noise
    const px = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 200, 30, 30, 255, 250, 250, 250, 255]);
    clearWhite(px);
    expect(px[3]).toBe(0);
    expect([...px.slice(4, 8)]).toEqual([0, 0, 0, 255]);
    expect([...px.slice(8, 12)]).toEqual([193, 0, 0, 225]); // still red, nearly solid
    expect(px[15]).toBe(0);
  });

  it("keeps a shrunk line black, not gray (same as clearing first, then shrinking)", () => {
    // A 1-pixel black line shrunk 2:1 onto white paper averages to mid gray.
    const shrunk = new Uint8ClampedArray([128, 128, 128, 255]);
    clearWhite(shrunk);
    expect([...shrunk]).toEqual([0, 0, 0, 127]); // black at half strength, as if clear paper had been shrunk
    keepLineWeight(shrunk, 1); // and the smaller levels make it more solid again
    expect(shrunk[3]).toBe(203);
  });
});

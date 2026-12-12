import { describe, expect, it } from "vitest";
import {
  DEFAULT_BUDGET,
  imageSize,
  IOS_CANVAS_PIXELS,
  isIOS,
  jpegSize,
  pdfPixelBudget,
  pdfRenderScale,
  pixelBudget,
  pngSize,
  SMALL_BUDGET,
  tooBig,
} from "./planSize";

const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const be32 = (n: number) => [
  (n >>> 24) & 0xff,
  (n >> 16) & 0xff,
  (n >> 8) & 0xff,
  n & 0xff,
];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

function png(width: number, height: number) {
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...be32(13),
    ...ascii("IHDR"),
    ...be32(width),
    ...be32(height),
    8,
    6,
    0,
    0,
    0, // depth, color type, compression, filter, interlace
    0,
    0,
    0,
    0, // CRC (not checked)
  ]);
}

/** A segment: marker, length, body. */
const seg = (marker: number, body: number[]) => [
  0xff,
  marker,
  ...be16(body.length + 2),
  ...body,
];
const sof = (marker: number, width: number, height: number) =>
  seg(marker, [
    8,
    ...be16(height),
    ...be16(width),
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ]);
const app0 = seg(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const dht = seg(0xc4, [0, ...new Array(16).fill(0)]);
const sos = seg(0xda, [1, 1, 0, 0, 63, 0]);

/** EXIF APP1 with only an orientation tag, little- or big-endian. */
function exif(orientation: number, le: boolean) {
  const u16 = (n: number) => (le ? [n & 0xff, n >> 8] : be16(n));
  const u32 = (n: number) => (le ? be32(n).reverse() : be32(n));
  const tiff = [
    ...(le ? ascii("II") : ascii("MM")),
    ...u16(42),
    ...u32(8),
    ...u16(1), // one entry
    ...u16(0x0112),
    ...u16(3),
    ...u32(1),
    ...u16(orientation),
    0,
    0,
    ...u32(0),
  ];
  return seg(0xe1, [...ascii("Exif"), 0, 0, ...tiff]);
}

const jpeg = (...parts: number[][]) =>
  new Uint8Array([0xff, 0xd8, ...parts.flat(), 0xff, 0xd9]);

describe("PNG header", () => {
  it("reads width and height from IHDR", () => {
    expect(pngSize(png(11406, 9302))).toEqual({
      type: "png",
      width: 11406,
      height: 9302,
    });
  });
  it("reads sizes past 2^31 without going negative", () => {
    expect(pngSize(png(0x80000001, 2))?.width).toBe(0x80000001);
  });
  it("is null when cut short, not a PNG, or zero-sized", () => {
    expect(pngSize(png(100, 100).slice(0, 20))).toBeNull();
    expect(pngSize(new Uint8Array(30))).toBeNull();
    expect(pngSize(png(0, 100))).toBeNull();
  });
});

describe("JPEG header", () => {
  it("reads a baseline frame after JFIF and a Huffman table", () => {
    expect(jpegSize(jpeg(app0, dht, sof(0xc0, 6000, 4000), sos))).toEqual({
      type: "jpeg",
      width: 6000,
      height: 4000,
    });
  });
  it("reads a progressive frame (SOF2)", () => {
    expect(jpegSize(jpeg(app0, sof(0xc2, 8000, 5000), sos))).toMatchObject({
      width: 8000,
      height: 5000,
    });
  });
  it("skips fill bytes before a marker", () => {
    const b = jpeg(app0, [0xff, 0xff, 0xff], sof(0xc0, 300, 200));
    expect(jpegSize(b)).toMatchObject({ width: 300, height: 200 });
  });
  it("swaps width and height for an EXIF rotation of 90° (either byte order)", () => {
    for (const le of [true, false]) {
      expect(jpegSize(jpeg(exif(6, le), sof(0xc0, 6000, 4000)))).toMatchObject({
        width: 4000,
        height: 6000,
      });
      expect(jpegSize(jpeg(exif(8, le), sof(0xc0, 6000, 4000)))).toMatchObject({
        width: 4000,
        height: 6000,
      });
      expect(jpegSize(jpeg(exif(3, le), sof(0xc0, 6000, 4000)))).toMatchObject({
        width: 6000,
        height: 4000,
      });
    }
  });
  it("ignores an EXIF block that is cut short", () => {
    const broken = exif(6, true).slice(0, 14);
    broken[3] = broken.length - 2; // length matches what is there
    expect(jpegSize(jpeg(broken, sof(0xc0, 600, 400)))).toMatchObject({
      width: 600,
      height: 400,
    });
  });
  it("is null when the bytes stop before the frame header", () => {
    const whole = jpeg(app0, sof(0xc0, 6000, 4000));
    expect(jpegSize(whole.slice(0, 2 + app0.length + 5))).toBeNull();
    expect(jpegSize(whole.slice(0, 10))).toBeNull();
  });
  it("is null when image data comes first, the height is left for later, or it isn't a JPEG", () => {
    expect(jpegSize(jpeg(app0, sos, sof(0xc0, 10, 10)))).toBeNull();
    expect(jpegSize(jpeg(sof(0xc0, 6000, 0)))).toBeNull();
    expect(jpegSize(png(10, 10))).toBeNull();
  });
});

describe("imageSize", () => {
  it("tells PNG and JPEG apart", () => {
    expect(imageSize(png(5, 6))?.type).toBe("png");
    expect(imageSize(jpeg(sof(0xc0, 5, 6)))?.type).toBe("jpeg");
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe("pixel budget", () => {
  const mac = {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    platform: "MacIntel",
    maxTouchPoints: 0,
  };
  it("is 60 MP on a computer, also when the browser doesn't say its memory", () => {
    expect(pixelBudget({ ...mac, deviceMemory: 8 })).toBe(DEFAULT_BUDGET);
    expect(pixelBudget(mac)).toBe(DEFAULT_BUDGET);
  });
  it("is 24 MP with 4 GB or less", () => {
    expect(pixelBudget({ deviceMemory: 4 })).toBe(SMALL_BUDGET);
    expect(pixelBudget({ deviceMemory: 2 })).toBe(SMALL_BUDGET);
  });
  it("is 24 MP on an iPhone and on an iPad that says it is a Mac", () => {
    expect(
      isIOS({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      }),
    ).toBe(true);
    expect(isIOS({ ...mac, maxTouchPoints: 5 })).toBe(true);
    expect(pixelBudget({ ...mac, maxTouchPoints: 5 })).toBe(SMALL_BUDGET);
    expect(isIOS(mac)).toBe(false);
  });
  it("caps a PDF page at Safari's canvas limit on iOS", () => {
    expect(pdfPixelBudget({ ...mac, maxTouchPoints: 5 })).toBe(
      IOS_CANVAS_PIXELS,
    );
    expect(pdfPixelBudget({ deviceMemory: 2 })).toBe(SMALL_BUDGET);
    expect(pdfPixelBudget(mac)).toBe(DEFAULT_BUDGET);
  });
});

describe("tooBig", () => {
  it("is null within the budget", () => {
    expect(tooBig("a.png", 6000, 4000, 24e6)).toBeNull();
  });
  it("says the size found, the limit, and what to do", () => {
    const m = tooBig("C201.png", 11406, 9302, 60e6)!;
    expect(m).toContain("11,406 × 9,302 px");
    expect(m).toContain("106 megapixels");
    expect(m).toContain("up to 60 megapixels");
    expect(m).toContain("lower resolution");
  });
});

describe("pdfRenderScale", () => {
  const pt = (inches: number) => inches * 72;
  it("keeps 300 dpi when the page fits", () => {
    // 24 × 18 in at 300 dpi: 7200 × 5400 = 38.9 MP.
    const r = pdfRenderScale(pt(24), pt(18), 300, 60e6, 16000);
    expect(r).toMatchObject({ dpi: 300, reduced: false });
  });
  it("lowers the dpi to fit the budget and says so", () => {
    // 36 × 24 in at 300 dpi would be 77.8 MP.
    const r = pdfRenderScale(pt(36), pt(24), 300, 60e6, 16000);
    expect(r.reduced).toBe(true);
    expect(r.dpi).toBe(263);
    expect(pt(36) * r.scale * pt(24) * r.scale).toBeLessThanOrEqual(60e6 + 1);
    const phone = pdfRenderScale(pt(36), pt(24), 300, 24e6, 16000);
    expect(phone.dpi).toBe(166);
  });
  it("draws at 150 dpi when asked, without calling it reduced", () => {
    expect(pdfRenderScale(pt(36), pt(24), 150, 24e6, 16000)).toMatchObject({
      dpi: 150,
      reduced: false,
    });
  });
  it("keeps every side within the canvas limit", () => {
    const r = pdfRenderScale(pt(120), pt(6), 300, 60e6, 16000);
    expect(pt(120) * r.scale).toBeLessThanOrEqual(16000.001);
    expect(r.reduced).toBe(true);
  });
});

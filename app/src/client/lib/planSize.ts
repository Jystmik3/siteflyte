/*
 * How big a plan image may be on this device, checked before it is decoded (Manage page,
 * OverlaysSection.tsx). A PNG or JPG's size is read from its header, so a 200-megapixel scan is
 * refused without the browser trying to hold it in memory. No DOM; tested in planSize.test.ts.
 */

// Pixel budgets. A decoded image takes 4 bytes a pixel, and cutting tiles holds it plus a
// half-size copy: 60 MP is about 300 MB at the peak, which a computer or a recent tablet
// manages. Phones, iPhones and iPads (Safari closes a tab that uses much more than ~1 GB in
// all), and devices reporting 4 GB of memory or less get 24 MP (about 120 MB).
export const DEFAULT_BUDGET = 60e6;
export const SMALL_BUDGET = 24e6;
/** iOS/iPadOS Safari won't draw a canvas over 16,777,216 pixels: the cap for a PDF page there. */
export const IOS_CANVAS_PIXELS = 16_777_216;

export type DeviceInfo = {
  /** navigator.deviceMemory (GB, rounded by the browser); undefined where not offered. */
  deviceMemory?: number;
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
};

/** iPhone, iPod or iPad, including an iPad that presents itself as a Mac. */
export function isIOS(d: DeviceInfo): boolean {
  if (/iPad|iPhone|iPod/.test(d.userAgent ?? "")) return true;
  return d.platform === "MacIntel" && (d.maxTouchPoints ?? 0) > 1;
}

/** The most pixels a plan may have on this device. */
export function pixelBudget(d: DeviceInfo): number {
  const low = typeof d.deviceMemory === "number" && d.deviceMemory <= 4;
  return low || isIOS(d) ? SMALL_BUDGET : DEFAULT_BUDGET;
}

/** The most pixels one PDF page may be drawn at: the budget, and on iOS also Safari's canvas cap. */
export function pdfPixelBudget(d: DeviceInfo): number {
  const budget = pixelBudget(d);
  return isIOS(d) ? Math.min(budget, IOS_CANVAS_PIXELS) : budget;
}

export type HeaderSize = {
  type: "png" | "jpeg";
  /** As shown: a JPEG with an EXIF rotation of 90° has these swapped from the stored ones. */
  width: number;
  height: number;
};

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u32be = (b: Uint8Array, i: number) =>
  ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);

/** Width and height from a PNG's IHDR. Null if the bytes aren't a PNG or stop too soon. */
export function pngSize(b: Uint8Array): HeaderSize | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || sig.some((v, i) => b[i] !== v)) return null;
  // The first chunk is IHDR: length (13), "IHDR", width, height.
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR") return null;
  const width = u32be(b, 16);
  const height = u32be(b, 20);
  return width > 0 && height > 0 ? { type: "png", width, height } : null;
}

/** EXIF orientation (1–8) from an APP1 segment's body, or 1. */
function exifOrientation(b: Uint8Array, start: number, end: number): number {
  // "Exif\0\0", then a TIFF header.
  if (end - start < 14) return 1;
  if (String.fromCharCode(...b.subarray(start, start + 4)) !== "Exif") return 1;
  const t = start + 6;
  const le = b[t] === 0x49 && b[t + 1] === 0x49;
  if (!le && !(b[t] === 0x4d && b[t + 1] === 0x4d)) return 1;
  const u16 = (i: number) => (le ? b[i] | (b[i + 1] << 8) : u16be(b, i));
  const u32 = (i: number) =>
    le
      ? (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + ((b[i + 3] << 24) >>> 0)
      : u32be(b, i);
  if (t + 8 > end || u16(t + 2) !== 42) return 1;
  const ifd = t + u32(t + 4);
  if (ifd + 2 > end) return 1;
  const n = u16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > end) return 1;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/**
 * Width and height from a JPEG's frame header (SOF0–SOF15: baseline, progressive, lossless…),
 * as the browser shows it after EXIF rotation. Null if the bytes stop before the frame header,
 * the image data starts first, or it isn't a JPEG.
 */
export function jpegSize(b: Uint8Array): HeaderSize | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  let orientation = 1;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    // Any number of 0xFF fill bytes may come before a marker.
    while (i < b.length && b[i] === 0xff) i++;
    if (i >= b.length) return null;
    const marker = b[i++];
    // Markers with no length: RST0–7, SOI, TEM.
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue;
    if (marker === 0xd9 || marker === 0xda) return null; // end, or image data with no frame header
    if (i + 2 > b.length) return null;
    const len = u16be(b, i);
    if (len < 2) return null;
    const body = i + 2;
    const end = i + len;
    if (marker === 0xe1 && end <= b.length)
      orientation = exifOrientation(b, body, end);
    // SOFn, but not DHT (C4), JPG (C8) or DAC (CC).
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (body + 5 > b.length) return null;
      const height = u16be(b, body + 1);
      const width = u16be(b, body + 3);
      // A height of 0 is given later (DNL): not knowable from the header.
      if (!width || !height) return null;
      const turned = orientation >= 5;
      return {
        type: "jpeg",
        width: turned ? height : width,
        height: turned ? width : height,
      };
    }
    i = end;
  }
  return null;
}

/** A PNG or JPG's shown size from its first bytes, or null when the header can't be read. */
export function imageSize(b: Uint8Array): HeaderSize | null {
  return pngSize(b) ?? jpegSize(b);
}

const mp = (px: number) => {
  const m = px / 1e6;
  return m >= 10 ? m.toFixed(0) : m.toFixed(1);
};

/** Null when it fits; otherwise what to tell the person. */
export function tooBig(
  name: string,
  width: number,
  height: number,
  budget: number,
): string | null {
  if (width * height <= budget) return null;
  return (
    `${name} is ${width.toLocaleString("en-US")} × ${height.toLocaleString("en-US")} px ` +
    `(${mp(width * height)} megapixels). This device can prepare plans up to ${mp(budget)} ` +
    `megapixels. Export the plan at a lower resolution (fewer dpi) and try again.`
  );
}

/**
 * Pixels per PDF point (1/72 in) for a page of w × h points: the asked-for dpi, lowered so the
 * page fits in `maxPixels` and no side is over `maxSide`. `reduced` when it had to be lowered.
 */
export function pdfRenderScale(
  w: number,
  h: number,
  dpi: number,
  maxPixels: number,
  maxSide: number,
): { scale: number; dpi: number; reduced: boolean } {
  const want = dpi / 72;
  const scale = Math.min(
    want,
    maxSide / w,
    maxSide / h,
    Math.sqrt(maxPixels / (w * h)),
  );
  return { scale, dpi: Math.floor(scale * 72), reduced: scale < want - 1e-9 };
}

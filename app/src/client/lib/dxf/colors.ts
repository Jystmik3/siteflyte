// AutoCAD color index (ACI) to hex, and a color made readable over an aerial photo.
import ACI from "dxf-parser/dist/AutoCadColorIndex";

const hex = (n: number) => `#${(n & 0xffffff).toString(16).padStart(6, "0")}`;

/** ACI 1–255 to "#rrggbb". 0 (ByBlock), 256 (ByLayer) and anything else: white. */
export function aciToHex(index: number): string {
  const i = Math.abs(Math.round(index));
  if (i < 1 || i > 255 || ACI[i] === undefined) return "#ffffff";
  return hex(ACI[i]);
}

/** A 24-bit true color (DXF group 420) to "#rrggbb". */
export const trueColorToHex = hex;

const channel = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
function rgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function luminance(h: string): number {
  const [r, g, b] = rgb(h).map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Lines must show over a dark, busy photo. Black, white and grays become white (the viewer
 * draws white lines with a dark casing); other colors too dark to see are lightened toward
 * white until they read, keeping their hue (dark blue water lines stay blue).
 */
export function readableColor(h: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(h)) return "#ffffff";
  const [r, g, b] = rgb(h);
  const gray = Math.max(r, g, b) - Math.min(r, g, b) < 24;
  if (gray) return "#ffffff";
  if (luminance(h) >= 0.12) return h.toLowerCase();
  for (let t = 0.05; t <= 1; t += 0.05) {
    const mix = [r, g, b].map((c) => Math.round(c + (255 - c) * t));
    const out = hex((mix[0] << 16) | (mix[1] << 8) | mix[2]);
    if (luminance(out) >= 0.12) return out;
  }
  return "#ffffff";
}

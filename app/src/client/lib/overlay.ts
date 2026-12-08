/*
 * Plan overlays, prepared in the browser before upload (Manage page). A plan sheet can be
 * 100+ megapixels (C201-204: 11406 × 9302 at 300 dpi), far too big to show as one image,
 * so it is cut into an image pyramid: full size, then half, quarter… each in 512 px tiles,
 * down to a level that fits in one tile. The viewer loads only the tiles in view at the
 * detail the screen needs. Tiles are WebP (transparent where the plan is) when the browser
 * can write it, PNG otherwise. A plan without transparency has its white background made
 * clear, so the site shows through.
 */

export type PyramidLevel = { w: number; h: number; cols: number; rows: number };
export type Pyramid = {
  tile: number;
  format: "webp" | "png";
  levels: PyramidLevel[];
  tiles: [number, number][];
};

export const TILE = 512;

/** Each level half the one before (rounded up), until one tile holds it all. */
export function pyramidLevels(width: number, height: number, tile = TILE): PyramidLevel[] {
  const levels: PyramidLevel[] = [];
  let w = width;
  let h = height;
  for (;;) {
    const cols = Math.ceil(w / tile);
    const rows = Math.ceil(h / tile);
    levels.push({ w, h, cols, rows });
    if (cols === 1 && rows === 1) return levels;
    w = Math.ceil(w / 2);
    h = Math.ceil(h / 2);
  }
}

/**
 * Shrinking a drawing averages its thin lines into faint, half-clear gray, so a plan would
 * fade away when zoomed out. On the smaller levels, partly covered pixels are made more
 * solid (up to 4×), the way CAD viewers keep line weight; solid fills don't change.
 */
export function keepLineWeight(px: Uint8ClampedArray, level: number) {
  const gain = Math.min(4, 1.6 ** level);
  if (gain <= 1) return;
  for (let i = 3; i < px.length; i += 4) if (px[i] && px[i] < 255) px[i] = Math.min(255, px[i] * gain);
}

/**
 * White paper made clear ("color to alpha"): each pixel becomes the ink that, laid over white,
 * gives the same color. Black stays solid black; a gray anti-aliased edge becomes black at part
 * strength (not a lighter gray); red stays red. Because it's exact, shrinking the sheet first
 * gives the same result as clearing it first, so lines keep their color at every zoom (a PDF
 * or JPG sheet is opaque and is shrunk before this runs). Paper noise above 245 goes fully clear.
 */
export function clearWhite(px: Uint8ClampedArray) {
  for (let i = 0; i < px.length; i += 4) {
    const ink = 255 - Math.min(px[i], px[i + 1], px[i + 2]); // how much isn't paper
    if (ink < 10) {
      px[i + 3] = 0;
      continue;
    }
    for (let c = 0; c < 3; c++) px[i + c] = Math.round(255 - ((255 - px[i + c]) * 255) / ink);
    px[i + 3] = Math.min(px[i + 3], ink);
  }
}

const encode = (canvas: HTMLCanvasElement, format: "webp" | "png") =>
  new Promise<Blob>((ok, fail) =>
    canvas.toBlob((b) => (b ? ok(b) : fail(new Error("This browser couldn't cut the plan into tiles."))), `image/${format}`, 0.9),
  );

async function canWriteWebp() {
  const c = document.createElement("canvas");
  c.width = c.height = 2;
  return (await encode(c, "webp").catch(() => null))?.type === "image/webp";
}

/** True when some pixels are see-through (checked on a small copy). */
function hasTransparency(bmp: ImageBitmap) {
  const c = document.createElement("canvas");
  c.width = Math.min(512, bmp.width);
  c.height = Math.max(1, Math.round((bmp.height * c.width) / bmp.width));
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < px.length; i += 4) if (px[i] < 250) return true;
  return false;
}

/** A PNG/JPG file, or a PDF page already drawn (see openPdf). The bitmap is closed when done. */
export async function makePyramid(
  source: File | ImageBitmap,
  progress?: (done: number, total: number) => void,
): Promise<{ pyramid: Pyramid; tiles: Blob; width: number; height: number; clearedWhite: boolean }> {
  const full =
    source instanceof ImageBitmap
      ? source
      : await createImageBitmap(source).catch(() => {
          throw new Error(`${source.name} couldn't be opened. Use a PDF, PNG or JPG of the plan.`);
        });
  const { width, height } = full;
  const format = (await canWriteWebp()) ? "webp" : "png";
  const clear = !hasTransparency(full);
  const levels = pyramidLevels(width, height);
  const total = levels.reduce((s, l) => s + l.cols * l.rows, 0);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const parts: Blob[] = [];
  const index: [number, number][] = [];
  let offset = 0;
  try {
    for (let z = 0; z < levels.length; z++) {
      const l = levels[z];
      const src =
        z === 0
          ? full
          : await createImageBitmap(full, { resizeWidth: l.w, resizeHeight: l.h, resizeQuality: "high" });
      try {
        for (let r = 0; r < l.rows; r++) {
          for (let c = 0; c < l.cols; c++) {
            const tw = Math.min(TILE, l.w - c * TILE);
            const th = Math.min(TILE, l.h - r * TILE);
            canvas.width = tw;
            canvas.height = th;
            ctx.clearRect(0, 0, tw, th);
            ctx.drawImage(src, c * TILE, r * TILE, tw, th, 0, 0, tw, th);
            if (clear || z > 0) {
              const img = ctx.getImageData(0, 0, tw, th);
              if (clear) clearWhite(img.data);
              keepLineWeight(img.data, z);
              ctx.putImageData(img, 0, 0);
            }
            const blob = await encode(canvas, format);
            parts.push(blob);
            index.push([offset, blob.size]);
            offset += blob.size;
            progress?.(parts.length, total);
          }
        }
      } finally {
        if (src !== full) src.close();
      }
    }
  } finally {
    full.close();
    canvas.width = canvas.height = 0;
  }
  return {
    pyramid: { tile: TILE, format, levels, tiles: index },
    tiles: new Blob(parts, { type: "application/octet-stream" }),
    width,
    height,
    clearedWhite: clear,
  };
}

// ---------- PDF plan sets: one page drawn to an image in the browser (pdf.js, loaded only when needed)

/** PDF pages are drawn at 300 dpi, the usual plotting resolution, unless that's too big for a canvas. */
export const PDF_DPI = 300;
const MAX_SIDE = 16000;
const MAX_PIXELS = 100e6; // browsers refuse (or crash on) much bigger canvases

/** Pixels per PDF point (1/72 in) for a page of w × h points: 300 dpi, scaled down to fit the limits. */
export function pdfScale(w: number, h: number, dpi = PDF_DPI) {
  const s = dpi / 72;
  return Math.min(s, MAX_SIDE / w, MAX_SIDE / h, Math.sqrt(MAX_PIXELS / (w * h)));
}

export const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

async function pdfjs() {
  // Browser only: this keeps pdf.js (and its worker) out of the server bundle.
  if (import.meta.env.SSR) throw new Error("PDFs are opened in the browser");
  const lib = await import("pdfjs-dist");
  if (!lib.GlobalWorkerOptions.workerSrc) {
    const { default: worker } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    lib.GlobalWorkerOptions.workerSrc = worker;
  }
  return lib;
}

export type PdfPage = { number: number; widthIn: number; heightIn: number };
export type PdfDoc = {
  pages: PdfPage[];
  destroy: () => Promise<void>;
  thumb: (n: number, px: number) => Promise<string>;
  draw: (n: number) => Promise<{ bitmap: ImageBitmap; dpi: number }>;
};

/** Opens a PDF: its pages (with sheet size), small previews, and a full-size draw of one page. */
export async function openPdf(file: File): Promise<PdfDoc> {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise.catch(() => {
    throw new Error(`${file.name} couldn't be opened as a PDF.`);
  });
  const pages: PdfPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
    pages.push({ number: n, widthIn: vp.width / 72, heightIn: vp.height / 72 });
  }
  const render = async (n: number, scale: number) => {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    await page.render({ canvas, viewport: vp }).promise;
    return canvas;
  };
  return {
    pages,
    destroy: () => task.destroy(),
    async thumb(n, px) {
      const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
      const canvas = await render(n, px / Math.max(vp.width, vp.height));
      const url = canvas.toDataURL("image/jpeg", 0.8);
      canvas.width = canvas.height = 0;
      return url;
    },
    async draw(n) {
      const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
      const scale = pdfScale(vp.width, vp.height);
      const canvas = await render(n, scale);
      try {
        return { bitmap: await createImageBitmap(canvas), dpi: Math.round(scale * 72) };
      } catch {
        throw new Error("This browser couldn't draw a page that big. Try Chrome or Edge on a computer.");
      } finally {
        canvas.width = canvas.height = 0;
      }
    },
  };
}

/** "C201-204" from "C201-204.png". */
export const planName = (fileName: string) => fileName.replace(/\.[^.]+$/, "").slice(0, 80);

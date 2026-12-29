/*
 * Plan overlays, prepared in the browser before upload (Manage page). A plan sheet can be
 * 100+ megapixels (C201-204: 11406 × 9302 at 300 dpi), far too big to show as one image,
 * so it is cut into an image pyramid: full size, then half, quarter… each in 512 px tiles,
 * down to a level that fits in one tile. The viewer loads only the tiles in view at the
 * detail the screen needs. Tiles are WebP (transparent where the plan is) when the browser
 * can write it, PNG otherwise. A plan without transparency has its white background made
 * clear, so the site shows through.
 *
 * Memory: a PNG or JPG is measured from its header first and refused above this device's pixel
 * budget (planSize.ts); a PDF page is drawn small enough to fit it. Cutting runs on the page's
 * own thread, one tile at a time, letting the page answer between tiles; each level is made from
 * the one before, and the bigger one is let go as soon as it is cut.
 */

import {
  imageSize,
  pdfRenderScale,
  tooBig,
  type DeviceInfo,
} from "@/client/lib/planSize";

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

/** What can be cut: a decoded image, or a PDF page drawn on a canvas. */
type Source = ImageBitmap | HTMLCanvasElement;
const release = (s: Source) => {
  if (s instanceof ImageBitmap) s.close();
  else s.width = s.height = 0;
};

/** Lets the page handle input and paint before the next piece of work. */
const yieldToPage = () => {
  const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return s?.yield ? s.yield() : new Promise<void>((r) => setTimeout(r, 0));
};

/** The most the server keeps for one plan's tiles (src/server/overlays.ts): stop cutting once they can't fit. */
const MAX_TILES_BYTES = 95 * 1024 * 1024;

/** This browser's memory hints, for the pixel budget (planSize.ts). */
export function deviceInfo(): DeviceInfo {
  const n = navigator as Navigator & { deviceMemory?: number };
  return {
    deviceMemory: n.deviceMemory,
    userAgent: n.userAgent,
    platform: n.platform,
    maxTouchPoints: n.maxTouchPoints,
  };
}

/** Width and height from an <img> load, which doesn't hold the decoded pixels; null if it won't load. */
function loadedSize(file: File) {
  return new Promise<{ width: number; height: number } | null>((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const done = (v: { width: number; height: number } | null) => {
      URL.revokeObjectURL(url);
      img.src = "";
      resolve(v);
    };
    img.onload = () => done({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => done(null);
    img.src = url;
  });
}

/**
 * A PNG or JPG checked before it is decoded: its size from the header (the first 512 KB),
 * else from loading it as an image. Throws a plain message when it is over `budget` pixels.
 */
export async function checkPlanImage(file: File, budget: number) {
  const head = new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer());
  const size = imageSize(head) ?? (await loadedSize(file));
  if (!size || !size.width || !size.height)
    throw new Error(`${file.name} couldn't be opened. Use a PDF, PNG or JPG of the plan.`);
  const refuse = tooBig(file.name, size.width, size.height, budget);
  if (refuse) throw new Error(refuse);
  return size;
}

/** True when some pixels are see-through (checked on a small copy). */
function hasTransparency(bmp: Source) {
  const c = document.createElement("canvas");
  c.width = Math.min(512, bmp.width);
  c.height = Math.max(1, Math.round((bmp.height * c.width) / bmp.width));
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < px.length; i += 4) if (px[i] < 250) return true;
  return false;
}

/**
 * A PNG/JPG file (checked first with checkPlanImage), or a PDF page already drawn (see openPdf).
 * The bitmap or canvas is released when done.
 */
export async function makePyramid(
  source: File | Source,
  progress?: (done: number, total: number) => void,
): Promise<{ pyramid: Pyramid; tiles: Blob; width: number; height: number; clearedWhite: boolean }> {
  const full: Source =
    source instanceof File
      ? await createImageBitmap(source).catch(() => {
          throw new Error(
            `${source.name} couldn't be opened. It may be too big for this device: export the plan at a lower resolution, or use a PDF, PNG or JPG.`,
          );
        })
      : source;
  const { width, height } = full;
  const levels = pyramidLevels(width, height);
  const total = levels.reduce((s, l) => s + l.cols * l.rows, 0);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const parts: Blob[] = [];
  const index: [number, number][] = [];
  let offset = 0;
  let format: "webp" | "png" = "png";
  let clear = false;
  // The level being cut; the one it was made from is released as soon as it exists.
  let src: Source = full;
  try {
    format = (await canWriteWebp()) ? "webp" : "png";
    clear = !hasTransparency(full);
    for (let z = 0; z < levels.length; z++) {
      const l = levels[z];
      if (z > 0) {
        const prev = src;
        src = await createImageBitmap(prev, {
          resizeWidth: l.w,
          resizeHeight: l.h,
          resizeQuality: "high",
        }).catch(() => {
          throw new Error("This browser ran out of memory cutting the plan. Export it at a lower resolution and try again.");
        });
        release(prev);
      }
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
          if (offset > MAX_TILES_BYTES)
            throw new Error("This plan's tiles come to over 95 MB. Export it at a lower resolution and try again.");
          progress?.(parts.length, total);
          if (parts.length % 8 === 0) await yieldToPage();
        }
      }
    }
  } finally {
    release(src);
    if (src !== full) release(full);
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
/** "Lower resolution": half the pixels across, a quarter of the memory. */
export const PDF_LOW_DPI = 150;
const MAX_SIDE = 16000;
const MAX_PIXELS = 100e6; // browsers refuse (or crash on) much bigger canvases

/**
 * Pixels per PDF point (1/72 in) for a page of w × h points: 300 dpi, scaled down to fit the
 * limits (`maxPixels`: this device's budget, at most 100 MP).
 */
export function pdfScale(w: number, h: number, dpi = PDF_DPI, maxPixels = MAX_PIXELS) {
  return pdfRenderScale(w, h, dpi, Math.min(maxPixels, MAX_PIXELS), MAX_SIDE).scale;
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

/** Where pdf.js finds the parts it loads only when a PDF needs them (vite-pdfjs-files.ts). */
export function pdfjsUrls(version: string, origin: string) {
  const base = `${origin}/pdfjs/${version}`;
  return {
    wasmUrl: `${base}/wasm/`,
    iccUrl: `${base}/iccs/`,
    cMapUrl: `${base}/cmaps/`,
    // The worker fetches them itself: the color files can't be loaded any other way.
    useWorkerFetch: true,
  };
}

type PdfObjects = Iterable<[string, unknown]>;

/**
 * True when an image on a drawn page couldn't be decoded. pdf.js leaves such an image out and
 * carries on, keeping null in its place (not for 1-bit stencil masks or small inline images: those
 * leave no trace, so this can miss them). `objs` holds the page's own images; `commonObjs` holds
 * the ones shared by several pages, so those count only if this page draws them (`drawnIds`).
 */
export async function hasMissingImages(
  objs: PdfObjects,
  commonObjs: PdfObjects,
  drawnIds: () => Promise<Set<unknown>>,
) {
  for (const [, data] of objs) if (data === null) return true;
  const shared = [...commonObjs].filter(([, data]) => data === null).map(([id]) => id);
  if (shared.length === 0) return false;
  const drawn = await drawnIds();
  return shared.some((id) => drawn.has(id));
}

export type PdfPage = { number: number; widthIn: number; heightIn: number };
export type PdfDoc = {
  pages: PdfPage[];
  destroy: () => Promise<void>;
  thumb: (n: number, px: number) => Promise<string>;
  /**
   * The page drawn at `dpi`, or lower so it fits in `maxPixels` (`reduced`). The canvas goes
   * to makePyramid, which releases it. `missingImages`: part of the page couldn't be drawn.
   */
  draw: (
    n: number,
    opts: { dpi: number; maxPixels: number },
  ) => Promise<{ canvas: HTMLCanvasElement; dpi: number; reduced: boolean; missingImages: boolean }>;
};

/** Opens a PDF: its pages (with sheet size), small previews, and a full-size draw of one page. */
export async function openPdf(file: File): Promise<PdfDoc> {
  const lib = await pdfjs();
  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    ...pdfjsUrls(lib.version, location.origin),
  });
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
    async draw(n, { dpi, maxPixels }) {
      const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
      const fit = pdfRenderScale(vp.width, vp.height, dpi, Math.min(maxPixels, MAX_PIXELS), MAX_SIDE);
      // Drawn straight onto the canvas that is cut: no second copy of the page in memory.
      const canvas = await render(n, fit.scale).catch(() => {
        throw new Error("This browser couldn't draw a page that big. Choose \"Lower resolution\" and try again.");
      });
      if (!canvas.width || !canvas.height) {
        canvas.width = canvas.height = 0;
        throw new Error("This browser couldn't draw a page that big. Choose \"Lower resolution\" and try again.");
      }
      const page = await doc.getPage(n);
      const missingImages = await hasMissingImages(
        page.objs as unknown as PdfObjects,
        page.commonObjs as unknown as PdfObjects,
        async () => new Set((await page.getOperatorList()).argsArray.map((args) => args?.[0])),
      ).catch(() => false); // the sheet itself is drawn: this check never stops the upload
      return { canvas, dpi: fit.dpi, reduced: fit.reduced, missingImages };
    },
  };
}

/** "C201-204" from "C201-204.png". */
export const planName = (fileName: string) => fileName.replace(/\.[^.]+$/, "").slice(0, 80);

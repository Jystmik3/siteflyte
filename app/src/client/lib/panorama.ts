/*
 * Drone photos and 360° panoramas, read and prepared in the browser before upload
 * (Manage page). DJI writes the position into the photo's XMP block
 * (drone-dji:GpsLatitude, RelativeAltitude, GimbalYawDegree…) and the
 * panorama layout as GPano tags. The browser makes the smaller copies so the
 * Worker only stores bytes, and the copies carry no metadata (the original's
 * drone and camera serial numbers stay in the admin-only original).
 */

export type PanoramaInfo = {
  lat: number;
  lon: number;
  heightM: number | null;
  yaw: number;
  pitch: number | null; // camera tilt: 0 level, -90 straight down
  takenAt: string | null; // "2026-11-17T07:54:40", the camera's local time
  width: number;
  height: number;
  equirectangular: boolean;
};

/** Reads position, height, heading, time and size from a photo's metadata text. */
export function parsePanoramaMeta(text: string): PanoramaInfo | null {
  const attr = (name: string) => {
    const m = new RegExp(`${name}="([^"]*)"`).exec(text) ?? new RegExp(`<${name}>([^<]*)</`).exec(text);
    return m ? m[1] : null;
  };
  const n = (name: string) => {
    const v = attr(name);
    const x = v === null ? NaN : Number(v);
    return Number.isFinite(x) ? x : null;
  };
  const lat = n("drone-dji:GpsLatitude") ?? n("drone-dji:Latitude");
  const lon = n("drone-dji:GpsLongitude") ?? n("drone-dji:GpsLongtitude") ?? n("drone-dji:Longitude");
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0))
    return null;
  const width = n("GPano:FullPanoWidthPixels") ?? 0;
  const height = n("GPano:FullPanoHeightPixels") ?? 0;
  // EXIF DateTimeOriginal ("2026:11:17 07:54:40") is plain text in the header.
  const exifTime = /(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)/.exec(text);
  const xmpTime = attr("xmp:CreateDate") ?? attr("exif:DateTimeOriginal");
  const takenAt = exifTime
    ? `${exifTime[1]}-${exifTime[2]}-${exifTime[3]}T${exifTime[4]}`
    : xmpTime
      ? xmpTime.slice(0, 19)
      : null;
  return {
    lat,
    lon,
    heightM: n("drone-dji:RelativeAltitude"),
    yaw: n("drone-dji:GimbalYawDegree") ?? n("drone-dji:FlightYawDegree") ?? 0,
    pitch: n("drone-dji:GimbalPitchDegree"),
    takenAt,
    width,
    height,
    equirectangular: (attr("GPano:ProjectionType") ?? "").toLowerCase() === "equirectangular",
  };
}

/** The metadata sits in the first few hundred KB of a JPEG. */
export async function readPanoramaInfo(file: File): Promise<PanoramaInfo | null> {
  const head = await file.slice(0, 512 * 1024).arrayBuffer();
  return parsePanoramaMeta(new TextDecoder("latin1").decode(head));
}

export type TileIndex = { cols: number; rows: number; tiles: [number, number][] };
export type PanoramaCopies = {
  phone: Blob; // 4096 wide: what the viewer shows first, then sharpens with tiles
  thumb: Blob;
  tiles: Blob; // every tile's JPEG, back to back
  index: TileIndex; // where each tile sits in `tiles`, row by row
  width: number;
  height: number;
};

/** Columns for tiles of at most ~1024 px: a power of two (the viewer needs it), rows = cols / 2. */
export function tileGrid(width: number) {
  let cols = 4;
  while (width / cols > 1024 && cols < 64) cols *= 2;
  return { cols, rows: cols / 2 };
}

const toJpeg = async (canvas: HTMLCanvasElement, quality: number) => {
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", quality));
  if (!blob) throw new Error("This browser couldn't make a copy of the panorama.");
  return blob;
};

/**
 * The copies the viewer uses: a 4096-wide base, a small preview, and the full-resolution
 * image cut into tiles (16 × 8 tiles of 900 px for a 14400 × 7200 panorama), packed into
 * one file so the upload stays a single request.
 */
export async function makePanoramaCopies(
  file: File,
  progress?: (done: number, total: number) => void,
): Promise<PanoramaCopies> {
  const full = await createImageBitmap(file);
  const { width, height } = full;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  const scaled = async (w: number, quality: number) => {
    const scale = Math.min(1, w / width);
    const bmp = await createImageBitmap(file, {
      resizeWidth: Math.round(width * scale),
      resizeHeight: Math.round(height * scale),
      resizeQuality: "high",
    });
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    return toJpeg(canvas, quality);
  };
  try {
    const phone = await scaled(4096, 0.85);
    const thumb = await scaled(640, 0.8);
    const { cols, rows } = tileGrid(width);
    const tw = width / cols;
    const th = height / rows;
    canvas.width = Math.round(tw);
    canvas.height = Math.round(th);
    const parts: Blob[] = [];
    const tiles: [number, number][] = [];
    let offset = 0;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        ctx.drawImage(full, col * tw, row * th, tw, th, 0, 0, canvas.width, canvas.height);
        const tile = await toJpeg(canvas, 0.9);
        parts.push(tile);
        tiles.push([offset, tile.size]);
        offset += tile.size;
        progress?.(parts.length, cols * rows);
      }
    }
    return {
      phone,
      thumb,
      tiles: new Blob(parts, { type: "application/octet-stream" }),
      index: { cols, rows, tiles },
      width,
      height,
    };
  } finally {
    full.close();
    canvas.width = canvas.height = 0;
  }
}

/** A 360° sphere (2:1, equirectangular) rather than a regular photo. */
export function isPanorama(info: PanoramaInfo, width: number, height: number) {
  return info.equirectangular && Math.abs(width / height - 2) < 0.05;
}

export type PhotoCopies = { phone: Blob; thumb: Blob; full: Blob; width: number; height: number };

/**
 * A regular drone photo: a 2048-wide copy shown first, a small preview, and the full-size
 * image re-encoded (so it carries no metadata) that the viewer loads when you zoom in.
 */
export async function makePhotoCopies(file: File): Promise<PhotoCopies> {
  const full = await createImageBitmap(file);
  const { width, height } = full;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  const copy = async (w: number, quality: number) => {
    const scale = Math.min(1, w / width);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.drawImage(full, 0, 0, canvas.width, canvas.height);
    return toJpeg(canvas, quality);
  };
  try {
    return {
      full: await copy(width, 0.9),
      phone: await copy(2048, 0.85),
      thumb: await copy(640, 0.8),
      width,
      height,
    };
  } finally {
    full.close();
    canvas.width = canvas.height = 0;
  }
}

/** "20261117" from "2026-11-17T07:54:40". */
export function flightDirOf(takenAt: string | null): string | null {
  const m = takenAt ? /^(\d{4})-(\d\d)-(\d\d)/.exec(takenAt) : null;
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}

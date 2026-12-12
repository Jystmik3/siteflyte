import { and, asc, count, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import { fromOwnPage, readJson } from "./http";
import { softDelete } from "./itemTrash";

/*
 * A site's drone photos, 360° panoramas and videos (`kind` "photo", "pano" or "video"; one
 * table, one route).
 *
 *   GET    <base>/panoramas                         everyone who can open the site (ready ones; admins see all)
 *   GET    <base>/panoramas/<id>/phone.jpg          4096-wide base the viewer shows first; thumb.jpg preview
 *   GET    <base>/panoramas/<id>/tiles/<c>_<r>.jpg  a panorama's full-resolution tile, read out of tiles.bin
 *   GET    <base>/panoramas/<id>/full.jpg           a photo at full size (metadata stripped)
 *   GET    <base>/panoramas/<id>/video.mp4          a video, with Range requests so it can seek
 *   GET    <base>/panoramas/<id>/original.jpg       admins only (it carries the drone's serial numbers)
 *   POST   /data/<code>/panoramas                   admins: { flightDir, lat, lon, width, height, tiles, ... } → { id }
 *   PUT    /data/<code>/panoramas/<id>/<file>       admins: thumb.jpg, phone.jpg, original.jpg, and
 *                                                   tiles.bin (panorama) or full.jpg (photo)
 *   POST   /data/<code>/panoramas/<id>/video.mp4?uploads                 admins: start a video upload → { uploadId }
 *   PUT    /data/<code>/panoramas/<id>/video.mp4?uploadId=…&part=n       admins: one piece (≤ 50 MB) → { partNumber, etag }
 *   POST   /data/<code>/panoramas/<id>/video.mp4?uploadId=…              admins: { parts } finishes it
 *   DELETE /data/<code>/panoramas/<id>/video.mp4                         admins: gives up an unfinished video upload
 *          (Cloudflare refuses requests over 100 MB, so videos go up to R2 in pieces.)
 *   POST   /data/<code>/panoramas/<id>/ready        admins: shows it, once every file is there
 *   PATCH  /data/<code>/panoramas/<id>              admins: { name?, description?, flightDir? }
 *   DELETE /data/<code>/panoramas/<id>              admins: hides it everywhere; an owner can restore it for
 *                                                   30 days (src/server/itemTrash.ts). One whose upload
 *                                                   never finished is removed at once, row and files.
 *
 * Files are served to be kept by the browser for a year ("immutable"), so the bytes behind an
 * address must never change. Once an item is ready, every write to its files is refused (409):
 * replacing a photo or video means uploading a new one, which gets a new id.
 *
 * The browser on the Manage page reads the GPS from the photo, makes the copies and cuts
 * the tiles (src/client/lib/panorama.ts), so the Worker only stores and serves bytes.
 */

type Env = { DB: D1Database; files: R2Bucket };
export type PanoramaAccess = { code: string; admin: boolean; by: string };

// Each file and its size limit in MB.
const FILES = {
  "thumb.jpg": 2,
  "phone.jpg": 15,
  "tiles.bin": 150,
  "full.jpg": 60,
  "original.jpg": 120,
  "video.mp4": 2048,
} as const;
// A video goes up in pieces of at most PART_MB (the Manage page sends 50 MB pieces). The number
// of pieces is capped so that one upload can never store more than the video limit plus one
// piece's rounding, whatever the browser claims (audit D-07).
export const PART_MB = 50;
export const MAX_PARTS = Math.ceil(FILES["video.mp4"] / PART_MB);

/** Why piece `n` of `size` bytes can't be stored, or null when it can. */
export function partProblem(n: number, size: number): { message: string; status: number } | null {
  if (!Number.isInteger(n) || n < 1 || n > MAX_PARTS) return { message: "Bad part number", status: 400 };
  if (!Number.isFinite(size) || size <= 0) return { message: "Length required", status: 411 };
  if (size > PART_MB * 1024 * 1024) return { message: "Part too large", status: 413 };
  return null;
}
/** Said when a write would change the files of an item that is already showing. */
export const READY_MESSAGE =
  "This item is already published, so its files can't be replaced. Upload it again as a new item, then delete this one.";
type FileName = keyof typeof FILES;
type Kind = "pano" | "photo" | "video";
// The files each kind is made of; `ready` needs all of them.
const FILES_OF: Record<Kind, FileName[]> = {
  pano: ["thumb.jpg", "phone.jpg", "tiles.bin", "original.jpg"],
  photo: ["thumb.jpg", "phone.jpg", "full.jpg", "original.jpg"],
  video: ["thumb.jpg", "video.mp4"],
};
const filesOf = (kind: string) => FILES_OF[kind === "photo" || kind === "video" ? kind : "pano"];
const isFile = (s: string | undefined): s is FileName => !!s && s in FILES;
const MAX_PER_SITE = 1000;
// A video body carries its flight track (up to 20,000 points).
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const ID = /^[0-9a-f-]{36}$/;
const DIR = /^\d{8}$/;
/** A flight folder name is a real calendar date, YYYYMMDD (audit D-15). */
export function isFlightDir(s: unknown): s is string {
  if (typeof s !== "string" || !DIR.test(s)) return false;
  const [y, m, d] = [+s.slice(0, 4), +s.slice(4, 6), +s.slice(6, 8)];
  const date = new Date(Date.UTC(y, m - 1, d));
  return y >= 2000 && date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}
const TILE = /^(\d{1,2})_(\d{1,2})\.jpg$/;

type TileIndex = { cols: number; rows: number; tiles: [number, number][] };
type TrackPoint = [number, number, number, number | null, number, number | null];
type Track = { points: TrackPoint[] };

const key = (code: string, id: string, file: FileName) =>
  `sites/${code.toLowerCase()}/panos/${id}/${file}`;

const columns = {
  id: schema.panoramas.id,
  kind: schema.panoramas.kind,
  flightDir: schema.panoramas.flightDir,
  name: schema.panoramas.name,
  description: schema.panoramas.description,
  lat: schema.panoramas.lat,
  lon: schema.panoramas.lon,
  heightM: schema.panoramas.heightM,
  yaw: schema.panoramas.yaw,
  pitch: schema.panoramas.pitch,
  takenAt: schema.panoramas.takenAt,
  width: schema.panoramas.width,
  height: schema.panoramas.height,
  tiles: schema.panoramas.tiles,
  track: schema.panoramas.track,
  ready: schema.panoramas.ready,
  createdAt: schema.panoramas.createdAt,
};

// The viewer only needs the grid, not where each tile sits in the pack.
function publicRow<T extends { tiles: string | null; track: string | null }>(row: T) {
  const index = row.tiles ? (JSON.parse(row.tiles) as TileIndex) : null;
  return {
    ...row,
    tiles: index ? { cols: index.cols, rows: index.rows } : null,
    track: row.track ? (JSON.parse(row.track) as Track) : null,
  };
}

export async function handlePanoramas(
  request: Request,
  env: Env,
  access: PanoramaAccess,
  rest: string[],
): Promise<Response> {
  const db = drizzle(env.DB, { schema });
  const site = access.code.toUpperCase();
  const method = request.method;
  const [id, part, tileName] = rest;

  // ---- reads
  if (method === "GET" || method === "HEAD") {
    if (rest.length === 0) {
      const rows = await db
        .select(columns)
        .from(schema.panoramas)
        .where(
          and(
            eq(schema.panoramas.siteCode, site),
            // Deleted ones are hidden from everyone (src/server/itemTrash.ts).
            isNull(schema.panoramas.deletedAt),
            access.admin ? undefined : eq(schema.panoramas.ready, true),
          ),
        )
        .orderBy(asc(schema.panoramas.takenAt));
      // Who uploaded each one is for staff only.
      const shown = rows.map(publicRow).map((r) => (access.admin ? r : { ...r, createdBy: undefined }));
      return json({ canUpload: access.admin, panoramas: shown });
    }
    if (!ID.test(id ?? "")) return text("Not found", 404);
    const row = await findRow(db, site, id);
    if (!row || (!row.ready && !access.admin)) return text("Not found", 404);

    // One tile out of the pack.
    if (rest.length === 3 && part === "tiles") {
      const m = TILE.exec(tileName ?? "");
      const index = row.tiles ? (JSON.parse(row.tiles) as TileIndex) : null;
      if (!m || !index) return text("Not found", 404);
      const [col, r] = [Number(m[1]), Number(m[2])];
      if (col >= index.cols || r >= index.rows) return text("Not found", 404);
      const [offset, length] = index.tiles[r * index.cols + col];
      const obj = await env.files.get(key(site, id, "tiles.bin"), { range: { offset, length } });
      if (!obj) return text("Not found", 404);
      return new Response(method === "HEAD" ? null : obj.body, {
        headers: {
          "content-type": "image/jpeg",
          "content-length": String(length),
          // A panorama's files never change (a new upload gets a new id).
          "cache-control": "private, max-age=31536000, immutable",
        },
      });
    }

    if (rest.length !== 2 || !isFile(part) || part === "tiles.bin" || !filesOf(row.kind).includes(part))
      return text("Not found", 404);
    if (part === "video.mp4") return serveVideo(request, env, key(site, id, part));
    if (part === "original.jpg" && !access.admin) return text("Not found", 404);
    const obj = await env.files.get(key(site, id, part), { onlyIf: request.headers });
    if (!obj) return text("Not found", 404);
    const headers = new Headers({
      "content-type": "image/jpeg",
      etag: obj.httpEtag,
      "cache-control": "private, max-age=31536000, immutable",
    });
    if (part === "original.jpg")
      headers.set("content-disposition", `attachment; filename="panorama-${id.slice(0, 8)}.jpg"`);
    if (!("body" in obj)) return new Response(null, { status: 304, headers });
    headers.set("content-length", String(obj.size));
    return new Response(method === "HEAD" ? null : obj.body, { headers });
  }

  // ---- writes: admins only, from the portal's own pages
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method))
    return text("Method not allowed", 405);
  if (!access.admin) return text("Only signed-in staff can change panoramas.", 403);
  if (!fromOwnPage(request)) return text("Forbidden", 403);

  if (method === "POST" && rest.length === 0) {
    const body = await readJson(request, MAX_JSON_BYTES);
    if (body instanceof Response) return body;
    const input = parseNew(body);
    if (!input) return text("Not a valid panorama", 400);
    const [stats] = await db
      .select({ n: count() })
      .from(schema.panoramas)
      .where(and(eq(schema.panoramas.siteCode, site), isNull(schema.panoramas.deletedAt)));
    if ((stats?.n ?? 0) >= MAX_PER_SITE)
      return text(`A site holds at most ${MAX_PER_SITE} photos, panoramas and videos.`, 409);
    const row = { id: crypto.randomUUID(), siteCode: site, ...input, ready: false, createdBy: access.by };
    await db.insert(schema.panoramas).values(row);
    return json({ id: row.id }, 201);
  }

  if (!id || !ID.test(id)) return text("Not found", 404);
  const row = await findRow(db, site, id);
  if (!row) return text("Not found", 404);

  // Once ready, the files are final: they are cached as immutable under this id.
  const writesFile =
    rest.length === 2 && isFile(part) && filesOf(row.kind).includes(part) && (method === "PUT" || part === "video.mp4");
  if (writesFile && row.ready) return text(READY_MESSAGE, 409);

  if (rest.length === 2 && part === "video.mp4" && row.kind === "video")
    return uploadVideo(request, env, key(site, id, part), row);

  if (method === "PUT" && rest.length === 2 && isFile(part) && part !== "video.mp4" && filesOf(row.kind).includes(part)) {
    const want = part.endsWith(".bin") ? "application/octet-stream" : "image/jpeg";
    if (!(request.headers.get("content-type") ?? "").startsWith(want))
      return text(`Expected ${want}`, 415);
    const size = Number(request.headers.get("content-length"));
    if (!size || !request.body) return text("Length required", 411);
    if (size > FILES[part] * 1024 * 1024) return text("File too large", 413);
    if (part === "tiles.bin" && size !== packSize(row.tiles)) return text("The tiles don't match their index", 400);
    const stored = await env.files.put(key(site, id, part), request.body, {
      httpMetadata: { contentType: want },
    });
    // What was stored must be what was announced (audit D-14, D-18).
    if (stored.size !== size) {
      await env.files.delete(key(site, id, part));
      return text("The file doesn't match its stated size", 400);
    }
    return json({ ok: true });
  }

  if (method === "POST" && rest.length === 2 && part === "ready") {
    const missing = [];
    for (const f of filesOf(row.kind))
      if (!(await env.files.head(key(site, id, f)))) missing.push(f);
    if (missing.length) return text(`Missing files: ${missing.join(", ")}`, 409);
    // A video upload still open would be a way to change the file later: it ends here.
    await abortUpload(env, key(site, id, "video.mp4"), row.uploadId);
    await db
      .update(schema.panoramas)
      .set({ ready: true, uploadId: null })
      .where(and(eq(schema.panoramas.id, id), eq(schema.panoramas.siteCode, site)));
    return json({ ok: true });
  }

  if (method === "PATCH" && rest.length === 1) {
    const body = await readJson(request, MAX_JSON_BYTES);
    if (body instanceof Response) return body;
    const fields = parseEdit(body);
    if (!fields || Object.keys(fields).length === 0) return text("Nothing to change", 400);
    const [updated] = await db
      .update(schema.panoramas)
      .set(fields)
      .where(and(eq(schema.panoramas.id, id), eq(schema.panoramas.siteCode, site)))
      .returning(columns);
    return json(publicRow(updated));
  }

  if (method === "DELETE" && rest.length === 1) {
    // One that was showing is kept for 30 days, hidden, so an owner can restore it.
    if (row.ready) {
      await softDelete(env.DB, "media", site, id, access.by);
      return json({ ok: true });
    }
    // The page deletes the item when an upload fails or is given up: its open video upload goes too.
    await abortUpload(env, key(site, id, "video.mp4"), row.uploadId);
    await env.files.delete((Object.keys(FILES) as FileName[]).map((f) => key(site, id, f)));
    await db
      .delete(schema.panoramas)
      .where(and(eq(schema.panoramas.id, id), eq(schema.panoramas.siteCode, site)));
    return json({ ok: true });
  }

  return text("Not found", 404);
}

function findRow(db: ReturnType<typeof drizzle<typeof schema>>, site: string, id: string) {
  // A deleted one is not found: its files and every change to it answer 404.
  return db.query.panoramas.findFirst({
    where: and(eq(schema.panoramas.id, id), eq(schema.panoramas.siteCode, site), isNull(schema.panoramas.deletedAt)),
  });
}

/**
 * A Range header as R2 takes it (audit D-13: parsed here, never handed to R2 as raw headers).
 * One range only: "bytes=a-b", "bytes=a-" or "bytes=-n". Anything else is null, and the whole
 * file is sent, which a client that asked for something unusual must accept.
 */
export function videoRange(header: string | null): { offset: number; length?: number } | { suffix: number } | null {
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec((header ?? "").trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") return Number(m[2]) > 0 ? { suffix: Number(m[2]) } : null;
  const offset = Number(m[1]);
  if (m[2] === "") return { offset };
  const end = Number(m[2]);
  return end >= offset ? { offset, length: end - offset + 1 } : null;
}

/** Plays and seeks: answers Range requests with 206 and the bytes asked for. */
async function serveVideo(request: Request, env: Env, k: string) {
  const range = videoRange(request.headers.get("range"));
  const head = await env.files.head(k);
  if (!head) return text("Not found", 404);
  const size = head.size;
  const headers = new Headers({
    "content-type": "video/mp4",
    "accept-ranges": "bytes",
    etag: head.httpEtag,
    "cache-control": "private, max-age=31536000, immutable",
  });
  // The part of the file to send, worked out against its real size.
  let offset = 0;
  let length = size;
  if (range) {
    if ("suffix" in range) {
      length = Math.min(range.suffix, size);
      offset = size - length;
    } else {
      if (range.offset >= size) {
        headers.set("content-range", `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      offset = range.offset;
      length = Math.min(range.length ?? size - offset, size - offset);
    }
  }
  const obj = await env.files.get(k, { onlyIf: request.headers, ...(range ? { range: { offset, length } } : {}) });
  if (!obj) return text("Not found", 404);
  if (!("body" in obj)) return new Response(null, { status: 304, headers });
  const body = request.method === "HEAD" ? null : obj.body;
  headers.set("content-length", String(length));
  if (range) {
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${size}`);
    return new Response(body, { status: 206, headers });
  }
  return new Response(body, { headers });
}

/**
 * Gives up a multipart upload, so R2 drops the pieces it holds. One that is already finished,
 * aborted or unknown is not an error: there is nothing left to drop.
 */
export async function abortUpload(env: { files: R2Bucket }, k: string, uploadId: string | null) {
  if (!uploadId) return false;
  try {
    await env.files.resumeMultipartUpload(k, uploadId).abort();
    return true;
  } catch {
    return false;
  }
}

/**
 * A video goes up to R2 in pieces: start, PUT each part, then finish with the list of parts.
 * The upload's id is kept on the row while it is under way, and only that upload is taken:
 * starting again aborts the one before, and DELETE gives it up.
 */
async function uploadVideo(
  request: Request,
  env: Env,
  k: string,
  row: { id: string; uploadId: string | null },
) {
  const url = new URL(request.url);
  const remember = (uploadId: string | null) =>
    env.DB.prepare(`UPDATE panoramas SET upload_id = ? WHERE id = ? AND ready = 0`).bind(uploadId, row.id).run();
  if (request.method === "DELETE") {
    const aborted = await abortUpload(env, k, row.uploadId);
    await remember(null);
    return json({ ok: true, aborted });
  }
  if (request.method === "POST" && url.searchParams.has("uploads")) {
    await abortUpload(env, k, row.uploadId);
    const upload = await env.files.createMultipartUpload(k, { httpMetadata: { contentType: "video/mp4" } });
    await remember(upload.uploadId);
    return json({ uploadId: upload.uploadId });
  }
  const uploadId = url.searchParams.get("uploadId");
  if (!uploadId) return text("Expected uploadId", 400);
  if (uploadId !== row.uploadId)
    return text("This video upload was canceled or started again. Upload the video again.", 409);
  const upload = env.files.resumeMultipartUpload(k, uploadId);
  if (request.method === "PUT") {
    const n = Number(url.searchParams.get("part"));
    const size = Number(request.headers.get("content-length"));
    const problem = partProblem(n, size);
    if (problem) return text(problem.message, problem.status);
    if (!request.body) return text("Length required", 411);
    const part = await upload.uploadPart(n, request.body);
    return json({ partNumber: part.partNumber, etag: part.etag });
  }
  if (request.method === "POST") {
    const body = await readJson(request, MAX_JSON_BYTES);
    if (body instanceof Response) return body;
    const parts = (body as { parts?: unknown }).parts;
    const ok =
      Array.isArray(parts) &&
      parts.length > 0 &&
      parts.length <= MAX_PARTS &&
      parts.every(
        (p) => p && Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.partNumber <= MAX_PARTS && typeof p.etag === "string",
      );
    if (!ok) return text("Bad parts", 400);
    const obj = await upload.complete(parts as R2UploadedPart[]);
    await remember(null);
    if (obj.size > FILES["video.mp4"] * 1024 * 1024) {
      await env.files.delete(k);
      return text("File too large", 413);
    }
    return json({ ok: true });
  }
  return text("Method not allowed", 405);
}

function packSize(tiles: string | null) {
  if (!tiles) return -1;
  const { tiles: list } = JSON.parse(tiles) as TileIndex;
  const [offset, length] = list[list.length - 1];
  return offset + length;
}

const num = (v: unknown, min: number, max: number) =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null;
const str = (v: unknown, max: number) =>
  typeof v === "string" && v.trim().length <= max ? v.trim() : null;

/** cols a power of two (2–64), rows = cols / 2, one [offset, length] per tile, back to back. */
export function parseTileIndex(v: unknown): TileIndex | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  const cols = num(t.cols, 2, 64);
  if (cols === null || !Number.isInteger(cols) || (cols & (cols - 1)) !== 0 || t.rows !== cols / 2) return null;
  const rows = cols / 2;
  if (!Array.isArray(t.tiles) || t.tiles.length !== cols * rows) return null;
  const tiles: [number, number][] = [];
  let next = 0;
  for (const e of t.tiles) {
    if (!Array.isArray(e) || e.length !== 2 || e[0] !== next || !Number.isInteger(e[1]) || e[1] <= 0)
      return null;
    tiles.push([e[0], e[1]]);
    next += e[1];
  }
  if (next > FILES["tiles.bin"] * 1024 * 1024) return null;
  return { cols, rows, tiles };
}

/** A video's flight path: time ascending, positions and angles in range. */
export function parseTrack(v: unknown): Track | null {
  if (!v || typeof v !== "object") return null;
  const pts = (v as { points?: unknown }).points;
  if (!Array.isArray(pts) || pts.length < 2 || pts.length > 20_000) return null;
  const out: TrackPoint[] = [];
  let last = -1;
  for (const p of pts) {
    if (!Array.isArray(p) || p.length !== 6) return null;
    const t = num(p[0], 0, 86_400);
    const lat = num(p[1], -90, 90);
    const lon = num(p[2], -180, 180);
    const h = p[3] === null ? null : num(p[3], -500, 5000);
    const yaw = num(p[4], -360, 360);
    const pitch = p[5] === null ? null : num(p[5], -90, 90);
    if (t === null || t <= last || lat === null || lon === null || yaw === null) return null;
    if ((p[3] !== null && h === null) || (p[5] !== null && pitch === null)) return null;
    out.push([t, lat, lon, h, yaw, pitch]);
    last = t;
  }
  return { points: out };
}

export function parseNew(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const lat = num(b.lat, -90, 90);
  const lon = num(b.lon, -180, 180);
  const width = num(b.width, 100, 100_000);
  const height = num(b.height, 50, 50_000);
  const flightDir = isFlightDir(b.flightDir) ? b.flightDir : null;
  const kind: Kind | null =
    b.kind === undefined || b.kind === "pano" ? "pano" : b.kind === "photo" || b.kind === "video" ? b.kind : null;
  // A panorama brings its tile index, a video its flight path; a photo neither.
  const tiles = kind === "pano" ? parseTileIndex(b.tiles) : null;
  const track = kind === "video" ? parseTrack(b.track) : null;
  if (lat === null || lon === null || width === null || height === null || !flightDir || !kind) return null;
  if (kind === "pano" ? !tiles : b.tiles != null) return null;
  if (kind === "video" ? !track : b.track != null) return null;
  const pitch = b.pitch === undefined || b.pitch === null ? null : num(b.pitch, -90, 90);
  if (b.pitch != null && pitch === null) return null;
  const heightM = b.heightM === undefined || b.heightM === null ? null : num(b.heightM, -500, 5000);
  const yaw = b.yaw === undefined ? 0 : num(b.yaw, -360, 360);
  const takenAt = b.takenAt === undefined || b.takenAt === null ? null : str(b.takenAt, 40);
  const name = b.name === undefined ? "" : str(b.name, 80);
  const description = b.description === undefined ? "" : str(b.description, 2000);
  if ((b.heightM != null && heightM === null) || yaw === null || name === null || description === null)
    return null;
  if (b.takenAt != null && takenAt === null) return null;
  return {
    kind,
    flightDir,
    lat,
    lon,
    heightM,
    yaw: ((yaw % 360) + 360) % 360,
    pitch,
    takenAt,
    width: Math.round(width),
    height: Math.round(height),
    tiles: tiles ? JSON.stringify(tiles) : null,
    track: track ? JSON.stringify(track) : null,
    name,
    description,
  };
}

function parseEdit(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const out: { name?: string; description?: string; flightDir?: string } = {};
  if (b.name !== undefined) {
    const v = str(b.name, 80);
    if (v === null) return null;
    out.name = v;
  }
  if (b.description !== undefined) {
    const v = str(b.description, 2000);
    if (v === null) return null;
    out.description = v;
  }
  if (b.flightDir !== undefined) {
    if (!isFlightDir(b.flightDir)) return null;
    out.flightDir = b.flightDir;
  }
  return out;
}


function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

function text(message: string, status: number) {
  return new Response(message, { status, headers: { "content-type": "text/plain" } });
}

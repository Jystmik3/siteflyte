import { and, asc, count, eq, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import type { DrawingMeta, Placement } from "@/client/lib/dxf/types";
import { fromOwnPage, readJson } from "./http";
import { softDelete } from "./itemTrash";
import { abortUpload, handlePieces, isWholePut, packRules } from "./uploadPieces";

/*
 * A site's plan overlays, laid over the map. They belong to the site, not a flight, so they show
 * on every date. Two kinds:
 *   image  a PDF, PNG or JPG sheet, cut into an image pyramid, scaled and rotated to fit.
 *   dxf    CAD linework (WET-75): lines, points and labels per layer, in the drawing's own
 *          coordinates, gzipped JSON; its placement is a similarity onto the site's coordinate
 *          system (src/client/lib/dxf/types.ts), from the site's project coordinates
 *          (projectCoords.ts), from the drawing being in the site's system already, or by eye.
 *
 *   GET    <base>/overlays                              everyone: placed, ready plans (admins see all);
 *                                                       a DXF plan waiting for an admin's check is admins' only
 *   GET    <base>/overlays/<id>/tiles/<z>_<c>_<r>       image: one tile of the pyramid, read out of tiles.bin
 *   GET    <base>/overlays/<id>/linework                dxf: the linework, gzipped JSON
 *   GET    <base>/overlays/<id>/original                admins: the file as uploaded
 *   POST   /data/<code>/overlays                        admins: { name, width, height, tiles } → { id }
 *                                                       or { kind: "dxf", name, drawing, transform, checkNeeded }
 *   PUT    /data/<code>/overlays/<id>/tiles.bin         admins, image: every tile, back to back
 *          or in 8 MB pieces: POST ?uploads, PUT ?uploadId=…&part=n, POST ?uploadId=… (uploadPieces.ts)
 *   PUT    /data/<code>/overlays/<id>/linework          admins, dxf: the linework (application/gzip)
 *   PUT    /data/<code>/overlays/<id>/original          admins: the PDF, PNG or JPG (image), or the DXF (dxf)
 *   POST   /data/<code>/overlays/<id>/ready             admins: once both files are there
 *   PATCH  /data/<code>/overlays/<id>                   admins: { name?, transform?, opacity? }, and for a
 *                                                       DXF plan checkNeeded: false once it was looked at
 *   DELETE /data/<code>/overlays/<id>                   admins: hides it everywhere; an owner can restore it
 *                                                       for 30 days (src/server/itemTrash.ts). One whose
 *                                                       upload never finished is removed at once.
 *
 * Tiles are served to be kept by the browser for a year ("immutable"), so once a plan is ready
 * its files are never written again (409): a new version of a plan is a new upload with a new id.
 *
 * The browser on the Manage page cuts the pyramid (src/client/lib/overlay.ts); placing it
 * happens in the map viewer, which PATCHes `transform`.
 */

type Env = { DB: D1Database; files: R2Bucket };
export type OverlayAccess = { code: string; admin: boolean; by: string };

// MB. Cloudflare refuses requests over 100 MB, and the original is one request.
const LIMITS = { "tiles.bin": 95, linework: 95, original: 95 } as const;
const MAX_PER_SITE = 100;
// An overlay body: placement and text only (a DXF plan's layer list on a new one).
const MAX_JSON_BYTES = 64 * 1024;
const MAX_NEW_DRAWING_BYTES = 512 * 1024;

/** Said when a DXF plan is added to a site whose coordinate system isn't known yet. */
export const NO_SYSTEM_MESSAGE =
  "This site has no coordinate system on record, so its data cannot be placed on the map. It is set when a flight is converted.";
const ID = /^[0-9a-f-]{36}$/;
const TILE = /^(\d{1,2})_(\d{1,4})_(\d{1,4})$/;

/** Said when a write would change the files of a plan that is already showing. */
export const READY_MESSAGE =
  "This plan is already published, so its files can't be replaced. Upload the new version as a new plan, then delete this one.";

export type PyramidLevel = { w: number; h: number; cols: number; rows: number };
export type Pyramid = {
  tile: number; // tile size in px
  format: "webp" | "png";
  levels: PyramidLevel[]; // 0 = full size, each next one half
  tiles: [number, number][]; // [offset, length] in tiles.bin: level by level, row by row
};
export type Transform = {
  lon: number; // where the plan's center sits
  lat: number;
  mpp: number; // ground meters per plan pixel
  rotation: number; // degrees, clockwise
};

/** The original as uploaded: a PDF plan set, a PNG/JPG sheet or a DXF. File extension, or null if not allowed. */
export function originalExt(contentType: string): "pdf" | "png" | "jpg" | "dxf" | null {
  const t = contentType.split(";")[0].trim().toLowerCase();
  return ({ "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "application/dxf": "dxf" } as const)[t] ?? null;
}

type Kind = "image" | "dxf";
/** The files a plan of this kind is made of. */
const FILES: Record<Kind, readonly ("tiles.bin" | "linework" | "original")[]> = {
  image: ["tiles.bin", "original"],
  dxf: ["linework", "original"],
};

const key = (code: string, id: string, file: "tiles.bin" | "linework" | "original") =>
  `sites/${code.toLowerCase()}/overlays/${id}/${file}`;

const columns = {
  id: schema.overlays.id,
  name: schema.overlays.name,
  width: schema.overlays.width,
  height: schema.overlays.height,
  tiles: schema.overlays.tiles,
  transform: schema.overlays.transform,
  opacity: schema.overlays.opacity,
  ready: schema.overlays.ready,
  kind: schema.overlays.kind,
  drawing: schema.overlays.drawing,
  checkNeeded: schema.overlays.checkNeeded,
  createdAt: schema.overlays.createdAt,
};

// The viewer gets the pyramid's shape, not where each tile sits in the pack.
export function publicRow(
  row: { tiles: string; transform: string | null; kind: string; drawing: string | null } & Record<string, unknown>,
) {
  if (row.kind === "dxf")
    return {
      ...row,
      tiles: null,
      drawing: row.drawing ? (JSON.parse(row.drawing) as DrawingMeta) : null,
      transform: row.transform ? (JSON.parse(row.transform) as Placement) : null,
    };
  const p = JSON.parse(row.tiles) as Pyramid;
  return {
    ...row,
    tiles: { tile: p.tile, format: p.format, levels: p.levels },
    transform: row.transform ? (JSON.parse(row.transform) as Transform) : null,
  };
}

/** May someone who isn't an admin see this plan? Ready, placed, and (DXF) checked. */
const shown = (row: { ready: boolean; transform: string | null; checkNeeded: boolean }) =>
  row.ready && !!row.transform && !row.checkNeeded;

export async function handleOverlays(
  request: Request,
  env: Env,
  access: OverlayAccess,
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
        .from(schema.overlays)
        .where(
          and(
            eq(schema.overlays.siteCode, site),
            // Deleted ones are hidden from everyone (src/server/itemTrash.ts).
            isNull(schema.overlays.deletedAt),
            ...(access.admin
              ? []
              : [
                  eq(schema.overlays.ready, true),
                  isNotNull(schema.overlays.transform),
                  eq(schema.overlays.checkNeeded, false),
                ]),
          ),
        )
        .orderBy(asc(schema.overlays.createdAt));
      return json({ canEdit: access.admin, overlays: rows.map(publicRow) });
    }
    if (!ID.test(id ?? "")) return text("Not found", 404);
    const row = await findRow(db, site, id);
    if (!row || (!access.admin && !shown(row))) return text("Not found", 404);

    if (rest.length === 2 && part === "linework" && row.kind === "dxf") {
      const obj = await env.files.get(key(site, id, "linework"));
      if (!obj) return text("Not found", 404);
      return new Response(method === "HEAD" ? null : obj.body, {
        headers: {
          "content-type": "application/gzip",
          "content-length": String(obj.size),
          etag: obj.httpEtag,
          // A plan's linework never changes (a new upload gets a new id); its placement is on the row.
          "cache-control": "private, max-age=31536000, immutable",
        },
      });
    }

    if (rest.length === 3 && part === "tiles" && row.kind !== "dxf") {
      const m = TILE.exec(tileName ?? "");
      if (!m) return text("Not found", 404);
      const p = JSON.parse(row.tiles) as Pyramid;
      const at = tileIndex(p, Number(m[1]), Number(m[2]), Number(m[3]));
      if (at === null) return text("Not found", 404);
      const [offset, length] = p.tiles[at];
      const obj = await env.files.get(key(site, id, "tiles.bin"), { range: { offset, length } });
      if (!obj) return text("Not found", 404);
      return new Response(method === "HEAD" ? null : obj.body, {
        headers: {
          "content-type": `image/${p.format}`,
          "content-length": String(length),
          etag: `"plan-${id}-${offset}-${length}"`,
          // An overlay's tiles never change (a new upload gets a new id).
          "cache-control": "private, max-age=31536000, immutable",
        },
      });
    }

    if (rest.length === 2 && part === "original" && access.admin) {
      const obj = await env.files.get(key(site, id, "original"));
      if (!obj) return text("Not found", 404);
      return new Response(method === "HEAD" ? null : obj.body, {
        headers: {
          "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
          "content-length": String(obj.size),
          "content-disposition": `attachment; filename="plan-${id.slice(0, 8)}.${originalExt(obj.httpMetadata?.contentType ?? "") ?? (row.kind === "dxf" ? "dxf" : "png")}"`,
        },
      });
    }
    return text("Not found", 404);
  }

  // ---- writes: admins only, from the portal's own pages
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) return text("Method not allowed", 405);
  if (!access.admin) return text("Only signed-in staff can change plan overlays.", 403);
  if (!fromOwnPage(request)) return text("Forbidden", 403);

  if (method === "POST" && rest.length === 0) {
    const body = await readJson(request, MAX_NEW_DRAWING_BYTES);
    if (body instanceof Response) return body;
    const isDxf = (body as { kind?: unknown } | null)?.kind === "dxf";
    if (!isDxf && JSON.stringify(body).length > MAX_JSON_BYTES) return text("Too large", 413);
    const input = isDxf ? parseNewDrawing(body) : parseNew(body);
    if (!input) return text("Not a valid plan", 400);
    if (isDxf) {
      const siteRow = await db.query.sites.findFirst({ where: eq(schema.sites.code, site) });
      if (!siteRow?.crsProj4) return text(NO_SYSTEM_MESSAGE, 409);
    }
    const [stats] = await db
      .select({ n: count() })
      .from(schema.overlays)
      .where(and(eq(schema.overlays.siteCode, site), isNull(schema.overlays.deletedAt)));
    if ((stats?.n ?? 0) >= MAX_PER_SITE) return text(`A site holds at most ${MAX_PER_SITE} plans.`, 409);
    const row = { id: crypto.randomUUID(), siteCode: site, ...input, ready: false, createdBy: access.by };
    await db.insert(schema.overlays).values(row);
    return json({ id: row.id }, 201);
  }

  if (!id || !ID.test(id)) return text("Not found", 404);
  const row = await findRow(db, site, id);
  if (!row) return text("Not found", 404);

  const kind: Kind = row.kind === "dxf" ? "dxf" : "image";
  if (rest.length === 2 && part === "tiles.bin" && !isWholePut(request)) {
    if (kind !== "image") return text("Not found", 404);
    if (row.ready) return text(READY_MESSAGE, 409);
    return handlePieces(
      request,
      env,
      key(site, id, part),
      { table: "overlays", id, uploadId: row.uploadId },
      packRules(packSize(JSON.parse(row.tiles) as Pyramid)),
    );
  }

  if (method === "PUT" && rest.length === 2 && (part === "tiles.bin" || part === "linework" || part === "original")) {
    if (!FILES[kind].includes(part)) return text("Not found", 404);
    // Once ready, the files are final: the tiles are cached as immutable under this id.
    if (row.ready) return text(READY_MESSAGE, 409);
    const type = request.headers.get("content-type") ?? "";
    const ext = originalExt(type);
    const ok =
      part === "tiles.bin"
        ? type.startsWith("application/octet-stream")
        : part === "linework"
          ? type.startsWith("application/gzip")
          : kind === "dxf"
            ? ext === "dxf"
            : !!ext && ext !== "dxf";
    if (!ok)
      return text(
        part === "tiles.bin"
          ? "Expected application/octet-stream"
          : part === "linework"
            ? "Expected application/gzip"
            : kind === "dxf"
              ? "Expected a DXF"
              : "Expected a PDF, PNG or JPG",
        415,
      );
    const size = Number(request.headers.get("content-length"));
    if (!size || !request.body) return text("Length required", 411);
    if (size > LIMITS[part] * 1024 * 1024) return text("File too large", 413);
    if (part === "tiles.bin" && size !== packSize(JSON.parse(row.tiles) as Pyramid))
      return text("The tiles don't match their index", 400);
    const stored = await env.files.put(key(site, id, part), request.body, {
      httpMetadata: {
        contentType:
          part === "tiles.bin" ? "application/octet-stream" : part === "linework" ? "application/gzip" : type.split(";")[0],
      },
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
    for (const f of FILES[kind]) if (!(await env.files.head(key(site, id, f)))) missing.push(f);
    if (missing.length) return text(`Missing files: ${missing.join(", ")}`, 409);
    // An upload in pieces still open would be a way to change the tiles later: it ends here.
    if (kind === "image") await abortUpload(env, key(site, id, "tiles.bin"), row.uploadId);
    await db
      .update(schema.overlays)
      .set({ ready: true, uploadId: null })
      .where(and(eq(schema.overlays.id, id), eq(schema.overlays.siteCode, site)));
    return json({ ok: true });
  }

  if (method === "PATCH" && rest.length === 1) {
    const body = await readJson(request, MAX_JSON_BYTES);
    if (body instanceof Response) return body;
    const fields = kind === "dxf" ? parseDrawingEdit(body) : parseEdit(body);
    if (!fields || Object.keys(fields).length === 0) return text("Nothing to change", 400);
    // A drawing is only marked as looked at while it has a placement.
    if ("checkNeeded" in fields && fields.checkNeeded === false) {
      const transform = "transform" in fields ? fields.transform : row.transform;
      if (!transform) return text("Place the drawing before marking it checked.", 400);
    }
    const [updated] = await db
      .update(schema.overlays)
      .set(fields)
      .where(and(eq(schema.overlays.id, id), eq(schema.overlays.siteCode, site)))
      .returning(columns);
    return json(publicRow(updated));
  }

  if (method === "DELETE" && rest.length === 1) {
    // One that was showing is kept for 30 days, hidden, so an owner can restore it.
    if (row.ready) {
      await softDelete(env.DB, "plan", site, id, access.by);
      return json({ ok: true });
    }
    if (kind === "image") await abortUpload(env, key(site, id, "tiles.bin"), row.uploadId);
    await env.files.delete(FILES[kind].map((f) => key(site, id, f)));
    await db.delete(schema.overlays).where(and(eq(schema.overlays.id, id), eq(schema.overlays.siteCode, site)));
    return json({ ok: true });
  }

  return text("Not found", 404);
}

function findRow(db: ReturnType<typeof drizzle<typeof schema>>, site: string, id: string) {
  // A deleted one is not found: its tiles and every change to it answer 404.
  return db.query.overlays.findFirst({
    where: and(eq(schema.overlays.id, id), eq(schema.overlays.siteCode, site), isNull(schema.overlays.deletedAt)),
  });
}

/** Position of tile (z, c, r) in the pack, or null if there is no such tile. */
export function tileIndex(p: Pyramid, z: number, c: number, r: number): number | null {
  const level = p.levels[z];
  if (!level || c >= level.cols || r >= level.rows) return null;
  let at = 0;
  for (let i = 0; i < z; i++) at += p.levels[i].cols * p.levels[i].rows;
  return at + r * level.cols + c;
}

function packSize(p: Pyramid) {
  const [offset, length] = p.tiles[p.tiles.length - 1];
  return offset + length;
}

const num = (v: unknown, min: number, max: number) =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null;
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim().length <= max ? v.trim() : null);

/** Each level half the one before (rounded up), tiles packed back to back. */
export function parsePyramid(v: unknown, width: number, height: number): Pyramid | null {
  if (!v || typeof v !== "object") return null;
  const p = v as Record<string, unknown>;
  const tile = num(p.tile, 128, 2048);
  if (tile === null || !Number.isInteger(tile)) return null;
  if (p.format !== "webp" && p.format !== "png") return null;
  if (!Array.isArray(p.levels) || p.levels.length < 1 || p.levels.length > 16) return null;
  const levels: PyramidLevel[] = [];
  let w = width;
  let h = height;
  for (const l of p.levels as Record<string, unknown>[]) {
    const cols = Math.ceil(w / tile);
    const rows = Math.ceil(h / tile);
    if (!l || l.w !== w || l.h !== h || l.cols !== cols || l.rows !== rows) return null;
    levels.push({ w, h, cols, rows });
    w = Math.ceil(w / 2);
    h = Math.ceil(h / 2);
  }
  const last = levels[levels.length - 1];
  if (last.cols !== 1 || last.rows !== 1) return null; // the smallest level is one tile: the viewer's fallback
  const total = levels.reduce((s, l) => s + l.cols * l.rows, 0);
  if (!Array.isArray(p.tiles) || p.tiles.length !== total) return null;
  const tiles: [number, number][] = [];
  let next = 0;
  for (const e of p.tiles) {
    if (!Array.isArray(e) || e.length !== 2 || e[0] !== next || !Number.isInteger(e[1]) || e[1] <= 0) return null;
    tiles.push([e[0], e[1]]);
    next += e[1];
  }
  if (next > LIMITS["tiles.bin"] * 1024 * 1024) return null;
  return { tile, format: p.format, levels, tiles };
}

export function parseTransform(v: unknown): Transform | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  const lon = num(t.lon, -180, 180);
  const lat = num(t.lat, -85, 85);
  const mpp = num(t.mpp, 0.00001, 1000);
  const rotation = num(t.rotation, -720, 720);
  if (lon === null || lat === null || mpp === null || rotation === null) return null;
  return { lon, lat, mpp, rotation: ((rotation % 360) + 360) % 360 };
}

export function parseNew(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const width = num(b.width, 1, 65_536);
  const height = num(b.height, 1, 65_536);
  const name = b.name === undefined ? "" : str(b.name, 80);
  if (width === null || height === null || name === null) return null;
  const tiles = parsePyramid(b.tiles, width, height);
  if (!tiles) return null;
  return { name, width, height, tiles: JSON.stringify(tiles), opacity: 70 };
}

function parseEdit(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const out: { name?: string; transform?: string | null; opacity?: number } = {};
  if (b.name !== undefined) {
    const v = str(b.name, 80);
    if (v === null) return null;
    out.name = v;
  }
  if (b.transform !== undefined) {
    if (b.transform === null) out.transform = null;
    else {
      const t = parseTransform(b.transform);
      if (!t) return null;
      out.transform = JSON.stringify(t);
    }
  }
  if (b.opacity !== undefined) {
    const v = num(b.opacity, 10, 100);
    if (v === null || !Number.isInteger(v)) return null;
    out.opacity = v;
  }
  return out;
}

const HEX = /^#[0-9a-f]{6}$/i;
const SOURCES = new Set(["same", "site", "own", "eye"]);

/** A DXF plan's placement: finite, a sensible scale (0.001 to 1000), a known source. */
export function parsePlacement(v: unknown): Placement | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  const a = num(t.a, -1e6, 1e6);
  const b = num(t.b, -1e6, 1e6);
  const tx = num(t.tx, -1e12, 1e12);
  const ty = num(t.ty, -1e12, 1e12);
  if (a === null || b === null || tx === null || ty === null) return null;
  const scale = Math.hypot(a, b);
  if (scale < 0.001 || scale > 1000) return null;
  if (typeof t.source !== "string" || !SOURCES.has(t.source)) return null;
  const out: Placement = { a, b, tx, ty, source: t.source as Placement["source"] };
  if (t.coordsId !== undefined) {
    if (typeof t.coordsId !== "string" || !ID.test(t.coordsId)) return null;
    out.coordsId = t.coordsId;
  }
  return out;
}

function parseDrawingMeta(v: unknown): DrawingMeta | null {
  if (!v || typeof v !== "object") return null;
  const d = v as Record<string, unknown>;
  if (!Array.isArray(d.bbox) || d.bbox.length !== 4 || !d.bbox.every((n) => num(n, -1e12, 1e12) !== null)) return null;
  const [x0, y0, x1, y1] = d.bbox as number[];
  if (x1 < x0 || y1 < y0) return null;
  if (!Array.isArray(d.layers) || d.layers.length < 1 || d.layers.length > 2000) return null;
  const layers: DrawingMeta["layers"] = [];
  for (const raw of d.layers) {
    if (!raw || typeof raw !== "object") return null;
    const l = raw as Record<string, unknown>;
    if (typeof l.name !== "string" || l.name.length > 255) return null;
    if (typeof l.color !== "string" || !HEX.test(l.color)) return null;
    if (typeof l.on !== "boolean") return null;
    const count = num(l.count, 0, 1e9);
    if (count === null || !Number.isInteger(count)) return null;
    layers.push({ name: l.name, color: l.color, on: l.on, count });
  }
  if (!Array.isArray(d.notes) || d.notes.length > 20) return null;
  if (!d.notes.every((n) => typeof n === "string" && n.length <= 300)) return null;
  return { bbox: [x0, y0, x1, y1], layers, notes: d.notes as string[] };
}

/** A new DXF plan: its name, layer list and notes, and its placement if it has one yet. */
export function parseNewDrawing(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (b.kind !== "dxf") return null;
  const name = b.name === undefined ? "" : str(b.name, 80);
  const drawing = parseDrawingMeta(b.drawing);
  if (name === null || !drawing) return null;
  let transform: string | null = null;
  if (b.transform !== null && b.transform !== undefined) {
    const t = parsePlacement(b.transform);
    if (!t) return null;
    transform = JSON.stringify(t);
  }
  if (b.checkNeeded !== undefined && typeof b.checkNeeded !== "boolean") return null;
  return {
    name,
    width: 0,
    height: 0,
    tiles: "{}",
    kind: "dxf",
    drawing: JSON.stringify(drawing),
    transform,
    checkNeeded: transform !== null && b.checkNeeded === true,
    // Linework reads best solid; each viewer can still turn it down.
    opacity: 100,
  };
}

function parseDrawingEdit(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const out: { name?: string; transform?: string | null; opacity?: number; checkNeeded?: boolean } = {};
  if (b.name !== undefined) {
    const v = str(b.name, 80);
    if (v === null) return null;
    out.name = v;
  }
  if (b.transform !== undefined) {
    if (b.transform === null) out.transform = null;
    else {
      const t = parsePlacement(b.transform);
      if (!t) return null;
      out.transform = JSON.stringify(t);
    }
  }
  if (b.opacity !== undefined) {
    const v = num(b.opacity, 10, 100);
    if (v === null || !Number.isInteger(v)) return null;
    out.opacity = v;
  }
  // Only cleared by hand; the server sets it (project coordinates, projectCoords.ts).
  if (b.checkNeeded !== undefined) {
    if (b.checkNeeded !== false) return null;
    out.checkNeeded = false;
  }
  return out;
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

function text(message: string, status: number) {
  return new Response(message, { status, headers: { "content-type": "text/plain" } });
}

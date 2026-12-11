import { markupBy, siteAccess } from "./access";
import type { AppUser } from "./session";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import { handleFlights } from "./flights";
import { handleLogo, logoVersion } from "./logo";
import { handleMarkups } from "./markups";
import { handleOverlays } from "./overlays";
import { handlePanoramas } from "./panoramas";
import { viewerSettings } from "./settings";
import { CLOSED_MESSAGE, changesSiteData, closedAtOf } from "./siteClosed";
import { siteCrsJson } from "./siteCrs";

/*
 * Flight data in R2, read by the viewer with HTTP range requests.
 *
 * Layout: sites/<code>/<yyyymmdd>/
 *   flight.json         the flight's entry for site.json (date, layers, packs), written last
 *   <pack>.json         { pack, chunkSize, total, files: { "<path>": [offset, length] } }
 *   <pack>.000, .001    the pack's files concatenated, cut into chunks
 * Packs: "2d" (ortho, DSMs, thumbnail) and "3d" (point cloud, mesh), so the
 * map goes live before the big 3D files finish uploading.
 *
 * Packing lets a 1 GB point cloud and 4,000 mesh tiles go up as a few
 * ≤256 MB objects through the Cloudflare API (300 MB limit per upload, no S3
 * key needed). This reader maps a file + byte range onto the chunks.
 *
 *   /sites/<code>                          → the viewer for that site
 *   /data/<code>/site.json                 signed-in staff
 *   /data/<code>/<yyyymmdd>/<path>         signed-in staff
 *   /s/<token>                             share link → the viewer
 *   /s/<token>/data/site.json, /<yyyymmdd>/<path>
 *   <either data base>/markups              saved markups (src/server/markups.ts)
 *   <either data base>/logo                 the site's client logo (src/server/logo.ts)
 *   /data/<code>/flights/…                 signed-in staff: flight uploads and conversion (src/server/flights.ts)
 */

type Pack = {
  pack: string;
  chunkSize: number;
  total: number;
  chunks: number;
  files: Record<string, [number, number]>;
};

type Env = {
  DB: D1Database;
  files: R2Bucket;
  CONVERTER_KEY?: string;
  CONVERTER_URL?: string;
  ORG_NAME?: string;
  CONTACT_NAME?: string;
  CONTACT_PHONE?: string;
  CONTACT_EMAIL?: string;
  ESRI_KEY?: string;
};

const CODE = /^[a-z0-9]{4}$/;
const DIR = /^\d{8}$/;
const FILE = /^[A-Za-z0-9_\-./]+$/;

export async function handleData(
  request: Request,
  env: Env,
  user: AppUser | null,
): Promise<Response | null> {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);

  // A site's page is the full-page viewer (pages send X-Frame-Options: DENY, so it
  // can't be framed). Short codes land here too. Signed-in people only.
  if (user && parts[0] === "sites" && parts.length === 2 && CODE.test(parts[1].toLowerCase())) {
    const viewer = new URL("/viewer/map", url);
    viewer.searchParams.set("data", `/data/${parts[1].toLowerCase()}`);
    return Response.redirect(viewer.toString(), 302);
  }

  if (parts[0] === "data") {
    if (!user) return notFound();
    const code = parts[1]?.toLowerCase() ?? "";
    if (!CODE.test(code)) return notFound();
    const access = await siteAccess(env, user, code);
    if (!access.open) return notFound();
    const manage = access.manage;
    const by = user.email.toLowerCase();
    // A closed site is read-only: nothing is uploaded, changed or deleted until it is reopened.
    if (changesSiteData(request.method, parts[2]) && (await closedAtOf(env.DB, code)))
      return new Response(CLOSED_MESSAGE, { status: 409, headers: { "content-type": "text/plain; charset=utf-8" } });
    // Everyone who can open the site may mark it up.
    if (parts[2] === "markups")
      return handleMarkups(
        request,
        env,
        { code, canEdit: true, by: markupBy(env.ORG_NAME), owner: `u:${user.id}`, manage },
        parts.slice(3),
      );
    // Staff upload and manage panoramas; share links see them.
    if (parts[2] === "panoramas")
      return handlePanoramas(request, env, { code, admin: manage, by }, parts.slice(3));
    // Staff upload and place plan overlays; share links see them.
    if (parts[2] === "overlays")
      return handleOverlays(request, env, { code, admin: manage, by }, parts.slice(3));
    // Staff set the client logo; everyone who can open the site sees it.
    if (parts[2] === "logo") return handleLogo(request, env, { code, admin: manage }, parts.slice(3));
    // Staff upload flights and delete them (404 for anyone else).
    if (parts[2] === "flights")
      return handleFlights(request, env, { code, admin: manage, by }, parts.slice(3));
    return serve(request, env, code, parts.slice(2), manage, "edit");
  }

  if (parts[0] === "s" && parts[1]) return noIndex(await handleShare(request, env, url, parts));
  return null;
}

/** What a share link's level lets its holder see, beyond the flights, photos and videos. */
export type ShareMode = "view" | "edit" | "public";
export function shareRights(mode: ShareMode): {
  markups: "view" | "edit" | "none";
  plans: boolean;
} {
  // "public" is the map alone: no saved markups (names and notes are the team's), no plans.
  if (mode === "public") return { markups: "none", plans: false };
  return { markups: mode, plans: true };
}

/** Share pages and their data stay out of search engines, whoever links to them. */
export function noIndex(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("x-robots-tag", "noindex, nofollow");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function handleShare(
  request: Request,
  env: Env,
  url: URL,
  parts: string[],
): Promise<Response> {
  {
    const share = await findShare(env, parts[1]);
    if (!share) return notFound("This link is not active.");
    const code = share.siteCode.toLowerCase();
    const rights = shareRights(share.mode);
    if (parts.length === 2) {
      // The share page itself: the viewer, pointed at this link's data.
      const viewer = new URL("/viewer/map", url);
      viewer.searchParams.set("data", `/s/${parts[1]}/data`);
      return Response.redirect(viewer.toString(), 302);
    }
    if (parts[2] !== "data") return notFound();
    if (parts[3] === "markups") {
      if (rights.markups === "none") return notFound();
      return handleMarkups(
        request,
        env,
        { code, canEdit: rights.markups === "edit", by: share.label, owner: `s:${share.id}`, manage: false },
        parts.slice(4),
      );
    }
    // Share links only read them: every write below needs `admin` (checked in each handler).
    if (parts[3] === "panoramas")
      return handlePanoramas(
        request,
        env,
        { code, admin: false, by: share.label },
        parts.slice(4),
      );
    if (parts[3] === "overlays") {
      if (!rights.plans) return notFound();
      return handleOverlays(request, env, { code, admin: false, by: share.label }, parts.slice(4));
    }
    if (parts[3] === "logo") return handleLogo(request, env, { code, admin: false }, parts.slice(4));
    return serve(request, env, code, parts.slice(3), false, rights.markups);
  }
}

// ---------- access

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function findShare(env: Env, token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const db = drizzle(env.DB, { schema });
  const share = await db.query.shareLinks.findFirst({
    where: eq(schema.shareLinks.tokenHash, await hashToken(token)),
  });
  if (!share || !share.enabled) return null;
  if (share.expiresAt && Date.parse(share.expiresAt) < Date.now()) return null;
  // Best effort; at most one write per link per minute.
  const last = share.lastUsedAt ? Date.parse(share.lastUsedAt) : 0;
  if (Date.now() - last > 60_000) {
    await db
      .update(schema.shareLinks)
      .set({ lastUsedAt: new Date().toISOString() })
      .where(eq(schema.shareLinks.id, share.id));
  }
  return share;
}

// ---------- serving

async function serve(
  request: Request,
  env: Env,
  code: string,
  rest: string[],
  manage = false,
  markups: "view" | "edit" | "none" = "view",
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response("Method not allowed", { status: 405 });
  if (rest.length === 1 && rest[0] === "site.json")
    return siteJson(env, code, manage, markups);
  const [dir, ...file] = rest;
  const path = file.join("/");
  if (!dir || !DIR.test(dir) || !path || !FILE.test(path) || path.includes(".."))
    return notFound();
  const prefix = `sites/${code}/${dir}`;
  // The viewer asks for ?v=<flight version>. Another version than the cached pack list's
  // may mean the flight was just replaced: read the list again (at most every 5 s, as a
  // stale page keeps asking for its old version).
  const wanted = new URL(request.url).searchParams.get("v");
  let flight = await getPacks(env, prefix);
  if (wanted !== null && wanted !== flight.version)
    flight = await getPacks(env, prefix, 5_000);
  const cacheControl = fileCacheControl(wanted, flight.version);
  for (const pack of flight.packs) {
    const entry = pack.files[path];
    if (entry)
      return serveRange(request, env, prefix, pack, path, entry, cacheControl);
  }
  return notFound();
}

export async function listFlights(env: Env, code: string) {
  const listing = await env.files.list({
    prefix: `sites/${code}/`,
    delimiter: "/",
  });
  const flights = await Promise.all(
    listing.delimitedPrefixes.map(async (p) => {
      const obj = await env.files.get(`${p}flight.json`);
      return obj ? ((await obj.json()) as Record<string, unknown>) : null;
    }),
  );
  return flights
    .filter((f): f is Record<string, unknown> => f !== null)
    .sort((a, b) => String(a.dir).localeCompare(String(b.dir)));
}

async function siteJson(
  env: Env,
  code: string,
  manage: boolean,
  markups: "view" | "edit" | "none",
): Promise<Response> {
  const db = drizzle(env.DB, { schema });
  const site = await db.query.sites.findFirst({
    where: eq(schema.sites.code, code.toUpperCase()),
  });
  if (!site) return notFound();
  const [flights, logo] = await Promise.all([listFlights(env, code), logoVersion(env, code)]);
  return Response.json(
    {
      site: site.code,
      name: site.name,
      ...siteCrsJson(site),
      flights,
      // The client logo's upload time (the viewer's ?v=), or null for none.
      logo,
      // The copy's own name, contact line and basemap key (src/server/settings.ts).
      ...viewerSettings(env),
      manage,
      // "edit": this viewer may save and delete the site's shared markups. "view": it sees
      // them. "none" (public links): no markups and no measuring tools at all.
      markups,
    },
    { headers: { "cache-control": "no-store" } },
  );
}

/** A flight's version, as the viewer puts it in ?v= (viewer flightfiles.js flightVersion). */
export function flightVersion(entry: {
  publishedAt?: unknown;
  packs?: unknown;
}): string | null {
  if (typeof entry.publishedAt === "string" && entry.publishedAt)
    return entry.publishedAt;
  if (Array.isArray(entry.packs) && entry.packs.length)
    return entry.packs.join(".");
  return null;
}

/**
 * Browsers keep a flight file a day: its URL carries the flight's version, and a replaced
 * flight is a new URL. A file asked for under another version than the one served (a stale
 * page, or a pack list read before the replace) must not be kept under that URL.
 */
export function fileCacheControl(
  wanted: string | null,
  version: string | null,
): string {
  return wanted !== null && wanted !== version
    ? "no-store"
    : "private, max-age=86400";
}

/**
 * A pack index as the converter wrote it, checked before any byte math is done with it
 * (audit D-03): the piece size must be a whole number above zero and every file must lie
 * inside the pack. Anything else and the pack is left out, so its files answer 404.
 */
export function parsePack(raw: unknown, name: string): Pack | null {
  if (!raw || typeof raw !== "object") return null;
  const { chunkSize, total, chunks, files } = raw as Record<string, unknown>;
  const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
  if (!whole(chunkSize) || chunkSize < 1 || !whole(total)) return null;
  if (!files || typeof files !== "object" || Array.isArray(files)) return null;
  const checked: Record<string, [number, number]> = Object.create(null);
  for (const [path, span] of Object.entries(files)) {
    if (!Array.isArray(span) || span.length !== 2) return null;
    const [offset, length] = span;
    if (!whole(offset) || !whole(length) || offset + length > total) return null;
    checked[path] = [offset, length];
  }
  return { pack: name, chunkSize, total, chunks: whole(chunks) ? chunks : Math.ceil(total / chunkSize), files: checked };
}

type FlightPacks = { version: string | null; packs: Pack[] };

// Pack indexes per flight, cached per isolate for a minute (a 3D pack added
// later shows up without a redeploy).
const packCache = new Map<
  string,
  { at: number; flight: Promise<FlightPacks> }
>();
function getPacks(
  env: Env,
  prefix: string,
  maxAgeMs = 60_000,
): Promise<FlightPacks> {
  const hit = packCache.get(prefix);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.flight;
  const flight = (async (): Promise<FlightPacks> => {
    const obj = await env.files.get(`${prefix}/flight.json`);
    if (!obj) return { version: null, packs: [] };
    const entry = (await obj.json()) as {
      packs?: string[];
      publishedAt?: unknown;
    };
    const names = Array.isArray(entry.packs) ? entry.packs : [];
    const loaded = await Promise.all(
      names
        .filter((n) => /^[a-z0-9]{1,8}$/.test(n))
        .map(async (n) => {
          const o = await env.files.get(`${prefix}/${n}.json`);
          return o ? parsePack(await o.json().catch(() => null), n) : null;
        }),
    );
    return {
      version: flightVersion(entry),
      packs: loaded.filter((p): p is Pack => p !== null),
    };
  })();
  flight.catch(() => packCache.delete(prefix));
  packCache.set(prefix, { at: Date.now(), flight });
  return flight;
}

function parseRange(header: string | null, size: number) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "invalid" as const;
  let start: number, end: number;
  if (m[1] === "") {
    const n = Number(m[2]);
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return "invalid" as const;
  return { start, end };
}

const TYPES: Record<string, string> = {
  tif: "image/tiff",
  jpg: "image/jpeg",
  json: "application/json",
  glb: "model/gltf-binary",
  laz: "application/octet-stream",
  xyz: "text/plain",
};

async function serveRange(
  request: Request,
  env: Env,
  prefix: string,
  pack: Pack,
  path: string,
  [offset, length]: [number, number],
  cacheControl: string,
): Promise<Response> {
  const range = parseRange(request.headers.get("range"), length);
  const headers = new Headers({
    "content-type": TYPES[path.split(".").pop() ?? ""] ?? "application/octet-stream",
    "accept-ranges": "bytes",
    "cache-control": cacheControl,
    etag: `"${prefix.replace(/\W/g, "")}-${pack.pack}-${offset}-${length}"`,
  });
  if (range === "invalid") {
    headers.set("content-range", `bytes */${length}`);
    return new Response(null, { status: 416, headers });
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : length - 1;
  const size = end - start + 1;
  headers.set("content-length", String(size));
  if (range) headers.set("content-range", `bytes ${start}-${end}/${length}`);
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });

  // Absolute byte span in the pack, cut at chunk boundaries.
  const pieces: { key: string; offset: number; length: number }[] = [];
  for (let pos = offset + start; pos <= offset + end; ) {
    const chunk = Math.floor(pos / pack.chunkSize);
    const within = pos - chunk * pack.chunkSize;
    const len = Math.min(offset + end - pos + 1, pack.chunkSize - within);
    pieces.push({
      key: `${prefix}/${pack.pack}.${String(chunk).padStart(3, "0")}`,
      offset: within,
      length: len,
    });
    pos += len;
  }
  if (pieces.length === 1) {
    const [p] = pieces;
    const obj = await env.files.get(p.key, {
      range: { offset: p.offset, length: p.length },
    });
    if (!obj) return notFound();
    return new Response(obj.body, { status, headers });
  }
  const { readable, writable } = new FixedLengthStream(size);
  (async () => {
    for (const p of pieces) {
      const obj = await env.files.get(p.key, {
        range: { offset: p.offset, length: p.length },
      });
      if (!obj) throw new Error(`missing ${p.key}`);
      await obj.body.pipeTo(writable, { preventClose: true });
    }
    await writable.close();
  })().catch((e) => writable.abort(e));
  return new Response(readable, { status, headers });
}

function notFound(message = "Not found") {
  return new Response(message, {
    status: 404,
    headers: { "content-type": "text/plain" },
  });
}

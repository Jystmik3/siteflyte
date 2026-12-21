import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import { describeFit } from "@/client/lib/fitWords";
import { fitSimilarity } from "@/client/lib/similarity";
import type { Fit, Placement, XY } from "@/client/lib/dxf/types";
import { fromOwnPage, readJson } from "./http";

/*
 * A site's project coordinates (WET-75): how the surveyor's coordinates map onto the site's
 * coordinate system, fitted from pairs of the same physical points. DXF plans placed by them
 * (placement source "site", src/server/overlays.ts) move when they are replaced.
 *
 *   GET  /data/<code>/project-coords   staff: { current, history } (history newest first, 20 at most)
 *   POST /data/<code>/project-coords   staff: { kind, pairs, replaceDrawings } → 201 { current, replaced }
 *
 * The server fits again from the pairs that are switched on; a fit sent with them is ignored.
 * Share links never reach this (src/server/data.ts routes it for signed-in staff only).
 */

type Env = { DB: D1Database };
export type CoordsAccess = { code: string; admin: boolean; by: string };

type P = [number, number, number | null];
export type CoordsPair = { name: string; from: P; to: P; on: boolean };
export type ProjectCoords = {
  id: string;
  kind: "points" | "eye";
  pairs: CoordsPair[];
  fit: Fit;
  strong: boolean;
  verdict: string;
  createdBy: string;
  createdAt: string;
};

export const NO_SYSTEM_MESSAGE =
  "This site has no coordinate system on record, so its data cannot be placed on the map. It is set when a flight is converted.";
const INVALID = "Not valid project coordinates";
const MAX_PAIRS = 500;
const MAX_JSON_BYTES = 256 * 1024;
const TO_FT: Record<string, number> = { ftUS: 1, ft: 1, m: 1 / 0.3048 };

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parsePoint(v: unknown): P | null {
  if (!Array.isArray(v) || v.length < 2 || v.length > 3) return null;
  const [x, y, z = null] = v;
  if (!finite(x) || !finite(y) || (z !== null && !finite(z))) return null;
  return [x, y, z];
}

/** The body of a save, or null if anything in it is out of bounds. */
export function parseCoordsBody(body: unknown): { kind: "points" | "eye"; pairs: CoordsPair[]; replaceDrawings: boolean } | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (b.kind !== "points" && b.kind !== "eye") return null;
  if (!Array.isArray(b.pairs) || b.pairs.length === 0 || b.pairs.length > MAX_PAIRS) return null;
  const pairs: CoordsPair[] = [];
  for (const raw of b.pairs) {
    if (!raw || typeof raw !== "object") return null;
    const p = raw as Record<string, unknown>;
    const name = typeof p.name === "string" ? p.name.trim() : "";
    if (name.length > 80) return null;
    const from = parsePoint(p.from);
    const to = parsePoint(p.to);
    if (!from || !to || typeof p.on !== "boolean") return null;
    pairs.push({ name, from, to, on: p.on });
  }
  if (!pairs.some((p) => p.on)) return null;
  return { kind: b.kind, pairs, replaceDrawings: b.replaceDrawings === true };
}

function view(row: typeof schema.projectCoords.$inferSelect): ProjectCoords {
  return {
    id: row.id,
    kind: row.kind as ProjectCoords["kind"],
    pairs: JSON.parse(row.pairs),
    fit: JSON.parse(row.fit),
    strong: row.strong,
    verdict: row.verdict,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

/** The site's current project coordinates, or null. */
export async function currentCoords(env: Env, code: string): Promise<ProjectCoords | null> {
  const row = await drizzle(env.DB, { schema }).query.projectCoords.findFirst({
    where: and(eq(schema.projectCoords.siteCode, code.toUpperCase()), isNull(schema.projectCoords.replacedAt)),
  });
  return row ? view(row) : null;
}

export async function handleProjectCoords(
  request: Request,
  env: Env,
  access: CoordsAccess,
  rest: string[],
): Promise<Response> {
  if (!access.admin || rest.length > 0) return text("Not found", 404);
  const db = drizzle(env.DB, { schema });
  const site = access.code.toUpperCase();

  if (request.method === "GET" || request.method === "HEAD") {
    const current = await currentCoords(env, site);
    const history = await db
      .select()
      .from(schema.projectCoords)
      .where(and(eq(schema.projectCoords.siteCode, site), isNotNull(schema.projectCoords.replacedAt)))
      .orderBy(desc(schema.projectCoords.createdAt), desc(schema.projectCoords.replacedAt))
      .limit(20);
    return json({ current, history: history.map(view) });
  }

  if (request.method !== "POST") return text("Method not allowed", 405);
  if (!fromOwnPage(request)) return text("Forbidden", 403);
  const body = await readJson(request, MAX_JSON_BYTES);
  if (body instanceof Response) return body;
  const input = parseCoordsBody(body);
  if (!input) return text(INVALID, 400);

  const siteRow = await db.query.sites.findFirst({ where: eq(schema.sites.code, site) });
  if (!siteRow) return text("Not found", 404);
  if (!siteRow.crsProj4) return text(NO_SYSTEM_MESSAGE, 409);

  const active = input.pairs.filter((p) => p.on);
  const xy = (p: P): XY => [p[0], p[1]];
  const fit = fitSimilarity(active.map((p) => ({ from: xy(p.from), to: xy(p.to) })));
  // The same bounds a drawing's placement must keep (parsePlacement in overlays.ts).
  if (!fit || !(fit.scale >= 0.001 && fit.scale <= 1000)) return text(INVALID, 400);
  const said = describeFit(fit, {
    unitToFt: TO_FT[siteRow.crsUnit ?? ""] ?? 1,
    surveyor: active.map((p) => xy(p.from)),
    kind: input.kind,
    activePairs: active.length,
  });

  const id = crypto.randomUUID();
  const now = new Date().toISOString().replace("T", " ").slice(0, 19);
  const row = {
    id,
    siteCode: site,
    kind: input.kind,
    pairs: JSON.stringify(input.pairs),
    fit: JSON.stringify(fit),
    strong: said.strong,
    verdict: said.verdict,
    createdBy: access.by,
  };
  // The old current row becomes history in the same batch the new one goes in, so a site
  // never has two current ones.
  await db.batch([
    db
      .update(schema.projectCoords)
      .set({ replacedAt: now })
      .where(and(eq(schema.projectCoords.siteCode, site), isNull(schema.projectCoords.replacedAt))),
    db.insert(schema.projectCoords).values(row),
  ]);

  let replaced = 0;
  if (input.replaceDrawings) {
    const plans = await db
      .select({ id: schema.overlays.id, transform: schema.overlays.transform })
      .from(schema.overlays)
      .where(and(eq(schema.overlays.siteCode, site), eq(schema.overlays.kind, "dxf"), isNull(schema.overlays.deletedAt)));
    const placement: Placement = { a: fit.a, b: fit.b, tx: fit.tx, ty: fit.ty, source: "site", coordsId: id };
    for (const plan of plans) {
      const t = plan.transform ? (JSON.parse(plan.transform) as Placement) : null;
      if (t?.source !== "site") continue;
      await db
        .update(schema.overlays)
        .set({ transform: JSON.stringify(placement), checkNeeded: !said.strong })
        .where(and(eq(schema.overlays.id, plan.id), eq(schema.overlays.siteCode, site)));
      replaced++;
    }
  }
  const current = await currentCoords(env, site);
  return json({ current, replaced }, 201);
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

function text(message: string, status: number) {
  return new Response(message, { status, headers: { "content-type": "text/plain" } });
}

import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import {
  claimSiteCrs,
  siteClaimReply,
  type ClaimRequest,
  type Horizontal,
  type JobFile,
  type JobRequest,
  type Vertical,
} from "./flights";
import { readBoundedText } from "./http";
import { dbTime } from "./siteClosed";
import { releaseCrsClaim } from "./siteCrs";
import { sign, verify } from "./signing";
import { CONVERTER_PROTOCOL, PROTOCOL_HEADER, protocolProblem } from "./version";

/*
 * The cloud converter (a Worker plus container, in converter/) and its two signed
 * calls (src/server/signing.ts, key CONVERTER_KEY):
 *   app → converter     POST {CONVERTER_URL}/jobs          starts one attempt of a job
 *   converter → portal  POST /converter/claim              claims or reads the site's
 *                                                         coordinate system (public route)
 * The converter writes packs, flight.json and status.json straight into the portal's bucket.
 *
 * The claim is also the gate: the converter calls it again right before every publish and
 * before it deletes replaced packs, and treats 409 as "do not publish". So whatever must stop
 * a running attempt (a retry or a new upload, a closed site, a deleted flight) only has to
 * make the claim answer 409.
 */

export const CLAIM_PATH = "/converter/claim";
const NOT_SET_UP = "The converter isn't set up yet.";
const UNREACHABLE =
  "The converter couldn't be reached. Retry in a few minutes.";
// Why a claim is refused (plain text, 409). The converter stops the attempt.
const NOT_RUNNING = "No such conversion running";
const SITE_CLOSED = "This site is closed.";
const FLIGHT_DELETED = "This flight was deleted after the conversion started.";
const KEY_MISMATCH =
  "The converter refused the request: the CONVERTER_KEY set on the portal and on the converter don't match.";
const MAX_CLAIM_BYTES = 256 * 1024;

/** The converter's address from the CONVERTER_URL setting (https only), or null when unset or unusable. */
export function converterBase(setting: string | undefined): string | null {
  const value = setting?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    return url.origin + url.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

type Env = { DB: D1Database; files: R2Bucket; CONVERTER_KEY?: string; CONVERTER_URL?: string };
type JobRow = typeof schema.flightJobs.$inferSelect;

/**
 * Starts the next attempt of a job that is `uploading` (all files in) or `failed`: attempt + 1,
 * state converting, startedAt now, the last attempt's error, end and minutes cleared. Returns
 * the updated row (failed if the converter refused or isn't set up), or null if the job
 * changed since it was read (two clicks on Start).
 *
 * When the request times out or the connection breaks, nobody knows whether the converter
 * took the job. The row then stays `converting`: if it did, the job runs and the page follows
 * its status as usual; if it didn't, no status ever comes and the job fails as stalled after
 * 20 minutes (flights.ts jobView), like any conversion that stops. Marking it failed at once
 * would offer Retry while the first attempt may be running.
 */
export async function startConversion(
  env: Env,
  job: JobRow,
): Promise<JobRow | null> {
  const db = drizzle(env.DB, { schema });
  const jobs = schema.flightJobs;
  const [row] = await db
    .update(jobs)
    .set({
      state: "converting",
      attempt: sql`${jobs.attempt} + 1`,
      startedAt: new Date().toISOString(),
      error: null,
      finishedAt: null,
      minutes: null,
      warnings: "[]",
    })
    .where(
      and(
        eq(jobs.id, job.id),
        eq(jobs.siteCode, job.siteCode),
        eq(jobs.state, job.state),
        eq(jobs.attempt, job.attempt),
        // One conversion or upload per flight date (start and retry check this too).
        sql`NOT EXISTS (SELECT 1 FROM flight_jobs o WHERE o.site_code = ${job.siteCode} AND o.dir = ${job.dir} AND o.id <> ${job.id} AND o.state IN ('uploading', 'converting'))`,
        // Never on a closed site, or for a date whose flight is in the trash (src/server/trash.ts).
        sql`NOT EXISTS (SELECT 1 FROM sites s WHERE s.code = ${job.siteCode} AND s.closed_at IS NOT NULL)`,
        sql`NOT EXISTS (SELECT 1 FROM deleted_flights d WHERE d.site_code = ${job.siteCode} AND d.dir = ${job.dir} AND d.restored_at IS NULL AND d.purged_at IS NULL)`,
      ),
    )
    .returning();
  if (!row) return null;

  const fail = async (error: string) => {
    const [failed] = await db
      .update(jobs)
      .set({ state: "failed", error, finishedAt: new Date().toISOString() })
      .where(
        and(
          eq(jobs.id, row.id),
          eq(jobs.attempt, row.attempt),
          eq(jobs.state, "converting"),
        ),
      )
      .returning();
    // A first flight that never ran doesn't keep the site's system (src/server/siteCrs.ts).
    if (failed) await releaseCrsClaim(env, row.siteCode);
    return failed ?? row;
  };

  const key = env.CONVERTER_KEY;
  const converterUrl = converterBase(env.CONVERTER_URL);
  if (!key || !converterUrl) return fail(NOT_SET_UP);
  try {
    const site = row.siteCode.toLowerCase();
    const files = JSON.parse(row.files) as JobFile[];
    const first = (role: JobFile["role"]) =>
      files.find((f) => f.role === role)?.key;
    const mesh = files.filter((f) => f.role === "mesh").map((f) => f.key);
    const request: JobRequest = {
      jobId: row.id,
      attempt: row.attempt,
      site,
      dir: row.dir,
      label: row.label,
      inputs: {
        // No orthomosaic: a mesh-only job (flights.ts parseNewJob).
        ...(first("ortho") ? { ortho: first("ortho") } : {}),
        ...(first("dsm") ? { dsm: first("dsm") } : {}),
        ...(first("pointcloud") ? { pointcloud: first("pointcloud") } : {}),
        ...(mesh.length ? { mesh } : {}),
      },
      // The flight being replaced, or this job's own 2D from an attempt that failed later.
      // (A mesh-only job reads the flight's packs itself and keeps them.)
      previousPacks: await currentPacks(
        env,
        `sites/${site}/${row.dir}/flight.json`,
      ),
    };
    const body = JSON.stringify(request);
    const time = Math.floor(Date.now() / 1000);
    let res: Response;
    try {
      res = await fetch(`${converterUrl}/jobs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-wdd-time": String(time),
          "x-wdd-sig": await sign(key, time, "POST", "/jobs", body),
          [PROTOCOL_HEADER]: String(CONVERTER_PROTOCOL),
        },
        body,
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      // No answer: the converter may have the job all the same. See above.
      console.warn("The converter didn't answer a start request; waiting for its status", {
        job: row.id,
        attempt: row.attempt,
      });
      return row;
    }
    // A converter on another version (src/server/version.ts): refused, or taken by one too old
    // to say. Taken that way, its claims now answer 409, so it publishes nothing.
    const problem = protocolProblem(res.status, (await res.text()).slice(0, 4096));
    if (problem) return fail(problem);
    // It answered and refused: nothing is running.
    if (!res.ok) return fail(converterReplyError(res.status));
  } catch {
    return fail(UNREACHABLE);
  }
  return row;
}

/** The job's error for a converter reply that isn't 2xx: 401 is a bad signature (wrong key). */
export function converterReplyError(status: number): string {
  return status === 401 ? KEY_MISMATCH : UNREACHABLE;
}

async function currentPacks(env: Env, flightKey: string): Promise<string[]> {
  const obj = await env.files.get(flightKey);
  if (!obj) return [];
  try {
    const { packs } = (await obj.json()) as { packs?: unknown };
    return Array.isArray(packs)
      ? packs.filter(
          (p): p is string =>
            typeof p === "string" && /^[a-z0-9]{1,8}$/.test(p),
        )
      : [];
  } catch {
    return [];
  }
}

/**
 * POST /converter/claim, public: anyone on the internet can reach it, so nothing happens
 * without a valid signature. Then only a converting job's current attempt may claim, and only
 * for its own site: 409 when the job is gone, not converting or on another attempt (a retry
 * or a new upload took its place), when the site is closed, and when the date's flight was
 * deleted since this attempt started. The first claim sets the site's system (each part only
 * while it is still empty, in the UPDATE itself, so two first flights racing get the same
 * answer) and notes this job as the one that set it: until the job is done that is provisional
 * (src/server/siteCrs.ts). Every claim gets the stored system back. A claim that sends no system
 * (`horizontal: null`, as a job with only a mesh does before it publishes) is checked the
 * same way and writes nothing.
 */
export async function handleConverterClaim(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return text("Method not allowed", 405);
  const body = await readBoundedText(request, MAX_CLAIM_BYTES);
  if (body instanceof Response) return body;
  const signed = await verify(env.CONVERTER_KEY ?? "", {
    method: request.method,
    pathname: new URL(request.url).pathname,
    body,
    time: request.headers.get("x-wdd-time"),
    sig: request.headers.get("x-wdd-sig"),
  });
  if (!signed) return text("Unauthorized", 401);

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return text("Bad JSON", 400);
  }
  const claim = parseClaimRequest(parsed);
  if (!claim) return text("Not a claim", 400);

  const db = drizzle(env.DB, { schema });
  const code = claim.site.toUpperCase();
  const job = await db.query.flightJobs.findFirst({
    where: and(
      eq(schema.flightJobs.id, claim.jobId),
      eq(schema.flightJobs.siteCode, code),
    ),
  });
  if (!job || job.state !== "converting" || job.attempt !== claim.attempt)
    return text(NOT_RUNNING, 409);
  const site = await db.query.sites.findFirst({
    where: eq(schema.sites.code, code),
  });
  if (!site) return text("No such site", 409);
  if (site.closedAt) return text(SITE_CLOSED, 409);
  // The date's flight is in the trash, or went there (and maybe further) since this attempt
  // started: what this attempt would publish is no longer wanted.
  const started = dbTime(new Date(job.startedAt ?? 0));
  const deleted = await env.DB.prepare(
    `SELECT 1 FROM deleted_flights WHERE site_code = ? AND dir = ? AND restored_at IS NULL
       AND (purged_at IS NULL OR deleted_at >= ?) LIMIT 1`,
  )
    .bind(code, job.dir, started)
    .first();
  if (deleted) return text(FLIGHT_DELETED, 409);

  // One UPDATE, so the claim is atomic: every CASE reads the row as it was. The horizontal
  // fills only an empty system; heights and grid fill only empty columns, and only when this
  // flight claims the horizontal now or matches the stored one exactly (code and WKT).
  const h = claim.horizontal;
  if (h && claimSiteCrs(site, claim).set) {
    const same = sql`(crs_code IS NULL OR (crs_code = ${h.code} AND crs_wkt = ${h.wkt}))`;
    const fillH = (value: string, column: string) =>
      sql`CASE WHEN crs_code IS NULL THEN ${value} ELSE ${sql.raw(column)} END`;
    const fillWhenSame = (
      empty: string,
      value: string | null,
      column: string,
    ) =>
      sql`CASE WHEN ${sql.raw(empty)} IS NULL AND ${same} THEN ${value} ELSE ${sql.raw(column)} END`;
    const v = claim.vertical;
    await db
      .update(schema.sites)
      .set({
        crsCode: fillH(h.code, "crs_code"),
        crsName: fillH(h.name, "crs_name"),
        crsWkt: fillH(h.wkt, "crs_wkt"),
        crsProj4: fillH(h.proj4, "crs_proj4"),
        crsUnit: fillH(h.unit, "crs_unit"),
        crsClaimedBy: fillH(job.id, "crs_claimed_by"),
        ...(v
          ? {
              vDatum: fillWhenSame("v_datum", v.datum, "v_datum"),
              vName: fillWhenSame("v_datum", v.name, "v_name"),
              vUnit: fillWhenSame("v_datum", v.unit, "v_unit"),
            }
          : {}),
        ...(claim.grid
          ? {
              dsmGrid: fillWhenSame(
                "dsm_grid",
                claim.grid.join(","),
                "dsm_grid",
              ),
            }
          : {}),
      })
      .where(eq(schema.sites.code, code));
  }
  // Read back: whatever won is the answer.
  const stored = await db.query.sites.findFirst({
    where: eq(schema.sites.code, code),
  });
  if (!stored) return text("No such site", 409);
  return Response.json(siteClaimReply(stored), {
    headers: { "cache-control": "no-store" },
  });
}

const UNITS = ["ftUS", "ft", "m"] as const;
const isUnit = (v: unknown): v is Horizontal["unit"] =>
  UNITS.includes(v as Horizontal["unit"]);
const str = (v: unknown, min: number, max: number) =>
  typeof v === "string" && v.length >= min && v.length <= max ? v : null;

function parseClaimRequest(v: unknown): ClaimRequest | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.jobId !== "string" || !/^[a-z0-9]{26}$/.test(o.jobId))
    return null;
  if (!Number.isInteger(o.attempt) || (o.attempt as number) < 1) return null;
  if (typeof o.site !== "string" || !/^[a-z0-9]{4}$/.test(o.site)) return null;

  // No system at all: the claim only asks whether the attempt may go on.
  if (o.horizontal === null) {
    if (o.vertical !== null || o.grid !== null) return null;
    return {
      jobId: o.jobId,
      attempt: o.attempt as number,
      site: o.site,
      horizontal: null,
      vertical: null,
      grid: null,
    };
  }
  const h = (o.horizontal ?? null) as Record<string, unknown> | null;
  if (!h || typeof h !== "object") return null;
  const code = str(h.code, 1, 40);
  const name = str(h.name, 0, 300);
  const wkt = str(h.wkt, 1, 40_000);
  const proj4 = str(h.proj4, 1, 4000);
  if (
    !code ||
    !/^(EPSG:\d{1,6}|custom)$/.test(code) ||
    name === null ||
    !wkt ||
    !proj4
  )
    return null;
  if (!isUnit(h.unit)) return null;
  const horizontal: Horizontal = { code, name, wkt, proj4, unit: h.unit };

  let vertical: Vertical | null = null;
  if (o.vertical !== null) {
    const vv = o.vertical as Record<string, unknown> | undefined;
    if (!vv || typeof vv !== "object") return null;
    const datum = str(vv.datum, 1, 300);
    const vName = str(vv.name, 0, 300);
    if (!datum || vName === null) return null;
    if (vv.unit !== null && !isUnit(vv.unit)) return null;
    vertical = { datum, name: vName, unit: vv.unit as Vertical["unit"] };
  }

  let grid: ClaimRequest["grid"] = null;
  if (o.grid !== null) {
    const g = o.grid;
    if (
      !Array.isArray(g) ||
      g.length !== 4 ||
      !g.every((n) => typeof n === "number" && Number.isFinite(n)) ||
      g[0] >= g[2] ||
      g[1] >= g[3]
    )
      return null;
    grid = [g[0], g[1], g[2], g[3]];
  }
  return {
    jobId: o.jobId,
    attempt: o.attempt as number,
    site: o.site,
    horizontal,
    vertical,
    grid,
  };
}

function text(message: string, status: number) {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain" },
  });
}

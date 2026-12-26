import { and, asc, desc, eq, gte, inArray, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import { outcomeOf, recordAttempt, STALLED } from "./attempts";
import { startConversion } from "./converter";
import { fromOwnPage, readJson } from "./http";
import { dayOfKey, isFlightKey, nextFlightKey } from "@/client/lib/dates";
import { dbTime } from "./siteClosed";
import { releaseCrsClaim } from "./siteCrs";
import {
  deletePrefix,
  isUniqueViolation,
  Refused,
  TRASHED_MESSAGE,
  trashedFlight,
  trashFlight,
} from "./trash";

export { isUniqueViolation };

/*
 * Flight uploads and their conversion (signed-in staff only; everyone
 * else gets 404, like a route that isn't there).
 *
 *   GET    /data/<code>/flights/jobs                          → { jobs: JobView[] } (unfinished, failed,
 *                                                               and those finished in the last 7 days)
 *   POST   /data/<code>/flights/jobs                          { dir, label, replace, another, files } → JobView
 *                                                               (files that are only a 3D mesh: added to
 *                                                               that live flight, see parseNewJob;
 *                                                               another: one more flight on the day `dir`,
 *                                                               whose key the server picks: 20261223-02 …)
 *   GET    /data/<code>/flights/jobs/<id>                     → JobView (reads the converter's status.json)
 *   PUT    /data/<code>/flights/jobs/<id>/files/<i>/parts/<n> one 50 MiB part (the last one the rest)
 *   POST   /data/<code>/flights/jobs/<id>/files/<i>/complete  finishes that file's upload → JobView
 *   POST   /data/<code>/flights/jobs/<id>/files/<i>/restart   { fingerprint } throws away what is uploaded
 *                                                               of that file, to send it again → JobView
 *   POST   /data/<code>/flights/jobs/<id>/start               all files in: starts the converter → JobView
 *   POST   /data/<code>/flights/jobs/<id>/retry               a failed job again (attempt + 1) → JobView
 *   DELETE /data/<code>/flights/jobs/<id>                     cancels: aborts uploads, deletes raw files and the row
 *   DELETE /data/<code>/flights/<key>                         deletes a published flight: it goes to the
 *                                                               trash for 30 days (src/server/trash.ts)
 *
 * Raw files go to R2 as multipart uploads under `sites/<code>/jobs/<id>/in/<role>/<name>`, in
 * 50 MiB parts (Cloudflare refuses requests over 100 MB). Each finished part is recorded in
 * flight_job_parts, so an upload resumes where it stopped. The converter (src/server/converter.ts)
 * writes its progress to `sites/<code>/jobs/<id>/status.json`.
 *
 * Resuming must not splice two different files into one. The browser sends a fingerprint of
 * each file when the job is created (SHA-256 of its first and last 1 MiB, size and modified
 * time; src/client/lib/flightFiles.ts) and again with every part and complete, in
 * X-File-Fingerprint: a file whose fingerprint differs is refused until it is restarted. Each
 * part also carries its own SHA-256 (X-Part-SHA256), checked against the bytes that arrived.
 */

type Env = { DB: D1Database; files: R2Bucket; CONVERTER_KEY?: string; CONVERTER_URL?: string };
type Db = ReturnType<typeof drizzle<typeof schema>>;
type JobRow = typeof schema.flightJobs.$inferSelect;
type SiteRow = typeof schema.sites.$inferSelect;
export type FlightAccess = { code: string; admin: boolean; by: string };

// ---------- shared contracts (the converter in the pipeline repo uses the same shapes)

export type Role = "ortho" | "dsm" | "pointcloud" | "mesh";
export type JobState = JobRow["state"];
export type Step =
  | "check"
  | "ortho"
  | "dsm"
  | "pointcloud"
  | "mesh"
  | "publish";
export type StepState = "pending" | "running" | "done" | "skipped" | "failed";
export type JobStatus = {
  jobId: string;
  attempt: number;
  state: "running" | "done" | "failed";
  steps: Record<Step, StepState>;
  live: ("2d" | "3d")[];
  message: string | null;
  warnings: string[];
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
};
type Unit = "ftUS" | "ft" | "m";
export type Horizontal = {
  code: string;
  name: string;
  wkt: string;
  proj4: string;
  unit: Unit;
};
export type Vertical = { datum: string; name: string; unit: Unit | null };
type Grid = [number, number, number, number];
export type ClaimRequest = {
  jobId: string;
  attempt: number;
  site: string;
  /**
   * Null (with vertical and grid null): only asks whether this attempt may still publish.
   * A job with only a mesh has no system of its own to send.
   */
  horizontal: Horizontal | null;
  vertical: Vertical | null;
  grid: Grid | null;
};
export type ClaimReply = {
  /** Null only when the site has no system yet (a claim that sent none). */
  horizontal: Horizontal | null;
  vertical: Vertical | null;
  grid: Grid | null;
};
export type JobRequest = {
  jobId: string;
  attempt: number;
  site: string;
  dir: string;
  label: string;
  /** No ortho: a job with only a mesh, which adds the mesh to a flight that is already live. */
  inputs: { ortho?: string; dsm?: string; pointcloud?: string; mesh?: string[] };
  previousPacks: string[];
};

export type NewJob = {
  dir: string;
  label: string;
  replace: boolean;
  /** One more flight on the day `dir` (a plain day): createJob picks its key. */
  another: boolean;
  /** Only a 3D mesh: it is added to the date's live flight, whose other layers stay. */
  meshOnly: boolean;
  files: { role: Role; name: string; size: number; fingerprint?: string }[];
};
// One entry of flight_jobs.files.
export type JobFile = {
  role: Role;
  name: string;
  size: number;
  key: string;
  uploadId: string | null;
  done: boolean;
  /** What the browser read of the file when the upload started; absent on jobs from before 2026-12-12. */
  fingerprint?: string;
};
export type JobView = {
  id: string;
  dir: string;
  label: string;
  state: JobState;
  attempt: number;
  files: {
    role: Role;
    name: string;
    size: number;
    done: boolean;
    fingerprint?: string;
  }[];
  partsDone: Record<number, number[]>;
  steps: Record<Step, StepState> | null;
  live: ("2d" | "3d")[];
  message: string | null;
  warnings: string[];
  startedAt: string | null;
  finishedAt: string | null;
  minutes: number | null;
  /** A failed job whose uploaded files were removed (after 30 days): it can't be retried. */
  inputsGone: boolean;
  /** When a part of the upload last arrived (UTC, "2026-12-10 23:05:00"), or null. */
  activityAt: string | null;
};

// ---------- limits

const GB = 1024 ** 3;
const MAX_FLIGHT_BYTES = 7 * GB;
const PART_SIZE = 50 * 1024 * 1024;
const MAX_FILES = 200;
const MAX_JSON_BYTES = 64 * 1024;
// The converter rewrites status.json at least every 2.5 min while it runs (a heartbeat), so a
// status 15 min old means it stopped. Before its first status the Worker may still be starting
// the container: up to 10 min of start attempts + a 5-min health wait (converter/worker
// START_WINDOW_MS + HEALTH_WAIT_MS), so a job with no status gets 20 min.
const STALL_MS = 15 * 60_000;
const NO_STATUS_MS = 20 * 60_000;
const MAX_RUN_MS = 75 * 60_000;
const KEEP_FINISHED_MS = 7 * 24 * 60 * 60_000;

const ROLES: Role[] = ["ortho", "dsm", "pointcloud", "mesh"];
const EXT: Record<Role, RegExp> = {
  ortho: /\.tiff?$/i,
  dsm: /\.tiff?$/i,
  pointcloud: /\.laz$/i,
  mesh: /./,
};
const ROLE_NAME: Record<Role, string> = {
  ortho: "orthomosaic",
  dsm: "elevation model (DSM)",
  pointcloud: "point cloud",
  mesh: "3D mesh",
};
// Plain file names only: they become part of an R2 key and of the converter's local paths.
const NAME = /^[A-Za-z0-9 _.+()-]{1,200}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const JOB_ID = /^[a-z0-9]{26}$/;

const partCount = (size: number) => Math.ceil(size / PART_SIZE);
const partBytes = (size: number, n: number) =>
  n < partCount(size) ? PART_SIZE : size - (partCount(size) - 1) * PART_SIZE;

const rawKey = (code: string, jobId: string, role: Role, name: string) =>
  `sites/${code.toLowerCase()}/jobs/${jobId}/in/${role}/${name}`;
export const jobPrefix = (code: string, jobId: string) =>
  `sites/${code.toLowerCase()}/jobs/${jobId}/`;
const statusKey = (code: string, jobId: string) =>
  `${jobPrefix(code, jobId)}status.json`;

// ---------- pure (tested)

/** A flight key on a real calendar date: yyyymmdd, or yyyymmdd-02 … -99 for more flights that day. */
function isFlightDate(dir: string) {
  if (!isFlightKey(dir)) return false;
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(dir);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return (
    t.getUTCFullYear() === y &&
    t.getUTCMonth() === mo - 1 &&
    t.getUTCDate() === d
  );
}

function formatGB(bytes: number) {
  const one = (bytes / GB).toFixed(1);
  // Just over the limit would read "7.0 GB"; show enough digits to see why.
  return one === "7.0" ? (bytes / GB).toFixed(2) : one;
}

export function parseNewJob(body: unknown): NewJob | string {
  const bad = "This isn't a flight upload.";
  if (!body || typeof body !== "object") return bad;
  const b = body as Record<string, unknown>;
  if (typeof b.dir !== "string" || !isFlightDate(b.dir))
    return "The flight date isn't a real date (yyyymmdd).";
  const label = b.label === undefined || b.label === null ? "" : b.label;
  if (
    typeof label !== "string" ||
    label.trim().length > 80 ||
    /[\x00-\x1f\x7f]/.test(label)
  )
    return "The label is at most 80 characters, on one line.";
  if (b.replace !== undefined && typeof b.replace !== "boolean") return bad;
  if (b.another !== undefined && typeof b.another !== "boolean") return bad;
  if (!Array.isArray(b.files) || b.files.length === 0) return bad;
  if (b.files.length > MAX_FILES)
    return `A flight has at most ${MAX_FILES} files.`;

  const files: NewJob["files"] = [];
  for (const f of b.files) {
    if (!f || typeof f !== "object") return bad;
    const { role, name, size, fingerprint } = f as Record<string, unknown>;
    if (!ROLES.includes(role as Role))
      return "Each file is an orthomosaic, DSM, point cloud or mesh.";
    const r = role as Role;
    if (typeof name !== "string" || !NAME.test(name) || name.includes(".."))
      return `"${String(name).slice(0, 80)}" isn't a file name the converter can use (letters, numbers, spaces, - _ . + ( ) only).`;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1)
      return `${name} is empty.`;
    if (!EXT[r].test(name)) return `${name} isn't a ${ROLE_NAME[r]} file.`;
    if (files.some((g) => g.role === r && g.name === name))
      return `${name} is listed twice.`;
    if (
      fingerprint !== undefined &&
      (typeof fingerprint !== "string" || !SHA256.test(fingerprint))
    )
      return bad;
    files.push({ role: r, name, size, ...(fingerprint ? { fingerprint } : {}) });
  }

  const of = (r: Role) => files.filter((f) => f.role === r);
  const mesh = of("mesh");
  // A mesh by itself is added to the flight that is already on the date (createJob checks
  // there is one). Anything else without an orthomosaic isn't a flight.
  const meshOnly = mesh.length === files.length;
  if (of("ortho").length === 0 && !meshOnly)
    return "A flight needs an orthomosaic.";
  for (const r of ["ortho", "dsm", "pointcloud"] as const)
    if (of(r).length > 1) return `A flight has one ${ROLE_NAME[r]}.`;
  if (mesh.length > 0) {
    const objs = mesh.filter((f) => /\.obj$/i.test(f.name)).length;
    if (objs === 0) return "The 3D mesh needs its .obj file.";
    if (objs > 1) return "The 3D mesh has more than one .obj file.";
  }
  // The converter can't place a mesh without it; in a whole flight that only costs the mesh layer.
  if (meshOnly && !mesh.some((f) => f.name.toLowerCase() === "offset.xyz"))
    return "The 3D mesh needs its offset.xyz file.";
  const total = files.reduce((s, f) => s + f.size, 0);
  if (total > MAX_FLIGHT_BYTES)
    return `This flight is ${formatGB(total)} GB; the limit is 7 GB.`;
  const another = b.another === true;
  if (another && (b.replace === true || meshOnly || b.dir !== dayOfKey(b.dir))) return bad;
  return {
    dir: b.dir,
    label: label.trim(),
    replace: b.replace === true,
    another,
    meshOnly,
    files,
  };
}

/** One upload or conversion per flight date at a time. */
export function canCreateJob(
  jobs: { dir: string; state: string }[],
  dir: string,
): boolean {
  return !jobs.some(
    (j) =>
      j.dir === dir && (j.state === "uploading" || j.state === "converting"),
  );
}

const parseFiles = (files: string) => JSON.parse(files) as JobFile[];

function parseWarnings(text: string): string[] {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v)
      ? v.filter((w): w is string => typeof w === "string")
      : [];
  } catch {
    return [];
  }
}

function minutesBetween(
  start: string | null,
  end: string | null,
): number | null {
  const ms = Date.parse(end ?? "") - Date.parse(start ?? "");
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 600)) / 100 : null;
}

/**
 * What the Manage page sees. For a converting job, the converter's status of the same attempt
 * decides: done or failed ends the job; a status not updated for 15 min, no status 15 min after
 * the start, or a run over 75 min fails it. Statuses of other attempts are ignored.
 */
export function jobView(
  row: JobRow,
  parts: { fileIndex: number; partNumber: number }[],
  status: JobStatus | null,
  now: number,
): JobView {
  const partsDone: Record<number, number[]> = {};
  for (const p of parts) (partsDone[p.fileIndex] ??= []).push(p.partNumber);
  for (const list of Object.values(partsDone)) list.sort((a, b) => a - b);

  const s =
    status && row.attempt > 0 && status.attempt === row.attempt ? status : null;
  let state = row.state;
  let message = row.error;
  let finishedAt = row.finishedAt;
  let minutes = row.minutes;
  if (row.state === "converting") {
    message = s?.message ?? null;
    if (s && (s.state === "done" || s.state === "failed")) {
      state = s.state;
      finishedAt = s.finishedAt ?? s.updatedAt;
      minutes = minutesBetween(row.startedAt, finishedAt);
      if (s.state === "failed")
        message = s.message || "The conversion failed. Retry it.";
    } else {
      const started = Date.parse(row.startedAt ?? "");
      const updated = s ? Date.parse(s.updatedAt) : started;
      const limit = s ? STALL_MS : NO_STATUS_MS;
      if (
        !Number.isFinite(started) ||
        now - started > MAX_RUN_MS ||
        !(now - updated <= limit)
      ) {
        state = "failed";
        message = STALLED;
        finishedAt = new Date(now).toISOString();
        minutes = null;
      }
    }
  }

  return {
    id: row.id,
    dir: row.dir,
    label: row.label,
    state,
    attempt: row.attempt,
    files: parseFiles(row.files).map(
      ({ role, name, size, done, fingerprint }) => ({
        role,
        name,
        size,
        done,
        ...(fingerprint ? { fingerprint } : {}),
      }),
    ),
    partsDone,
    steps: s?.steps ?? null,
    live: s?.live ?? [],
    message,
    warnings: s ? s.warnings : parseWarnings(row.warnings),
    startedAt: row.startedAt,
    finishedAt,
    minutes,
    inputsGone: row.inputsPurgedAt !== null,
    activityAt: row.activityAt,
  };
}

const STEPS: Step[] = [
  "check",
  "ortho",
  "dsm",
  "pointcloud",
  "mesh",
  "publish",
];
const STEP_STATES: StepState[] = [
  "pending",
  "running",
  "done",
  "skipped",
  "failed",
];
const str = (v: unknown, max: number) =>
  typeof v === "string" && v.length <= max ? v : null;

/** status.json as the converter wrote it, or null if it isn't one. */
function parseStatus(v: unknown): JobStatus | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (
    typeof o.attempt !== "number" ||
    !["running", "done", "failed"].includes(o.state as string)
  )
    return null;
  const updatedAt = str(o.updatedAt, 40);
  if (!updatedAt) return null;
  const rawSteps = (
    o.steps && typeof o.steps === "object" ? o.steps : {}
  ) as Record<string, unknown>;
  const steps = Object.fromEntries(
    STEPS.map((k) => [
      k,
      STEP_STATES.includes(rawSteps[k] as StepState)
        ? (rawSteps[k] as StepState)
        : "pending",
    ]),
  ) as Record<Step, StepState>;
  const live = Array.isArray(o.live)
    ? o.live.filter((l): l is "2d" | "3d" => l === "2d" || l === "3d")
    : [];
  const warnings = Array.isArray(o.warnings)
    ? o.warnings
        .filter((w): w is string => typeof w === "string")
        .map((w) => w.slice(0, 500))
    : [];
  return {
    jobId: str(o.jobId, 40) ?? "",
    attempt: o.attempt,
    state: o.state as JobStatus["state"],
    steps,
    live,
    message: str(o.message, 1000),
    warnings: warnings.slice(0, 20),
    startedAt: str(o.startedAt, 40) ?? updatedAt,
    updatedAt,
    finishedAt: str(o.finishedAt, 40),
  };
}

/** The coordinate system a site answers a claim with. */
export function siteClaimReply(site: SiteRow): ClaimReply {
  const grid = site.dsmGrid?.split(",").map(Number);
  return {
    horizontal:
      site.crsCode === null
        ? null
        : {
            code: site.crsCode,
            name: site.crsName ?? "",
            wkt: site.crsWkt ?? "",
            proj4: site.crsProj4 ?? "",
            unit: (site.crsUnit ?? "m") as Unit,
          },
    vertical:
      site.vDatum === null
        ? null
        : {
            datum: site.vDatum,
            name: site.vName ?? "",
            unit: (site.vUnit as Unit | null) ?? null,
          },
    grid:
      grid && grid.length === 4 && grid.every(Number.isFinite)
        ? (grid as Grid)
        : null,
  };
}

/** The stored horizontal system is exactly the one the flight reports (code and WKT). */
function sameHorizontal(site: SiteRow, h: Horizontal): boolean {
  return site.crsCode === h.code && site.crsWkt === h.wkt;
}

/** A job may start (or retry) only while no other job for its date is uploading or converting. */
export function canStartJob(
  jobs: { id: string; dir: string; state: string }[],
  job: { id: string; dir: string },
): boolean {
  return canCreateJob(
    jobs.filter((j) => j.id !== job.id),
    job.dir,
  );
}

/**
 * The first flight sets the site's system; later flights get the stored one back and the
 * converter compares. A site whose first flight had no heights (or no DSM grid) takes them
 * from a later flight, but only one whose horizontal system is exactly the stored one.
 */
export function claimSiteCrs(
  site: SiteRow,
  req: ClaimRequest,
): {
  set: Partial<
    Pick<
      typeof schema.sites.$inferInsert,
      | "crsCode"
      | "crsName"
      | "crsWkt"
      | "crsProj4"
      | "crsUnit"
      | "vDatum"
      | "vName"
      | "vUnit"
      | "dsmGrid"
    >
  > | null;
  reply: ClaimReply;
} {
  // No system sent: the claim only asks whether the attempt may go on. Nothing is set.
  if (!req.horizontal) return { set: null, reply: siteClaimReply(site) };
  const set: NonNullable<ReturnType<typeof claimSiteCrs>["set"]> = {};
  if (site.crsCode === null) {
    const h = req.horizontal;
    Object.assign(set, {
      crsCode: h.code,
      crsName: h.name,
      crsWkt: h.wkt,
      crsProj4: h.proj4,
      crsUnit: h.unit,
    });
  }
  // Heights and grid only come from a flight in the site's own system: one that claims the
  // horizontal system now, or whose horizontal is exactly the stored one.
  const sameSystem =
    site.crsCode === null || sameHorizontal(site, req.horizontal);
  if (sameSystem && site.vDatum === null && req.vertical) {
    const v = req.vertical;
    Object.assign(set, { vDatum: v.datum, vName: v.name, vUnit: v.unit });
  }
  if (sameSystem && site.dsmGrid === null && req.grid)
    set.dsmGrid = req.grid.join(",");
  const empty = Object.keys(set).length === 0;
  return {
    set: empty ? null : set,
    reply: siteClaimReply({ ...site, ...set }),
  };
}

// ---------- routes

export async function handleFlights(
  request: Request,
  env: Env,
  access: FlightAccess,
  rest: string[],
): Promise<Response> {
  if (!access.admin) return text("Not found", 404);
  const method = request.method;
  if (method !== "GET" && !fromOwnPage(request)) return text("Forbidden", 403);
  const db = drizzle(env.DB, { schema });
  const site = access.code.toUpperCase();

  // DELETE /flights/<key>
  if (rest.length === 1 && isFlightKey(rest[0])) {
    if (method !== "DELETE") return text("Method not allowed", 405);
    return deleteFlight(env, db, site, rest[0], access.by);
  }
  if (rest[0] !== "jobs") return text("Not found", 404);

  if (rest.length === 2 && rest[1] === "summary") {
    if (method !== "GET") return text("Method not allowed", 405);
    return json(await jobsSummary(db, site, Date.now()));
  }

  if (rest.length === 1) {
    if (method === "GET") return listJobs(env, db, site);
    if (method === "POST") return createJob(request, env, db, site, access.by);
    return text("Method not allowed", 405);
  }

  const id = rest[1];
  if (!JOB_ID.test(id)) return text("Not found", 404);
  const row = await findJob(db, site, id);
  if (!row) return text("Not found", 404);

  if (rest.length === 2) {
    if (method === "GET") return json(await refreshView(env, db, row));
    if (method === "DELETE") return deleteJob(env, db, row);
    return text("Method not allowed", 405);
  }

  if (rest.length === 3 && (rest[2] === "start" || rest[2] === "retry")) {
    if (method !== "POST") return text("Method not allowed", 405);
    const files = parseFiles(row.files);
    if (rest[2] === "start") {
      if (row.state !== "uploading")
        return text("This flight's conversion has already started.", 409);
      if (!files.every((f) => f.done))
        return text("Some files haven't finished uploading.", 409);
    } else if (row.state !== "failed") {
      return text("Only a failed conversion can be retried.", 409);
    } else if (row.inputsPurgedAt) {
      return text(
        "This flight's uploaded files were removed 30 days after it failed, so it can't be retried. Upload the flight again.",
        409,
      );
    }
    // The date's flight is in the trash: its packs are still in the date's folder.
    if (await trashedFlight(db, site, row.dir))
      return text(TRASHED_MESSAGE(formatDir(row.dir)), 409);
    const sameDate = await db
      .select({
        id: schema.flightJobs.id,
        dir: schema.flightJobs.dir,
        state: schema.flightJobs.state,
      })
      .from(schema.flightJobs)
      .where(
        and(
          eq(schema.flightJobs.siteCode, site),
          eq(schema.flightJobs.dir, row.dir),
        ),
      );
    if (!canStartJob(sameDate, row))
      return text(
        `Another upload for ${formatDir(row.dir)} is uploading or converting. Finish or cancel it first.`,
        409,
      );
    // Starting again clears the last attempt's time from the row: put it on record first
    // (nothing happens if it already is).
    await recordAttempt(env.DB, row, outcomeOf(row, "superseded"));
    const started = await startConversion(env, row);
    if (!started)
      return text("This upload changed in the meantime. Reload the page.", 409);
    // The converter refused the job or could not be reached: that attempt ended at once.
    if (started.state === "failed")
      await recordAttempt(env.DB, { ...started, minutes: started.minutes ?? 0 }, "failed");
    return json(jobView(started, [], null, Date.now()));
  }

  if (rest[2] === "files" && /^\d{1,3}$/.test(rest[3] ?? "")) {
    const i = Number(rest[3]);
    const file = parseFiles(row.files)[i];
    if (!file) return text("Not found", 404);
    if (rest.length === 6 && rest[4] === "parts") {
      if (method !== "PUT") return text("Method not allowed", 405);
      return uploadPart(request, env, db, row, i, file, rest[5]);
    }
    if (rest.length === 5 && rest[4] === "complete") {
      if (method !== "POST") return text("Method not allowed", 405);
      return completeFile(request, env, db, row, i, file);
    }
    if (rest.length === 5 && rest[4] === "restart") {
      if (method !== "POST") return text("Method not allowed", 405);
      return restartFile(request, env, db, row, i);
    }
  }
  return text("Not found", 404);
}

function findJob(db: Db, site: string, id: string) {
  return db.query.flightJobs.findFirst({
    where: and(
      eq(schema.flightJobs.id, id),
      eq(schema.flightJobs.siteCode, site),
    ),
  });
}

function partsOf(db: Db, ids: string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return db
    .select({
      jobId: schema.flightJobParts.jobId,
      fileIndex: schema.flightJobParts.fileIndex,
      partNumber: schema.flightJobParts.partNumber,
    })
    .from(schema.flightJobParts)
    .where(inArray(schema.flightJobParts.jobId, ids));
}

async function readStatus(env: Env, row: JobRow): Promise<JobStatus | null> {
  const obj = await env.files.get(statusKey(row.siteCode, row.id));
  if (!obj) return null;
  try {
    return parseStatus(await obj.json());
  } catch {
    return null;
  }
}

/** The job as the page sees it; a conversion that ended (or stopped responding) is saved. */
export async function refreshView(
  env: Env,
  db: Db,
  row: JobRow,
  parts?: { fileIndex: number; partNumber: number }[],
  /** "converting": read status.json only for a running conversion (the list; settled rows keep what was saved). */
  read: "all" | "converting" = "all",
): Promise<JobView> {
  const status =
    row.attempt > 0 &&
    (read === "all" ? row.state !== "uploading" : row.state === "converting")
      ? await readStatus(env, row)
      : null;
  const ownParts =
    parts ?? (row.state === "uploading" ? await partsOf(db, [row.id]) : []);
  const view = jobView(row, ownParts, status, Date.now());
  if (row.state === "converting" && view.state !== "converting") {
    const [saved] = await db
      .update(schema.flightJobs)
      .set({
        state: view.state,
        error: view.state === "failed" ? view.message : null,
        warnings: JSON.stringify(view.warnings),
        finishedAt: view.finishedAt,
        minutes: view.minutes,
      })
      .where(
        and(
          eq(schema.flightJobs.id, row.id),
          eq(schema.flightJobs.state, "converting"),
          eq(schema.flightJobs.attempt, row.attempt),
        ),
      )
      .returning({ id: schema.flightJobs.id });
    // The upload's part list is only needed to resume an upload.
    if (saved && view.state === "done")
      await db
        .delete(schema.flightJobParts)
        .where(eq(schema.flightJobParts.jobId, row.id));
    // The attempt goes on record for the Usage panel (src/server/attempts.ts). One that
    // stopped responding ran until the converter's last report, as far as anyone knows.
    if (saved) {
      const stalled = view.state === "failed" && view.message === STALLED;
      const last = status && status.attempt === row.attempt ? status.updatedAt : null;
      await recordAttempt(
        env.DB,
        {
          ...row,
          finishedAt: view.finishedAt,
          minutes: stalled ? (last ? minutesBetween(row.startedAt, last) : null) : view.minutes,
        },
        stalled ? "stalled" : view.state === "done" ? "done" : "failed",
      );
    }
    // Done: the system this job claimed for the site stays. Failed: it goes again, if the
    // site has no flight (src/server/siteCrs.ts).
    if (saved) await releaseCrsClaim(env, row.siteCode);
  }
  return view;
}

async function listJobs(env: Env, db: Db, site: string): Promise<Response> {
  const since = new Date(Date.now() - KEEP_FINISHED_MS).toISOString();
  const rows = await db
    .select()
    .from(schema.flightJobs)
    .where(
      and(
        eq(schema.flightJobs.siteCode, site),
        or(
          inArray(schema.flightJobs.state, [
            "uploading",
            "converting",
            "failed",
          ]),
          gte(schema.flightJobs.finishedAt, since),
        ),
      ),
    )
    .orderBy(desc(schema.flightJobs.createdAt));
  const parts = await partsOf(
    db,
    rows.filter((r) => r.state === "uploading").map((r) => r.id),
  );
  const jobs = await Promise.all(
    rows.map((r) =>
      refreshView(
        env,
        db,
        r,
        parts.filter((p) => p.jobId === r.id),
        "converting",
      ),
    ),
  );
  return json({ jobs });
}

// An upload counts as in progress while its parts keep arriving (someone's page is sending them).
const UPLOAD_ACTIVE_MS = 5 * 60_000;
export type JobsSummary = { active: number; marker: string };

/**
 * GET /flights/jobs/summary: what an idle Manage page asks once a minute. D1 only, no R2 reads:
 * how many jobs are converting or receiving parts, and a marker that changes whenever a job is
 * added, started, retried, finished or canceled, or a flight is deleted or restored.
 */
export async function jobsSummary(
  db: Db,
  site: string,
  now: number,
): Promise<JobsSummary> {
  const j = schema.flightJobs;
  const t = schema.deletedFlights;
  const recent = dbTime(new Date(now - UPLOAD_ACTIVE_MS));
  const n = (where: ReturnType<typeof sql>) =>
    sql`coalesce(sum(case when ${where} then 1 else 0 end), 0)`;
  const [[jobs], [trash]] = await Promise.all([
    db
      .select({
        active: sql<number>`${n(sql`${j.state} = 'converting' or (${j.state} = 'uploading' and ${j.activityAt} >= ${recent})`)}`,
        marker: sql<string>`count(*) || ':' || ${n(sql`${j.state} = 'uploading'`)} || ':' || ${n(sql`${j.state} = 'converting'`)} || ':' || ${n(sql`${j.state} = 'done'`)} || ':' || ${n(sql`${j.state} = 'failed'`)} || ':' || coalesce(sum(${j.attempt}), 0) || ':' || coalesce(max(${j.createdAt}), '') || ':' || coalesce(max(${j.startedAt}), '') || ':' || coalesce(max(${j.finishedAt}), '')`,
      })
      .from(j)
      .where(eq(j.siteCode, site)),
    db
      .select({
        marker: sql<string>`count(*) || ':' || coalesce(max(${t.deletedAt}), '') || ':' || coalesce(max(${t.restoredAt}), '')`,
      })
      .from(t)
      .where(eq(t.siteCode, site)),
  ]);
  return {
    active: Number(jobs?.active ?? 0),
    marker: `${jobs?.marker ?? ""}/${trash?.marker ?? ""}`,
  };
}

/** "Dec 23, 2026" for 20261223; "Dec 23, 2026 (flight 2)" for 20261223-02. */
function formatDir(dir: string) {
  const d = new Date(
    Date.UTC(+dir.slice(0, 4), +dir.slice(4, 6) - 1, +dir.slice(6, 8)),
  );
  const day = d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  return dir.length > 8 ? `${day} (flight ${Number(dir.slice(9))})` : day;
}

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
/** 26 random lowercase letters and digits (130 bits); the converter names packs after the first 5. */
function newJobId() {
  return [...crypto.getRandomValues(new Uint8Array(26))]
    .map((b) => ID_ALPHABET[b & 31])
    .join("");
}

/**
 * The key for one more flight on `day`: every key already used that day counts, live (its
 * folder), in a job of any state, or in the trash, so a new flight never lands in a folder that
 * something else may still write to or restore into.
 */
async function nextKey(env: Env, db: Db, site: string, day: string): Promise<string | null> {
  const code = site.toLowerCase();
  const taken: string[] = [];
  const prefix = `sites/${code}/${day}`;
  let cursor: string | undefined;
  do {
    const page = await env.files.list({ prefix, delimiter: "/", cursor });
    for (const p of page.delimitedPrefixes) taken.push(p.slice(`sites/${code}/`.length, -1));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const like = `${day}%`;
  const jobs = await db
    .select({ dir: schema.flightJobs.dir })
    .from(schema.flightJobs)
    .where(and(eq(schema.flightJobs.siteCode, site), sql`${schema.flightJobs.dir} LIKE ${like}`));
  const trashed = await db
    .select({ dir: schema.deletedFlights.dir })
    .from(schema.deletedFlights)
    .where(and(eq(schema.deletedFlights.siteCode, site), sql`${schema.deletedFlights.dir} LIKE ${like}`));
  taken.push(...jobs.map((j) => j.dir), ...trashed.map((t) => t.dir));
  return nextFlightKey(day, taken);
}

async function createJob(
  request: Request,
  env: Env,
  db: Db,
  site: string,
  by: string,
): Promise<Response> {
  const body = await readJson(request, MAX_JSON_BYTES);
  if (body instanceof Response) return body;
  const input = parseNewJob(body);
  if (typeof input === "string") return text(input, 400);
  const code = site.toLowerCase();
  if (input.another) {
    const key = await nextKey(env, db, site, input.dir);
    if (!key)
      return text(`${formatDir(input.dir)} has no room for another flight.`, 409);
    input.dir = key;
  }
  if (await trashedFlight(db, site, input.dir))
    return text(TRASHED_MESSAGE(formatDir(input.dir)), 409);
  const live =
    input.replace && !input.meshOnly
      ? null
      : await env.files.head(`sites/${code}/${input.dir}/flight.json`);
  // A later flight's key (-02 …) is only ever picked by the server: one named by the browser
  // must already be there, so -NN always stays in upload order.
  if (input.dir !== dayOfKey(input.dir) && !input.another && !(live ?? (await env.files.head(`sites/${code}/${input.dir}/flight.json`))))
    return text(`That flight of ${formatDir(input.dir)} isn't there any more. Reload the page.`, 409);
  if (input.meshOnly && !live)
    return text(
      `There's no flight on ${formatDir(input.dir)} to add the 3D mesh to. Upload the whole flight first.`,
      409,
    );
  if (!input.meshOnly && !input.replace && live)
    return text(
      `There's already a flight on ${formatDir(input.dir)}. Replace it, or add this one as another flight on that date.`,
      409,
    );
  const jobs = await db
    .select({ dir: schema.flightJobs.dir, state: schema.flightJobs.state })
    .from(schema.flightJobs)
    .where(eq(schema.flightJobs.siteCode, site));
  if (!canCreateJob(jobs, input.dir))
    return text(
      `A flight for ${formatDir(input.dir)} is already uploading or converting. Finish or cancel it first.`,
      409,
    );
  const id = newJobId();
  const files: JobFile[] = input.files.map((f) => ({
    ...f,
    key: rawKey(code, id, f.role, f.name),
    uploadId: null,
    done: false,
  }));
  let row: JobRow;
  try {
    [row] = await db
      .insert(schema.flightJobs)
      .values({
        id,
        siteCode: site,
        dir: input.dir,
        label: input.label,
        replace: input.replace && !input.meshOnly,
        files: JSON.stringify(files),
        createdBy: by,
      })
      .returning();
  } catch (e) {
    // Two creates for one key at once both pass the check above; the unique index
    // flight_jobs_one_active_per_date lets only one in. (Two "another" uploads at once can pick
    // the same key: the second is refused here and can simply be sent again.)
    if (isUniqueViolation(e))
      return text(
        input.another
          ? `Another upload just started on ${formatDir(dayOfKey(input.dir))}. Try again.`
          : `A flight for ${formatDir(input.dir)} is already uploading or converting. Finish or cancel it first.`,
        409,
      );
    throw e;
  }
  return json(jobView(row, [], null, Date.now()), 201);
}

const SNIFF_BYTES = 512;

const startsWith = (b: Uint8Array, sig: number[]) =>
  b.length >= sig.length && sig.every((v, k) => b[k] === v);

/**
 * Why a file's first bytes don't match its role, or null when they do: GeoTIFF/BigTIFF for the
 * orthomosaic and DSM, LAS/LAZ ("LASF") for the point cloud; for the mesh, JPEG/PNG textures and
 * plain-text .obj/.mtl/offset.xyz (no NUL bytes).
 */
export function wrongKind(role: Role, name: string, b: Uint8Array): string | null {
  const tiff =
    startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || // II*\0
    startsWith(b, [0x4d, 0x4d, 0x00, 0x2a]) || // MM\0*
    startsWith(b, [0x49, 0x49, 0x2b, 0x00]) || // BigTIFF, little-endian
    startsWith(b, [0x4d, 0x4d, 0x00, 0x2b]); // BigTIFF, big-endian
  if (role === "ortho" || role === "dsm")
    return tiff ? null : `${name} isn't a GeoTIFF. Upload the file your software exported.`;
  if (role === "pointcloud")
    return startsWith(b, [0x4c, 0x41, 0x53, 0x46]) // LASF
      ? null
      : `${name} isn't a LAZ point cloud. Upload the file your software exported.`;
  const lower = name.toLowerCase();
  if (/\.jpe?g$/.test(lower))
    return startsWith(b, [0xff, 0xd8, 0xff]) ? null : `${name} isn't a JPEG image.`;
  if (lower.endsWith(".png"))
    return startsWith(b, [0x89, 0x50, 0x4e, 0x47]) ? null : `${name} isn't a PNG image.`;
  return b.includes(0) ? `${name} isn't a text file.` : null;
}

/**
 * Changes the job's file list, re-reading and retrying if another request changed it first
 * (each file's upload can finish in its own request). `change` returns false to write nothing.
 */
async function changeFiles(
  db: Db,
  row: JobRow,
  change: (files: JobFile[]) => boolean,
): Promise<JobRow | null> {
  let current: JobRow | undefined = row;
  for (let tries = 0; tries < 5 && current; tries++) {
    const files = parseFiles(current.files);
    if (!change(files)) return current;
    const [saved] = await db
      .update(schema.flightJobs)
      .set({ files: JSON.stringify(files) })
      .where(
        and(
          eq(schema.flightJobs.id, current.id),
          eq(schema.flightJobs.files, current.files),
        ),
      )
      .returning();
    if (saved) return saved;
    current = await findJob(db, current.siteCode, current.id);
  }
  return null;
}

/**
 * Why this request can't continue the file, or null: the job has the file's fingerprint and
 * the browser's X-File-Fingerprint (read from the file it holds now) isn't the same.
 */
function fileChanged(request: Request, file: JobFile): string | null {
  if (!file.fingerprint) return null;
  return request.headers.get("x-file-fingerprint") === file.fingerprint
    ? null
    : `${file.name} changed since this upload started, so it can't be continued. Start that file over to upload it again from the beginning.`;
}

/**
 * A part's bytes on their way to R2, hashed as they pass: nothing is held back but the chunk
 * in hand. R2 needs a stream of known length, hence the FixedLengthStream.
 */
function hashing(body: ReadableStream<Uint8Array>, length: number) {
  // (Typed through a cast: Node's own Crypto type, which has no DigestStream, wins here.)
  const digest = new (
    crypto as unknown as { DigestStream: typeof DigestStream }
  ).DigestStream("SHA-256");
  const writer = digest.getWriter();
  // Read only after the upload succeeded; a failed upload must not leave it unhandled.
  digest.digest.catch(() => {});
  const through = new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      await writer.write(chunk);
      controller.enqueue(chunk);
    },
    flush: () => writer.close(),
  });
  return {
    body: body.pipeThrough(through).pipeThrough(new FixedLengthStream(length)),
    sha256: async () =>
      [...new Uint8Array(await digest.digest)]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join(""),
  };
}

async function uploadPart(
  request: Request,
  env: Env,
  db: Db,
  row: JobRow,
  i: number,
  file: JobFile,
  partParam: string | undefined,
): Promise<Response> {
  if (row.state !== "uploading")
    return text("This flight's upload is finished.", 409);
  if (file.done) return text("This file is already uploaded.", 409);
  const changed = fileChanged(request, file);
  if (changed) return text(changed, 409);
  const n = /^\d{1,5}$/.test(partParam ?? "") ? Number(partParam) : 0;
  if (n < 1 || n > partCount(file.size)) return text("Bad part number", 400);
  const length = request.headers.get("content-length");
  if (!length || !request.body) return text("Length required", 411);
  const want = partBytes(file.size, n);
  if (Number(length) > PART_SIZE) return text("Part too large", 413);
  if (Number(length) !== want)
    return text(`Part ${n} of ${file.name} is ${want} bytes.`, 400);

  // The file's multipart upload starts with its first part.
  let uploadId = file.uploadId;
  if (!uploadId) {
    const upload = await env.files.createMultipartUpload(file.key, {
      httpMetadata: { contentType: "application/octet-stream" },
    });
    let winner = upload.uploadId;
    const saved = await changeFiles(db, row, (files) => {
      if (files[i].uploadId) {
        winner = files[i].uploadId;
        return false;
      }
      files[i].uploadId = upload.uploadId;
      return true;
    });
    if (winner !== upload.uploadId || !saved)
      await upload.abort().catch(() => {});
    if (!saved)
      return text("This upload changed in the meantime. Try again.", 409);
    uploadId = winner;
  }
  const sent = request.headers.get("x-part-sha256");
  if (sent !== null && !SHA256.test(sent)) return text("Bad part hash", 400);
  const checked = sent ? hashing(request.body, want) : null;
  const part = await env.files
    .resumeMultipartUpload(file.key, uploadId)
    .uploadPart(n, checked ? checked.body : request.body);
  if (checked && (await checked.sha256()) !== sent) {
    // R2 holds the damaged part under this number until it is sent again; forget any
    // earlier record of it, so the upload can't finish without that.
    await db
      .delete(schema.flightJobParts)
      .where(
        and(
          eq(schema.flightJobParts.jobId, row.id),
          eq(schema.flightJobParts.fileIndex, i),
          eq(schema.flightJobParts.partNumber, n),
        ),
      );
    return text(
      `Part ${n} of ${file.name} didn't arrive as it was sent. Send it again.`,
      422,
    );
  }
  await db
    .insert(schema.flightJobParts)
    .values({
      jobId: row.id,
      fileIndex: i,
      partNumber: n,
      etag: part.etag,
      size: want,
    })
    .onConflictDoUpdate({
      target: [
        schema.flightJobParts.jobId,
        schema.flightJobParts.fileIndex,
        schema.flightJobParts.partNumber,
      ],
      set: { etag: part.etag, size: want },
    });
  // The daily sweep cancels an upload nothing has arrived for in 7 days (src/server/sweep.ts).
  await db
    .update(schema.flightJobs)
    .set({ activityAt: dbTime(new Date()) })
    .where(eq(schema.flightJobs.id, row.id));
  return json({ partNumber: n });
}

/** R2 says the multipart upload (or one of its parts) is no longer there: it can't be finished. */
function uploadGone(e: unknown): boolean {
  return /does not exist|could not be found|NoSuchUpload|InvalidPart|1002[45]/i.test(
    String((e as Error)?.message ?? e),
  );
}

/**
 * Finishes one file's upload. Safe to call any number of times, also at once: R2 finishes the
 * multipart upload before the database records it, so a retry (the reply was lost, or the
 * database write failed) or a second request finds the upload gone and the finished file
 * there. That file, at its full size and of the right kind, counts as done.
 */
async function completeFile(
  request: Request,
  env: Env,
  db: Db,
  row: JobRow,
  i: number,
  file: JobFile,
): Promise<Response> {
  if (file.done) return json(await refreshView(env, db, row));
  if (row.state !== "uploading")
    return text("This flight's upload is finished.", 409);
  const changed = fileChanged(request, file);
  if (changed) return text(changed, 409);
  if (!file.uploadId)
    return text(`Nothing of ${file.name} is uploaded yet.`, 400);
  const parts = await db
    .select()
    .from(schema.flightJobParts)
    .where(
      and(
        eq(schema.flightJobParts.jobId, row.id),
        eq(schema.flightJobParts.fileIndex, i),
      ),
    )
    .orderBy(asc(schema.flightJobParts.partNumber));
  const stored = parts.reduce((s, p) => s + p.size, 0);
  const complete =
    parts.length === partCount(file.size) &&
    parts.every((p, k) => p.partNumber === k + 1);
  if (!complete || stored !== file.size) {
    // Another request may have finished this file (and cleared nothing): look again.
    const now = await findJob(db, row.siteCode, row.id);
    if (now && parseFiles(now.files)[i]?.done)
      return json(await refreshView(env, db, now));
    return text(
      `${file.name} has ${stored} of its ${file.size} bytes uploaded. Upload the missing parts.`,
      400,
    );
  }
  const startOver = async (message: string) => {
    // Only this upload is thrown away: not one that started since this request read the job.
    const now = await findJob(db, row.siteCode, row.id);
    const current = now ? parseFiles(now.files)[i] : undefined;
    if (current?.done) return json(await refreshView(env, db, now!));
    if (!current || current.uploadId !== file.uploadId)
      return text("This upload changed in the meantime. Try again.", 409);
    await env.files.delete(file.key);
    await db
      .delete(schema.flightJobParts)
      .where(
        and(
          eq(schema.flightJobParts.jobId, row.id),
          eq(schema.flightJobParts.fileIndex, i),
        ),
      );
    await changeFiles(db, row, (files) => {
      if (files[i].uploadId !== file.uploadId || files[i].done) return false;
      files[i].uploadId = null;
      return true;
    });
    return text(message, 400);
  };
  let size: number;
  try {
    const obj = await env.files
      .resumeMultipartUpload(file.key, file.uploadId)
      .complete(parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })));
    size = obj.size;
  } catch (e) {
    // complete() ran before: the upload is gone and the finished file is there.
    const there = await env.files.head(file.key);
    if (!there) {
      // Not a lost upload (R2 had a bad moment): the browser tries again.
      if (!uploadGone(e)) throw e;
      return startOver(
        `The upload of ${file.name} was lost before it finished. Upload it again.`,
      );
    }
    size = there.size;
  }
  // Shouldn't happen (every part's length is checked); start this file over.
  if (size !== file.size)
    return startOver(`${file.name} didn't arrive whole. Upload it again.`);
  // A file whose first bytes aren't its kind (a renamed file) never reaches the converter.
  const head = await env.files.get(file.key, {
    range: { offset: 0, length: SNIFF_BYTES },
  });
  if (!head)
    return startOver(`${file.name} couldn't be read back. Upload it again.`);
  const wrong = wrongKind(
    file.role,
    file.name,
    new Uint8Array(await head.arrayBuffer()),
  );
  if (wrong) return startOver(wrong);
  const saved = await changeFiles(db, row, (files) => {
    if (files[i].done) return false;
    files[i].done = true;
    return true;
  });
  if (!saved)
    return text("This upload changed in the meantime. Try again.", 409);
  return json(await refreshView(env, db, saved));
}

/**
 * Throws away what is uploaded of one file (its parts, or the finished file) and takes the
 * fingerprint of the file the browser holds now, so it is sent again from the beginning.
 */
async function restartFile(
  request: Request,
  env: Env,
  db: Db,
  row: JobRow,
  i: number,
): Promise<Response> {
  if (row.state !== "uploading")
    return text("This flight's upload is finished.", 409);
  const body = await readJson(request, MAX_JSON_BYTES);
  if (body instanceof Response) return body;
  const fingerprint = (body as { fingerprint?: unknown } | null)?.fingerprint;
  if (typeof fingerprint !== "string" || !SHA256.test(fingerprint))
    return text("This isn't a file's fingerprint.", 400);
  let old: JobFile | undefined;
  const saved = await changeFiles(db, row, (files) => {
    old = { ...files[i] };
    files[i].uploadId = null;
    files[i].done = false;
    files[i].fingerprint = fingerprint;
    return true;
  });
  if (!saved || !old)
    return text("This upload changed in the meantime. Try again.", 409);
  if (old.uploadId && !old.done)
    await env.files
      .resumeMultipartUpload(old.key, old.uploadId)
      .abort()
      .catch(() => {});
  await env.files.delete(old.key);
  await db
    .delete(schema.flightJobParts)
    .where(
      and(
        eq(schema.flightJobParts.jobId, row.id),
        eq(schema.flightJobParts.fileIndex, i),
      ),
    );
  return json(await refreshView(env, db, saved));
}

/** Cancels an upload or clears a finished job: never while the converter is working on it. */
async function deleteJob(env: Env, db: Db, row: JobRow): Promise<Response> {
  // Marked canceled first, so a start can't slip in while the files are deleted.
  const [canceled] = await db
    .update(schema.flightJobs)
    .set({ state: "canceled" })
    .where(
      and(
        eq(schema.flightJobs.id, row.id),
        eq(schema.flightJobs.siteCode, row.siteCode),
        ne(schema.flightJobs.state, "converting"),
      ),
    )
    .returning();
  if (!canceled) return text("Wait for the conversion to finish.", 409);
  await removeJob(env, db, canceled);
  return json({ ok: true });
}

/**
 * Removes a job that is marked canceled: aborts its unfinished uploads, deletes its raw files
 * and its rows. Safe to run again on a job it didn't finish removing (the daily sweep does).
 */
export async function removeJob(env: Env, db: Db, row: JobRow): Promise<void> {
  for (const f of parseFiles(row.files))
    if (f.uploadId && !f.done)
      await env.files
        .resumeMultipartUpload(f.key, f.uploadId)
        .abort()
        .catch(() => {});
  await deletePrefix(env, jobPrefix(row.siteCode, row.id));
  await db
    .delete(schema.flightJobParts)
    .where(eq(schema.flightJobParts.jobId, row.id));
  // The row is about to go: its last attempt stays on record (if it is not there already).
  await recordAttempt(env.DB, row, "canceled");
  await db
    .delete(schema.flightJobs)
    .where(
      and(
        eq(schema.flightJobs.id, row.id),
        eq(schema.flightJobs.state, "canceled"),
      ),
    );
  await releaseCrsClaim(env, row.siteCode);
}

/**
 * A published flight goes to the trash: only its flight.json is removed (it disappears from
 * site.json at once), and an owner can restore it for 30 days (src/server/trash.ts).
 */
async function deleteFlight(
  env: Env,
  db: Db,
  site: string,
  dir: string,
  by: string,
): Promise<Response> {
  try {
    await trashFlight(env, db, site, dir, by);
  } catch (e) {
    if (e instanceof Refused) return text(e.message, e.status);
    throw e;
  }
  return json({ ok: true });
}

function json(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

function text(message: string, status: number) {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain" },
  });
}

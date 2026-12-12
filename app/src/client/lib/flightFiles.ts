/*
 * Picking a photogrammetry export for upload (Manage page): which files in the folder are the
 * flight's inputs, and which parts of an unfinished upload are still to send. Pure, so it is
 * tested without a browser. The server's rules are in src/server/flights.ts.
 */

export type Role = "ortho" | "dsm" | "pointcloud" | "mesh";
export type Missing = "dsm" | "pointcloud" | "mesh";

export type PickedFile = { name: string; size: number; path: string };
export type Input = {
  role: Role;
  name: string;
  size: number;
  /** Position in `inputs`, which is the job's `files` index (the server's fileIndex). */
  index: number;
  /** Position in the list passed to classifyExports, to find the File again. */
  source: number;
};
export type Classified = {
  /** The flight's files in upload order (ortho, DSM, point cloud, mesh): the job's `files` array. */
  inputs: Input[];
  ignored: string[];
  missing: Missing[];
  totalBytes: number;
  /** yyyy-mm-dd from a yyyymmdd file name prefix (for a mesh alone, its folder's name). */
  date: string | null;
  /** Only a 3D mesh was picked: it is added to the date's flight, whose other layers stay. */
  meshOnly: boolean;
  error: string | null;
};

/** What planResume reads of the server's job (see JobView in src/server/flights.ts). */
export type JobView = {
  id: string;
  dir: string;
  label: string;
  state: "uploading" | "converting" | "done" | "failed" | "canceled";
  attempt: number;
  files: {
    role: Role;
    name: string;
    size: number;
    done: boolean;
    /** What was read of the file when the upload started; absent on older uploads. */
    fingerprint?: string;
  }[];
  partsDone: Record<number, number[]>;
  steps: Record<
    "check" | "ortho" | "dsm" | "pointcloud" | "mesh" | "publish",
    "pending" | "running" | "done" | "skipped" | "failed"
  > | null;
  live: ("2d" | "3d")[];
  message: string | null;
  warnings: string[];
  startedAt: string | null;
  finishedAt: string | null;
  minutes: number | null;
  /** A failed job whose uploaded files were removed (after 30 days): it can't be retried. */
  inputsGone?: boolean;
};

const GB = 1024 ** 3;
export const MAX_FLIGHT_BYTES = 7 * GB;
export const PART_SIZE = 50 * 1024 * 1024;

export const partCount = (size: number) => Math.ceil(size / PART_SIZE);
/** Bytes of part n (1-based): all parts are 50 MiB but the last. */
export const partBytes = (size: number, n: number) =>
  n < partCount(size) ? PART_SIZE : size - (partCount(size) - 1) * PART_SIZE;

export function formatGB(bytes: number): string {
  return `${(bytes / GB).toFixed(1)} GB`;
}

/** Sizes of any scale, for messages: "812 MB", "3.2 GB". */
export function formatSize(bytes: number): string {
  if (bytes >= GB / 2) return formatGB(bytes);
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

// What the server accepts as a file name (it becomes part of a storage key).
const NAME = /^[A-Za-z0-9 _.+()-]{1,200}$/;

const TIFF = /\.tiff?$/i;
const LAZ = /\.laz$/i;
// orthomosaic, orthophoto, odm_orthophoto, Pix4Dmapper's transparent_mosaic
const ORTHO_NAME = /ortho|mosaic/i;
const DSM_NAME = /(^|[^a-z])(dsm|dem)([^a-z]|$)|elevation/i;
const CLOUD_NAME = /dense|point.?cloud|georeferenced_model/i;
const NOT_CLOUD = /mesh|terrain|ground|sparse/i;
// A tile of a split ortho or DSM (…_0_0.tif): the converter needs the whole file.
const TILE = /_\d+_\d+\.tiff?$/i;
// What a mesh folder sends: the model, its materials and textures, and the offset.
const MESH_FILE = /\.(obj|mtl|jpe?g|png|xyz)$/i;

const dirOf = (f: PickedFile) => f.path.split("/").filter(Boolean).slice(0, -1).join("/");

/**
 * Folders holding a 3D mesh the converter can build: an .obj with an offset.xyz beside it
 * (PIX4Dmatic's "…-obj_mesh" folder). Without offset.xyz the converter can't place the mesh,
 * so the folder isn't sent at all.
 */
function meshDirs(files: PickedFile[]): Set<string> {
  const byDir = new Map<string, { obj: boolean; offset: boolean }>();
  for (const f of files) {
    const d = byDir.get(dirOf(f)) ?? { obj: false, offset: false };
    if (/\.obj$/i.test(f.name)) d.obj = true;
    if (f.name.toLowerCase() === "offset.xyz") d.offset = true;
    byDir.set(dirOf(f), d);
  }
  return new Set([...byDir].filter(([, d]) => d.obj && d.offset).map(([dir]) => dir));
}

/** Of several candidates for one input, drop tiles when a whole file is there too. */
function narrow(c: PickedFile[]): PickedFile[] {
  const whole = c.filter((f) => !TILE.test(f.name));
  return c.length > 1 && whole.length ? whole : c;
}

/** Which input each file is, by its name, from any photogrammetry software's usual naming. */
function rolesOf(files: PickedFile[]): (Role | null)[] {
  const meshes = meshDirs(files);
  const isMesh = (f: PickedFile) => meshes.has(dirOf(f)) && MESH_FILE.test(f.name);
  const rest = files.filter((f) => !isMesh(f));
  const ortho = new Set(narrow(rest.filter((f) => TIFF.test(f.name) && ORTHO_NAME.test(f.name))));
  const dsm = new Set(
    narrow(rest.filter((f) => TIFF.test(f.name) && !ortho.has(f) && DSM_NAME.test(f.name))),
  );
  const lazs = rest.filter((f) => LAZ.test(f.name));
  const named = lazs.filter((f) => CLOUD_NAME.test(f.name) && !NOT_CLOUD.test(f.name));
  // A single .laz is the point cloud whatever it's called; among several, only a named one.
  const cloud = new Set(named.length ? named : lazs.length === 1 ? lazs : []);
  return files.map((f) =>
    isMesh(f)
      ? "mesh"
      : ortho.has(f)
        ? "ortho"
        : dsm.has(f)
          ? "dsm"
          : cloud.has(f)
            ? "pointcloud"
            : null,
  );
}

function dateOf(name: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(name);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  const real =
    y >= 2000 &&
    y <= 2100 &&
    t.getUTCFullYear() === y &&
    t.getUTCMonth() === mo - 1 &&
    t.getUTCDate() === d;
  return real ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

const ORDER: Role[] = ["ortho", "dsm", "pointcloud", "mesh"];
const ROLE_LABEL: Record<Role, string> = {
  ortho: "orthomosaic",
  dsm: "elevation model (DSM)",
  pointcloud: "point cloud",
  mesh: "3D mesh",
};

export function classifyExports(files: PickedFile[]): Classified {
  const found: Omit<Input, "index">[] = [];
  const ignored: string[] = [];
  const roles = rolesOf(files);
  files.forEach((f, source) => {
    const role = roles[source];
    if (role) found.push({ role, name: f.name, size: f.size, source });
    else ignored.push(f.name);
  });
  const inputs: Input[] = ORDER.flatMap((r) =>
    found.filter((i) => i.role === r),
  ).map((i, index) => ({ ...i, index }));
  const has = (r: Role) => inputs.some((i) => i.role === r);
  const missing = (["dsm", "pointcloud", "mesh"] as const).filter(
    (r) => !has(r),
  );
  const totalBytes = inputs.reduce((s, i) => s + i.size, 0);
  // The mesh folder picked by itself ("20261201DEMO-obj_mesh"), with nothing else of a flight.
  const meshOnly = has("mesh") && inputs.every((i) => i.role === "mesh");
  const meshFolder = meshOnly
    ? (dirOf(files[inputs[0].source]).split("/").pop() ?? "")
    : "";
  const date =
    dateOf(inputs.find((i) => i.role === "ortho")?.name ?? "") ??
    dateOf(inputs[0]?.name ?? "") ??
    dateOf(meshFolder);

  let error: string | null = null;
  if (!has("ortho") && !meshOnly)
    error = "No orthomosaic found (a GeoTIFF with \"ortho\" in its name, such as site-orthomosaic.tif).";
  if (!error)
    for (const r of ["ortho", "dsm", "pointcloud"] as const)
      if (inputs.filter((i) => i.role === r).length > 1)
        error = `More than one ${ROLE_LABEL[r]} found. Pick the files of one flight.`;
  if (!error) {
    const bad = inputs.find((i) => !NAME.test(i.name) || i.name.includes(".."));
    if (bad)
      error = `"${bad.name}" isn't a file name the converter can use (letters, numbers, spaces, - _ . + ( ) only). Rename it and pick again.`;
  }
  if (!error && has("mesh")) {
    const objs = inputs.filter(
      (i) => i.role === "mesh" && /\.obj$/i.test(i.name),
    ).length;
    if (objs !== 1)
      error =
        objs === 0
          ? "The 3D mesh folder needs its .obj file."
          : "More than one 3D mesh found. Pick the files of one flight.";
  }
  if (!error && totalBytes > MAX_FLIGHT_BYTES) {
    // Just over the limit would read "7.0 GB"; show enough digits to see why.
    const size =
      formatGB(totalBytes) === "7.0 GB"
        ? `${(totalBytes / GB).toFixed(2)} GB`
        : formatGB(totalBytes);
    error = `These files add up to ${size}; the limit is 7 GB.`;
  }
  return { inputs, ignored, missing, totalBytes, date, meshOnly, error };
}

export type ResumePlan =
  | { ok: true; todo: { fileIndex: number; parts: number[] }[] }
  | { ok: false; error: string };

/**
 * Which parts of an unfinished upload still have to be sent, given the files the person picked
 * again. The picked set has to be the job's files: same role, name and size.
 */
export function planResume(
  job: Pick<JobView, "files" | "partsDone">,
  picked: { role: Role; name: string; size: number }[],
): ResumePlan {
  const refuse = (detail: string): ResumePlan => ({
    ok: false,
    error: `This isn't the same file as before (${detail}). Pick the original files, or cancel the upload.`,
  });
  for (const f of job.files) {
    const p = picked.find((q) => q.role === f.role && q.name === f.name);
    if (!p) return refuse(`${f.name} is missing`);
    if (p.size !== f.size)
      return refuse(
        `${f.name} is ${formatSize(p.size)} now and was ${formatSize(f.size)}`,
      );
  }
  const extra = picked.find(
    (q) => !job.files.some((f) => f.role === q.role && f.name === q.name),
  );
  if (extra) return refuse(`${extra.name} wasn't part of the upload`);

  const todo: { fileIndex: number; parts: number[] }[] = [];
  job.files.forEach((f, fileIndex) => {
    if (f.done) return;
    const have = new Set(job.partsDone[fileIndex] ?? []);
    const parts: number[] = [];
    for (let n = 1; n <= partCount(f.size); n++)
      if (!have.has(n)) parts.push(n);
    todo.push({ fileIndex, parts });
  });
  return { ok: true, todo };
}

/**
 * The File for each of the job's files (by the job's file index), found by role and name among
 * the picked inputs. `files` is the list that was passed to classifyExports.
 */
export function mapSources<T>(
  jobFiles: { role: Role; name: string }[],
  inputs: Pick<Input, "role" | "name" | "source">[],
  files: T[],
): Map<number, T> {
  const map = new Map<number, T>();
  jobFiles.forEach((f, i) => {
    const input = inputs.find((q) => q.role === f.role && q.name === f.name);
    if (input) map.set(i, files[input.source]);
  });
  return map;
}

const FINGERPRINT_EDGE = 1024 * 1024;

export async function sha256Hex(data: BufferSource): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * A cheap fingerprint of a file, to tell on resume that it is still the file the upload began
 * with: SHA-256 of its first 1 MiB, its last 1 MiB, its size and its modified time. It reads
 * 2 MiB at most, never the whole file.
 */
export async function fileFingerprint(
  file: Pick<File, "size" | "lastModified" | "slice">,
): Promise<string> {
  const first = await file.slice(0, FINGERPRINT_EDGE).arrayBuffer();
  const last = await file
    .slice(Math.max(0, file.size - FINGERPRINT_EDGE))
    .arrayBuffer();
  const tail = new TextEncoder().encode(`|${file.size}|${file.lastModified}`);
  const all = new Uint8Array(first.byteLength + last.byteLength + tail.byteLength);
  all.set(new Uint8Array(first), 0);
  all.set(new Uint8Array(last), first.byteLength);
  all.set(tail, first.byteLength + last.byteLength);
  return sha256Hex(all);
}

/**
 * The job's files (by index) that are no longer the ones the upload began with: their
 * fingerprint now differs from the one the server holds. Files of an upload from before
 * fingerprints have none and are never listed.
 */
export function changedFiles(
  job: Pick<JobView, "files">,
  now: Map<number, string>,
): number[] {
  return job.files.flatMap((f, i) =>
    f.fingerprint && now.has(i) && now.get(i) !== f.fingerprint ? [i] : [],
  );
}

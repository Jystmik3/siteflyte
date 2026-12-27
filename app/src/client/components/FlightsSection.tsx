import { useRouter } from "@tanstack/react-router";
import { Heading, Text } from "@astryxdesign/core/Text";
import { FolderOpen, Trash2, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { HelpLink, WithHelp } from "@/client/components/HelpLink";
import { Button } from "@/client/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/client/components/ui/dialog";
import { Input } from "@/client/components/ui/input";
import { Spinner } from "@/client/components/ui/spinner";
import {
  changedFiles,
  classifyExports,
  fileFingerprint,
  formatSize,
  mapSources,
  PART_SIZE,
  partBytes,
  planResume,
  sha256Hex,
  type Classified,
  type JobView,
  type Role,
} from "@/client/lib/flightFiles";
import { FAILED_HELP, STOPPED_HELP } from "@/client/lib/helpLinks";
import { dayOfKey, flightName, isFlightKey, isoOf, longDate, ownLabel } from "@/client/lib/dates";
import {
  createPoller,
  flightsSignature,
  hasActiveJob,
  jobsSignature,
  mergeJobs,
  startingTooLong,
  type Mode,
  type PolledJob,
  type Poller,
  type Summary,
  type Tick,
} from "@/client/lib/jobPolling";

/*
 * Manage page: flights. Pick a photogrammetry export folder (or its files); the browser finds the
 * orthomosaic, DSM, point cloud and mesh, uploads them in 50 MiB parts that can resume after a
 * stop, then asks the converter to build the web version (src/server/flights.ts). Admin only.
 * A resumed upload only continues with the very same files: each file's fingerprint is read
 * again and compared (a changed file is started over), and every part goes up with its hash.
 * With `only` (a day, "YYYYMMDD") the section is that day's alone: its flights, its uploads,
 * and every upload is filed under it.
 */

type Flight = {
  dir: string;
  date: string;
  label: string;
  layers: string[];
  /** Live in 2D while its 3D is still converting (written by the converter). */
  partial?: boolean;
  /** Live in 2D; its 3D failed. */
  failed3d?: boolean;
};
type Picked = { files: File[]; found: Classified };
type Plan = { fileIndex: number; parts: number[] }[];

const RETRIES = 3;
const ROLE_NAME: Record<Role, string> = {
  ortho: "Orthomosaic",
  dsm: "Elevation model (DSM)",
  pointcloud: "Point cloud",
  mesh: "3D mesh",
};
const STEP_NAME = {
  check: "Check the files",
  ortho: "Orthomosaic",
  dsm: "Elevation model",
  pointcloud: "Point cloud",
  mesh: "3D mesh",
  publish: "Publish",
} as const;
const STEP_STATE = {
  pending: "Waiting",
  running: "Working",
  done: "Done",
  skipped: "Skipped",
  failed: "Failed",
} as const;

class HttpError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}
class Canceled extends Error {}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
/** A job whose files are only a 3D mesh: it adds the mesh to the date's flight. */
const isMeshOnly = (job: Pick<JobView, "files">) =>
  job.files.length > 0 && job.files.every((f) => f.role === "mesh");
/** "flight", or "3D mesh" for a mesh-only job. */
const jobNoun = (job: Pick<JobView, "files"> | undefined) =>
  job && isMeshOnly(job) ? "3D mesh" : "flight";

/** "Nov 17" from a flight key; "Nov 17 (flight 2)" for one of the day's later flights. */
const shortDate = (dir: string) =>
  `${MONTHS[Number(dir.slice(4, 6)) - 1] ?? dir.slice(4, 6)} ${Number(dir.slice(6, 8))}` +
  (dir.length > 8 ? ` (flight ${Number(dir.slice(9))})` : "");
/** The flight key is on `day`. */
const onDay = (key: string, day: string) => isFlightKey(key) && dayOfKey(key) === day;

async function api<T>(
  url: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      cache: "no-store",
      headers: body
        ? { "content-type": "application/json", ...headers }
        : headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new HttpError("Couldn't reach the server. Check the connection.");
  }
  if (!res.ok)
    throw new HttpError(
      (await res.text()).slice(0, 300) || `Failed (${res.status})`,
      res.status,
    );
  return (await res.json()) as T;
}

const retryable = (e: unknown) =>
  e instanceof HttpError &&
  (e.status === undefined ||
    e.status >= 500 ||
    e.status === 408 ||
    // A part that didn't arrive as it was sent (its hash differs): send it again.
    e.status === 422 ||
    e.status === 429);

const message = (e: unknown) =>
  e instanceof Error ? e.message : "That didn't work.";

/** Each file's fingerprint as it is on disk now, by the job's file index. */
async function fingerprints(source: Map<number, File>) {
  const map = new Map<number, string>();
  for (const [i, file] of source) {
    try {
      map.set(i, await fileFingerprint(file));
    } catch {
      throw new Error(
        `${file.name} can't be read any more. Pick the files again.`,
      );
    }
  }
  return map;
}

export function FlightsSection({
  code,
  flights: allFlights,
  only,
  closed = false,
}: {
  code: string;
  flights: Flight[];
  only?: string;
  /** The site is closed: nothing can be uploaded, replaced or deleted, so no control for it shows. */
  closed?: boolean;
}) {
  const router = useRouter();
  const flights = only ? allFlights.filter((f) => onDay(f.dir, only)) : allFlights;
  const allKeys = allFlights.map((f) => f.dir);
  const base = `/data/${code.toLowerCase()}/flights`;
  const [jobs, setJobs] = useState<PolledJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [date, setDate] = useState("");
  const [label, setLabel] = useState("");
  const [confirmReplace, setConfirmReplace] = useState(false);
  // Where the picked files go when the date already has flights: "new" adds one more flight;
  // a flight key replaces that flight (or, for a mesh by itself, adds the mesh to it).
  const [target, setTarget] = useState("new");
  const [deleting, setDeleting] = useState<Flight | null>(null);
  const [active, setActive] = useState<{ id: string; dir: string } | null>(
    null,
  );
  const [progress, setProgress] = useState<{ sent: number; total: number }>({
    sent: 0,
    total: 0,
  });
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(
    null,
  );
  const [jobErrors, setJobErrors] = useState<Record<string, string>>({});
  // Files of an unfinished upload that changed on disk since it started.
  const [changed, setChanged] = useState<{
    id: string;
    files: number[];
    names: string[];
  } | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const folder = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const pickFor = useRef<string | null>(null);
  const sources = useRef<Map<string, Map<number, File>>>(new Map());
  const prints = useRef<Map<string, Map<number, string>>>(new Map());
  const canceled = useRef(false);
  const xhr = useRef<XMLHttpRequest | null>(null);
  // What the last answers said: the jobs, their signatures and the summary marker.
  const seen = useRef<{
    jobs: PolledJob[] | null;
    sig: string | null;
    flights: string | null;
    marker: string | null;
  }>({ jobs: null, sig: null, flights: null, marker: null });
  const mineRef = useRef<string | null>(null);
  const poller = useRef<Poller | null>(null);
  const busy = active !== null;
  mineRef.current = active?.id ?? failed?.id ?? null;

  /** The job list (and the summary marker); the flight list too when a job changed what's live. */
  const load = useCallback(async (): Promise<Tick> => {
    try {
      const [all, summary] = await Promise.all([
        api<{ jobs: PolledJob[] }>(`${base}/jobs`).then((r) => r.jobs),
        api<Summary>(`${base}/jobs/summary`),
      ]);
      const s = seen.current;
      const list = mergeJobs(
        s.jobs,
        only ? all.filter((j) => onDay(j.dir, only)) : all,
      );
      const sig = jobsSignature(list);
      const flights = flightsSignature(list);
      const changed = s.sig !== null && sig !== s.sig;
      // A job started, finished or went away here or elsewhere, or a flight was deleted or
      // restored: the flight list may have changed.
      const reload =
        (s.flights !== null && flights !== s.flights) ||
        (s.marker !== null && summary.marker !== s.marker);
      seen.current = { jobs: list, sig, flights, marker: summary.marker };
      setJobs(list);
      if (reload) await router.invalidate();
      return {
        active: hasActiveJob(list, mineRef.current, Date.now()),
        changed,
      };
    } catch (e) {
      setError(message(e));
      throw e;
    }
  }, [base, router, only]);

  /** One poll: the list while something runs; otherwise only the summary, and the list if it moved. */
  const check = useCallback(
    async (mode: Mode): Promise<Tick> => {
      const marker = seen.current.marker;
      if (mode === "active" || marker === null) return load();
      const s = await api<Summary>(`${base}/jobs/summary`);
      if (s.marker !== marker || (!only && s.active > 0)) return load();
      return { active: false, changed: false };
    },
    [base, load, only],
  );

  // Polls while this page isn't uploading itself (src/client/lib/jobPolling.ts has the schedule).
  useEffect(() => {
    if (busy) return;
    const p = createPoller({ tick: check, hidden: () => document.hidden });
    poller.current = p;
    const onVisibility = () => p.visibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      p.stop();
      if (poller.current === p) poller.current = null;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [check, busy]);

  /** Looks again now (after an action here), through the poller so requests don't overlap. */
  const refresh = () =>
    poller.current
      ? poller.current.poke()
      : load().then(
          () => {},
          () => {},
        );

  function put(
    url: string,
    blob: Blob,
    headers: Record<string, string>,
    sent: (n: number) => void,
  ) {
    return new Promise<void>((resolve, reject) => {
      const x = new XMLHttpRequest();
      xhr.current = x;
      x.open("PUT", url);
      x.setRequestHeader("content-type", "application/octet-stream");
      for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
      x.upload.onprogress = (e) => sent(e.loaded);
      x.onload = () =>
        x.status >= 200 && x.status < 300
          ? resolve()
          : reject(
              new HttpError(
                x.responseText.slice(0, 300) || `Upload failed (${x.status})`,
                x.status,
              ),
            );
      x.onerror = () => reject(new HttpError("Upload failed: network error."));
      x.onabort = () => reject(new Canceled());
      x.send(blob);
    });
  }

  /** One request, tried again up to 3 times when it failed for a reason that may pass. */
  async function withRetry<T>(work: () => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      if (canceled.current) throw new Canceled();
      try {
        return await work();
      } catch (e) {
        if (e instanceof Canceled || !retryable(e) || tries >= RETRIES) throw e;
        await new Promise((r) => setTimeout(r, 1000 * 2 ** tries));
      }
    }
  }

  /** Sends the parts in `todo`, completes each file, then starts the conversion. */
  async function runUpload(job: JobView, plan: Plan) {
    const source = sources.current.get(job.id);
    if (!source) return;
    const print = prints.current.get(job.id);
    canceled.current = false;
    setError(null);
    setFailed(null);
    setActive({ id: job.id, dir: job.dir });
    const total = job.files.reduce((s, f) => s + f.size, 0);
    let before = job.files.reduce(
      (s, f, i) =>
        s +
        (f.done
          ? f.size
          : (job.partsDone[i] ?? []).reduce(
              (t, n) => t + partBytes(f.size, n),
              0,
            )),
      0,
    );
    setProgress({ sent: before, total });
    try {
      for (const { fileIndex, parts } of plan) {
        const meta = job.files[fileIndex];
        const file = source.get(fileIndex);
        if (!file) throw new Error(`${meta.name} isn't picked.`);
        const fingerprint = print?.get(fileIndex);
        const same: Record<string, string> = fingerprint
          ? { "x-file-fingerprint": fingerprint }
          : {};
        for (const n of parts) {
          const from = (n - 1) * PART_SIZE;
          const blob = file.slice(from, from + partBytes(meta.size, n));
          // The server checks the part it received against this hash.
          let hash: string;
          try {
            hash = await sha256Hex(await blob.arrayBuffer());
          } catch {
            throw new Error(
              `${meta.name} can't be read any more. Pick the files again.`,
            );
          }
          await withRetry(() =>
            put(
              `${base}/jobs/${job.id}/files/${fileIndex}/parts/${n}`,
              blob,
              { ...same, "x-part-sha256": hash },
              (sent) => setProgress({ sent: before + sent, total }),
            ),
          );
          before += blob.size;
          setProgress({ sent: before, total });
        }
        await withRetry(() =>
          api<JobView>(
            `${base}/jobs/${job.id}/files/${fileIndex}/complete`,
            "POST",
            undefined,
            same,
          ),
        );
      }
      if (canceled.current) throw new Canceled();
      await api<JobView>(`${base}/jobs/${job.id}/start`, "POST");
      sources.current.delete(job.id);
      prints.current.delete(job.id);
    } catch (e) {
      if (e instanceof Canceled) {
        sources.current.delete(job.id);
        prints.current.delete(job.id);
        await api(`${base}/jobs/${job.id}`, "DELETE").catch(() => {});
      } else {
        setFailed({ id: job.id, message: message(e) });
      }
    }
    // The poller starts again, and looks at once, when this page is no longer busy.
    setActive(null);
  }

  /**
   * Reads the picked files' fingerprints again. True when they are still the files the upload
   * began with; otherwise the changed ones are listed for the person to start over.
   */
  async function sameFiles(job: JobView): Promise<boolean> {
    const source = sources.current.get(job.id);
    if (!source) return false;
    const now = await fingerprints(source);
    prints.current.set(job.id, now);
    const files = changedFiles(job, now);
    setChanged(
      files.length
        ? { id: job.id, files, names: files.map((i) => job.files[i].name) }
        : null,
    );
    return files.length === 0;
  }

  /** After a failed part: look at what the server has, send the rest. */
  async function retryUpload(id: string) {
    try {
      const job = await api<JobView>(`${base}/jobs/${id}`);
      const plan = planResume(job, job.files);
      if (job.state !== "uploading" || !plan.ok) {
        setFailed(null);
        await refresh();
        return;
      }
      if (!(await sameFiles(job))) return;
      await runUpload(job, plan.todo);
    } catch (e) {
      setFailed({ id, message: message(e) });
    }
  }

  /** Throws away what is uploaded of the changed files and sends them again from the start. */
  async function startChangedOver() {
    const c = changed;
    if (!c) return;
    setChanged(null);
    setJobErrors((m) => ({ ...m, [c.id]: "" }));
    try {
      for (const i of c.files)
        await api(`${base}/jobs/${c.id}/files/${i}/restart`, "POST", {
          fingerprint: prints.current.get(c.id)?.get(i),
        });
      const job = await api<JobView>(`${base}/jobs/${c.id}`);
      const plan = planResume(job, job.files);
      if (job.state === "uploading" && plan.ok) await runUpload(job, plan.todo);
      else await refresh();
    } catch (e) {
      setJobErrors((m) => ({ ...m, [c.id]: message(e) }));
      setFailed((f) => (f?.id === c.id ? { id: c.id, message: message(e) } : f));
    }
  }

  function cancelUpload() {
    canceled.current = true;
    xhr.current?.abort();
  }

  function readPicked(list: FileList | null): Picked | null {
    if (!list || list.length === 0) return null;
    const all = Array.from(list);
    const found = classifyExports(
      all.map((f) => ({
        name: f.name,
        size: f.size,
        path: f.webkitRelativePath || f.name,
      })),
    );
    return { files: all, found };
  }

  function onPicked(list: FileList | null) {
    const target = pickFor.current;
    const p = readPicked(list);
    for (const el of [folder.current, files.current]) if (el) el.value = "";
    if (!p) return;
    if (target === null) {
      setError(null);
      setPicked(p);
      setDate(only ? isoOf(only) : (p.found.date ?? ""));
      setLabel("");
      setTarget("new");
      return;
    }
    const job = jobs?.find((j) => j.id === target);
    if (!job) return;
    const refuse = (text: string) =>
      setJobErrors((m) => ({ ...m, [target]: text }));
    if (p.found.error) return refuse(p.found.error);
    const plan = planResume(job, p.found.inputs);
    if (!plan.ok) return refuse(plan.error);
    setJobErrors((m) => ({ ...m, [target]: "" }));
    sources.current.set(job.id, mapSources(job.files, p.found.inputs, p.files));
    void sameFiles(job).then(
      (same) => (same ? runUpload(job, plan.todo) : undefined),
      (e) => refuse(message(e)),
    );
  }

  function pick(kind: "folder" | "files", job: string | null) {
    pickFor.current = job;
    (kind === "folder" ? folder : files).current?.click();
  }

  const dir = date.replace(/-/g, "");
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const meshOnly = !!picked?.found.meshOnly;
  // The date's flights, in upload order. New files are added as one more flight unless the
  // pilot picks one of them to replace; a mesh by itself goes onto one of them (the latest
  // unless another is picked).
  const sameDay = dateOk ? allFlights.filter((f) => onDay(f.dir, dir)).sort((a, b) => a.dir.localeCompare(b.dir)) : [];
  const chosen = sameDay.find((f) => f.dir === target);
  const existing = meshOnly ? (chosen ?? sameDay.at(-1)) : chosen;
  // A mesh alone has to land on a flight that is already there.
  const noFlightForMesh = meshOnly && dateOk && !existing;
  const nameOf = (key: string) => flightName(key, allKeys);
  // An upload or conversion is named as the flight it will be: counted with the date's live flights.
  const jobName = (key: string) => flightName(key, allKeys.includes(key) ? allKeys : [...allKeys, key]);

  async function startNew() {
    if (!picked || picked.found.error || !dateOk) return;
    setConfirmReplace(false);
    setError(null);
    try {
      const inputs = picked.found.inputs;
      const now = await fingerprints(
        new Map(inputs.map((f) => [f.index, picked.files[f.source]])),
      );
      const job = await api<JobView>(`${base}/jobs`, "POST", {
        // A new flight names the day and the server picks its key (the day itself when the day
        // has none, else -02, -03 …); a replacement or a mesh names its flight.
        dir: existing ? existing.dir : dir,
        label: label.trim(),
        replace: !!existing && !meshOnly,
        another: !existing && !meshOnly,
        files: inputs.map(({ role, name, size, index }) => ({
          role,
          name,
          size,
          fingerprint: now.get(index),
        })),
      });
      sources.current.set(
        job.id,
        mapSources(job.files, picked.found.inputs, picked.files),
      );
      prints.current.set(job.id, now);
      setPicked(null);
      const plan = planResume(job, job.files);
      if (plan.ok) await runUpload(job, plan.todo);
    } catch (e) {
      setError(message(e));
    }
  }

  async function act(id: string, work: () => Promise<unknown>) {
    setWorking(id);
    setJobErrors((m) => ({ ...m, [id]: "" }));
    try {
      await work();
    } catch (e) {
      setJobErrors((m) => ({ ...m, [id]: message(e) }));
    }
    await refresh();
    setWorking(null);
  }

  async function deleteFlight() {
    if (!deleting) return;
    const f = deleting;
    setDeleting(null);
    setError(null);
    try {
      await api(`${base}/${f.dir}`, "DELETE");
      await router.invalidate();
    } catch (e) {
      setError(message(e));
    }
  }

  const mine = active?.id ?? failed?.id ?? null;
  const unfinished = (jobs ?? []).filter(
    (j) => j.state === "uploading" && j.id !== mine,
  );
  const others = (jobs ?? []).filter((j) => j.state !== "uploading");
  const activeJob = jobs?.find((j) => j.id === mine);
  const pct = progress.total
    ? Math.min(100, Math.floor((progress.sent / progress.total) * 100))
    : 0;

  return (
    <section className="space-y-3">
      <Heading level={2}>{only ? "Flight data" : "Flights"}</Heading>
      {closed ? (
        <Text type="supporting" color="secondary">
          This site is closed, so no flight can be uploaded, replaced or
          deleted until an owner reopens it.
        </Text>
      ) : (
      <Text type="supporting" color="secondary">
        Upload the export folder from your photogrammetry software. The
        orthomosaic, elevation model (DSM), point cloud and 3D mesh are found by
        their names and converted
        for the web; clients see the flight when it is done.{" "}
        {only
          ? `Everything uploaded here is filed under ${longDate(only)}. A date can hold several flights (for example RGB and thermal); uploading again adds one unless you pick a flight to replace.`
          : "A date can hold several flights; uploading again adds one unless you pick a flight to replace."}{" "}
        To add or replace only the 3D mesh of a flight, pick the mesh folder by
        itself.
      </Text>
      )}
      {error && (
        <p className="text-destructive">
          <WithHelp message={error} />
        </p>
      )}

      <ul className="divide-y divide-border rounded-lg border border-border">
        {flights.length === 0 && (
          <li className="px-3 py-2 text-muted-foreground">
            {only ? "No flight for this date yet" : "None yet"}
          </li>
        )}
        {flights.map((f) => (
          <li key={f.dir} className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <span className="font-medium">{nameOf(f.dir)}</span>
              {ownLabel(f.label) && <span> · {ownLabel(f.label)}</span>}
              <span className="text-muted-foreground">
                {" "}
                · {f.layers.join(", ")}
              </span>
              {f.failed3d ? (
                <span className="text-destructive">
                  {" "}
                  · 3D failed — upload again to retry
                </span>
              ) : f.partial ? (
                <span className="text-muted-foreground"> · 3D still converting</span>
              ) : null}
            </div>
            {!closed && (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Delete the ${nameOf(f.dir)} flight`}
                onClick={() => setDeleting(f)}
              >
                <Trash2 />
              </Button>
            )}
          </li>
        ))}
      </ul>

      {(active || failed) && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="font-medium">
            {active || activeJob
              ? `${jobName((active?.dir ?? activeJob?.dir)!)} ${jobNoun(activeJob)}`
              : "Upload"}
            {failed ? " · Stopped" : " · Uploading"}
          </p>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            className="h-2 overflow-hidden rounded-full bg-muted"
          >
            <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-xs text-muted-foreground">
            {formatSize(progress.sent)} of {formatSize(progress.total)} ({pct}%)
            {!failed && ". Keep this page open until it finishes."}
          </p>
          {failed && (
            <p className="text-destructive">
              <WithHelp message={failed.message} fallback={STOPPED_HELP} />
            </p>
          )}
          {changed && changed.id === mine && (
            <ChangedFiles
              names={changed.names}
              disabled={busy}
              onStartOver={() => void startChangedOver()}
            />
          )}
          <div className="flex gap-2">
            {failed ? (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void retryUpload(failed.id)}
              >
                Retry
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                failed
                  ? void act(failed.id, async () => {
                      await api(`${base}/jobs/${failed.id}`, "DELETE");
                      sources.current.delete(failed.id);
                      setFailed(null);
                    })
                  : cancelUpload()
              }
            >
              Cancel upload
            </Button>
          </div>
        </div>
      )}

      {!closed && unfinished.map((j) => (
        <div
          key={j.id}
          className="space-y-2 rounded-lg border border-border p-3"
        >
          <p className="font-medium">
            {jobName(j.dir)} {jobNoun(j)} · Upload not finished
          </p>
          <p className="text-xs text-muted-foreground">
            {j.files.filter((f) => f.done).length} of {j.files.length} files
            uploaded ({formatSize(j.files.reduce((s, f) => s + f.size, 0))} in
            all).
          </p>
          {jobErrors[j.id] && (
            <p className="text-destructive">
              <WithHelp message={jobErrors[j.id]} />
            </p>
          )}
          {changed?.id === j.id && (
            <ChangedFiles
              names={changed.names}
              disabled={busy}
              onStartOver={() => void startChangedOver()}
            />
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={busy}
              onClick={() => pick("folder", j.id)}
            >
              <FolderOpen /> Pick the same files to continue
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => pick("files", j.id)}
            >
              Choose files instead
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || working === j.id}
              onClick={() =>
                void act(j.id, () => api(`${base}/jobs/${j.id}`, "DELETE"))
              }
            >
              Cancel
            </Button>
          </div>
        </div>
      ))}

      {others.map((j) => (
        <JobCard
          key={j.id}
          job={j}
          flight={allFlights.find((f) => f.dir === j.dir)}
          name={jobName(j.dir)}
          error={jobErrors[j.id]}
          working={working === j.id}
          closed={closed}
          onRetry={() =>
            void act(j.id, () => api(`${base}/jobs/${j.id}/retry`, "POST"))
          }
          onDismiss={() =>
            void act(j.id, () => api(`${base}/jobs/${j.id}`, "DELETE"))
          }
        />
      ))}

      {!closed && (
      <>
      <input
        ref={folder}
        type="file"
        hidden
        multiple
        {...({ webkitdirectory: "" } as Record<string, string>)}
        onChange={(e) => onPicked(e.target.files)}
      />
      <input
        ref={files}
        type="file"
        hidden
        multiple
        onChange={(e) => onPicked(e.target.files)}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" disabled={busy} onClick={() => pick("folder", null)}>
          <FolderOpen /> Pick the export folder
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => pick("files", null)}
        >
          Pick files
        </Button>
        {busy && <Spinner className="text-muted-foreground" />}
      </div>
      </>
      )}

      {picked && !busy && !closed && (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <p className="font-medium">
            {picked.found.inputs.length > 0
              ? `Found ${picked.found.inputs.length} files (${formatSize(picked.found.totalBytes)})`
              : "Nothing to upload in that pick"}
          </p>
          <ul className="space-y-0.5 text-xs">
            {!meshOnly &&
              (["ortho", "dsm", "pointcloud"] as const).map((r) => {
                const f = picked.found.inputs.find((i) => i.role === r);
                return (
                  <li key={r} className={f ? "" : "text-muted-foreground"}>
                    {ROLE_NAME[r]}:{" "}
                    {f ? `${f.name} (${formatSize(f.size)})` : "not found"}
                  </li>
                );
              })}
            <li
              className={
                picked.found.missing.includes("mesh")
                  ? "text-muted-foreground"
                  : ""
              }
            >
              {ROLE_NAME.mesh}:{" "}
              {picked.found.missing.includes("mesh")
                ? "not found"
                : `${picked.found.inputs.filter((i) => i.role === "mesh").length} files`}
            </li>
          </ul>
          {meshOnly && !picked.found.error && (
            <p className="text-xs text-muted-foreground">
              Only a 3D mesh was picked. It is added to the flight on its date;
              the orthomosaic, elevation model and point cloud stay as they are.
            </p>
          )}
          {!meshOnly && picked.found.missing.length > 0 && !picked.found.error && (
            <p className="text-xs text-muted-foreground">
              Without the{" "}
              {picked.found.missing
                .map(
                  (m) =>
                    ({
                      dsm: "DSM",
                      pointcloud: "point cloud",
                      mesh: "3D mesh",
                    })[m],
                )
                .join(", ")}
              , the flight goes live without those layers.
            </p>
          )}
          {picked.found.ignored.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {picked.found.ignored.length} other files in the folder are not
              uploaded.
            </p>
          )}
          {picked.found.error && (
            <p className="text-destructive">
              <WithHelp message={picked.found.error} />
            </p>
          )}
          {only &&
            !picked.found.error &&
            picked.found.date &&
            picked.found.date !== isoOf(only) && (
              <p className="text-xs text-destructive">
                These files look like they are from {picked.found.date}. They
                will be filed under {longDate(only)}. If that is wrong, cancel
                and open that date&apos;s page.
              </p>
            )}
          {!picked.found.error && (
            <div className="grid gap-2 sm:grid-cols-2">
              {!only && (
                <label className="space-y-1">
                  <span className="text-xs font-medium">Flight date</span>
                  <Input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </label>
              )}
              {!meshOnly && (
                <label className="space-y-1">
                  <span className="text-xs font-medium">Label (optional)</span>
                  <Input
                    value={label}
                    maxLength={80}
                    placeholder="e.g. After grading"
                    onChange={(e) => setLabel(e.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          {sameDay.length > 0 && !picked.found.error && (
            <fieldset className="space-y-1">
              <legend className="text-xs font-medium">
                {meshOnly
                  ? "Add the 3D mesh to"
                  : `${longDate(dir)} already has ${sameDay.length === 1 ? "a flight" : `${sameDay.length} flights`}`}
              </legend>
              {!meshOnly && (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="flight-target"
                    checked={!existing}
                    onChange={() => setTarget("new")}
                  />
                  Add it as another flight on this date
                </label>
              )}
              {sameDay.map((f) => (
                <label key={f.dir} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="flight-target"
                    checked={existing?.dir === f.dir}
                    onChange={() => setTarget(f.dir)}
                  />
                  {meshOnly ? "" : "Replace "}
                  {nameOf(f.dir)}
                  {ownLabel(f.label) ? ` · ${ownLabel(f.label)}` : ""}
                  <span className="text-muted-foreground">
                    {" "}
                    · {f.layers.join(", ")}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {existing && meshOnly && !picked.found.error && (
            <p className="text-xs text-muted-foreground">
              {existing.layers.includes("mesh")
                ? `The ${nameOf(existing.dir)} flight already has a 3D mesh. This upload replaces it.`
                : `The 3D mesh is added to the ${nameOf(existing.dir)} flight.`}
            </p>
          )}
          {noFlightForMesh && !picked.found.error && (
            <p className="text-destructive">
              There&apos;s no flight on that date to add the 3D mesh to. Upload
              the whole export folder first, or pick the date of the flight
              this mesh belongs to.{" "}
              <HelpLink to="upload-a-flight#more">How to add only a mesh</HelpLink>
            </p>
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={!!picked.found.error || !dateOk || noFlightForMesh}
              onClick={() =>
                existing && !meshOnly ? setConfirmReplace(true) : void startNew()
              }
            >
              <Upload /> Upload and convert
            </Button>
            <Button size="sm" variant="outline" onClick={() => setPicked(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      <Dialog open={confirmReplace} onOpenChange={setConfirmReplace}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Replace the {existing ? nameOf(existing.dir) : shortDate(dir)} flight?
            </DialogTitle>
            <DialogDescription>
              That flight is replaced by this upload; the date&apos;s other
              flights stay. This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              Cancel
            </DialogClose>
            <Button onClick={() => void startNew()}>Replace</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Delete the {deleting ? nameOf(deleting.dir) : ""} flight?
            </DialogTitle>
            <DialogDescription>
              Clients will no longer see it. An owner can restore it for 30
              days under &quot;Recently deleted&quot; on the site&apos;s Manage
              page; after that it is removed for good.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              Cancel
            </DialogClose>
            <Button variant="destructive" onClick={() => void deleteFlight()}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** Files of an unfinished upload that are no longer the ones it began with. */
function ChangedFiles({
  names,
  disabled,
  onStartOver,
}: {
  names: string[];
  disabled: boolean;
  onStartOver: () => void;
}) {
  const one = names.length === 1;
  return (
    <div className="space-y-2">
      <p className="text-destructive">
        {names.join(", ")} {one ? "has" : "have"} changed since this upload
        started, so {one ? "it" : "they"} can&apos;t be continued where{" "}
        {one ? "it" : "they"} stopped. Start {one ? "that file" : "those files"}{" "}
        over to upload {one ? "it" : "them"} again from the beginning, or pick
        the original files.{" "}
        <HelpLink to="upload-a-flight#resume">How to continue an upload</HelpLink>
      </p>
      <Button size="sm" disabled={disabled} onClick={onStartOver}>
        Start {one ? "that file" : "those files"} over
      </Button>
    </div>
  );
}

function JobCard({
  job,
  flight,
  name,
  error,
  working,
  onRetry,
  onDismiss,
  closed = false,
}: {
  job: PolledJob;
  flight?: Flight;
  /** How the flight is named on the page: "Dec 23, 2026 (2)". */
  name: string;
  error?: string;
  working: boolean;
  onRetry: () => void;
  onDismiss: () => void;
  closed?: boolean;
}) {
  // A finished job in the list carries no live layers (the converter's status isn't read
  // again): the flight on its date tells.
  const live3d =
    job.live.length > 0
      ? job.live.includes("3d")
      : !!flight &&
        !flight.partial &&
        !flight.failed3d &&
        flight.layers.some((l) => l === "pointcloud" || l === "mesh");
  const state =
    job.state === "converting"
      ? "Converting"
      : job.state === "done"
        ? live3d
          ? "Live"
          : "Live in 2D"
        : "Failed";
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <p className="flex items-center gap-2 font-medium">
        {job.state === "converting" && <Spinner />}
        <span>
          {name} {jobNoun(job)}
          {job.label ? ` · ${job.label}` : ""} ·{" "}
          <span className={job.state === "failed" ? "text-destructive" : ""}>
            {state}
          </span>
        </span>
      </p>
      {job.state === "converting" && !job.steps && (
        <p className="text-xs text-muted-foreground">
          Starting…
          {startingTooLong(job, Date.now()) && (
            <>
              <br />
              Still waiting for the converter to answer. This can take up to
              20 minutes before it is marked failed.
            </>
          )}
        </p>
      )}
      {job.steps && job.state !== "done" && (
        <ul className="space-y-0.5 text-xs">
          {(Object.keys(STEP_NAME) as (keyof typeof STEP_NAME)[]).map((k) => (
            <li key={k} className="flex gap-2">
              <span className="w-36">{STEP_NAME[k]}</span>
              <span
                className={
                  job.steps![k] === "failed"
                    ? "text-destructive"
                    : "text-muted-foreground"
                }
              >
                {STEP_STATE[job.steps![k]]}
              </span>
            </li>
          ))}
        </ul>
      )}
      {job.state === "failed" && (
        <p className="text-destructive">
          <WithHelp
            message={job.message ?? "The conversion failed."}
            fallback={FAILED_HELP}
          />
        </p>
      )}
      {job.warnings.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
          {job.warnings.map((w, i) => (
            <li key={i}>
              <WithHelp message={w} />
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-destructive">{error}</p>}
      {job.state !== "converting" && !closed && (
        <div className="flex gap-2">
          {job.state === "failed" && !job.inputsGone && (
            <Button size="sm" disabled={working} onClick={onRetry}>
              Retry
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={working}
            onClick={onDismiss}
          >
            {job.state === "failed" ? "Cancel" : "Dismiss"}
          </Button>
        </div>
      )}
    </div>
  );
}

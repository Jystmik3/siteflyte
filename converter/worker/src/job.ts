/*
 * The job the portal starts (JobRequest) and the converter's status.json (JobStatus), as in
 * the portal's src/server/flights.ts. The container checks a job in full (convert.validate);
 * the Worker checks what it needs before it names a Durable Object and scopes R2 by site.
 */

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

const STEPS = ["check", "ortho", "dsm", "pointcloud", "mesh", "publish"] as const;
type Step = (typeof STEPS)[number];
type StepState = "pending" | "running" | "done" | "skipped" | "failed";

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

export const TOOK_TOO_LONG =
  "The conversion took longer than 60 minutes and was stopped.";
export const COULD_NOT_START =
  "The converter couldn't start. Retry in a few minutes.";

const isStr = (v: unknown): v is string => typeof v === "string";

/** The job, or null if it isn't one. */
export function parseJob(v: unknown): JobRequest | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (!isStr(o.jobId) || !/^[a-z0-9]{26}$/.test(o.jobId)) return null;
  if (!Number.isInteger(o.attempt) || (o.attempt as number) < 1) return null;
  if (!isStr(o.site) || !/^[a-z0-9]{4}$/.test(o.site)) return null;
  if (!isStr(o.dir) || !/^\d{8}(?:-(?:0[2-9]|[1-9]\d))?$/.test(o.dir)) return null;
  if (!isStr(o.label)) return null;
  const inputs = o.inputs as Record<string, unknown> | null;
  if (!inputs || typeof inputs !== "object") return null;
  for (const role of ["ortho", "dsm", "pointcloud"])
    if (inputs[role] !== undefined && !isStr(inputs[role])) return null;
  if (
    inputs.mesh !== undefined &&
    !(Array.isArray(inputs.mesh) && inputs.mesh.every(isStr))
  )
    return null;
  // Without an orthomosaic, only a mesh by itself is a job.
  const meshOnly =
    Array.isArray(inputs.mesh) &&
    inputs.mesh.length > 0 &&
    !inputs.dsm &&
    !inputs.pointcloud;
  if (!inputs.ortho && !meshOnly) return null;
  if (!Array.isArray(o.previousPacks) || !o.previousPacks.every(isStr))
    return null;
  return v as JobRequest;
}

/**
 * The status.json to write when this attempt is ended from outside the container (it took
 * too long, or never started), or null to leave the current one alone: it is finished, or
 * belongs to a newer attempt. A running status of this attempt keeps its progress, with the
 * running step failed; anything else is replaced by a fresh failed status.
 */
export function failedStatus(
  current: unknown,
  job: { jobId: string; attempt: number },
  message: string,
  now: string,
): JobStatus | null {
  const c =
    current && typeof current === "object"
      ? (current as Partial<JobStatus>)
      : null;
  const attempt = typeof c?.attempt === "number" ? c.attempt : 0;
  if (attempt > job.attempt) return null;
  if (attempt === job.attempt && c) {
    if (c.state === "done" || c.state === "failed") return null;
    const steps = { ...(c.steps ?? {}) } as Record<Step, StepState>;
    for (const s of STEPS) if (steps[s] === "running") steps[s] = "failed";
    return {
      ...(c as JobStatus),
      state: "failed",
      steps,
      message,
      updatedAt: now,
      finishedAt: now,
    };
  }
  return {
    jobId: job.jobId,
    attempt: job.attempt,
    state: "failed",
    steps: Object.fromEntries(STEPS.map((s) => [s, "pending"])) as Record<
      Step,
      StepState
    >,
    live: [],
    message,
    warnings: [],
    startedAt: now,
    updatedAt: now,
    finishedAt: now,
  };
}

/**
 * How often a launched attempt's alarm runs: it reads status.json and pings the container.
 * Cloudflare stops a container about 30 s after nothing has talked to it (seen 2026-12-04:
 * both TS17 attempts stopped ~30 s into the ortho step, which makes no calls), so the ping
 * has to come well inside that, through the grace period too.
 */
export const POLL_MS = 15 * 1000;
/** How long a finished attempt's container is kept (it may still be retiring old packs). */
export const GRACE_MS = 150 * 1000;

export type Next =
  | { do: "wait"; at: number; finalSeenAt: number | null }
  | { do: "stop" }
  | { do: "deadline" };

/**
 * What the alarm of a launched attempt does next, from status.json as read now (null if
 * not read or missing). Once this attempt's status is done or failed, the container is kept
 * GRACE_MS longer and then stopped. When a newer attempt owns the status, the portal has
 * ended this one: its container is stopped at once, with no grace. Nothing it could still
 * do may go live (the portal refuses its publish gate), and every minute it runs it could
 * write its own status over the new attempt's. Until then the status is read every POLL_MS;
 * at the deadline the attempt fails.
 */
export function nextStep(
  s: { deadline: number; finalSeenAt: number | null },
  status: unknown,
  job: { attempt: number },
  now: number,
): Next {
  let seen = s.finalSeenAt;
  if (seen === null) {
    const c =
      status && typeof status === "object"
        ? (status as { attempt?: unknown; state?: unknown })
        : null;
    const attempt = typeof c?.attempt === "number" ? c.attempt : 0;
    if (attempt > job.attempt) return { do: "stop" };
    const over =
      attempt === job.attempt && (c?.state === "done" || c?.state === "failed");
    if (over) seen = now;
  }
  if (seen !== null) {
    if (now >= seen + GRACE_MS) return { do: "stop" };
    return { do: "wait", at: Math.min(now + POLL_MS, seen + GRACE_MS), finalSeenAt: seen };
  }
  if (now >= s.deadline) return { do: "deadline" };
  return { do: "wait", at: Math.min(now + POLL_MS, s.deadline), finalSeenAt: null };
}

/** Whether a claim body is this job's own (PortalGateway forwards no other). */
export function claimIsJobs(
  claim: unknown,
  job: { site: string; jobId: string; attempt: number },
): boolean {
  if (!claim || typeof claim !== "object") return false;
  const c = claim as Record<string, unknown>;
  return c.site === job.site && c.jobId === job.jobId && c.attempt === job.attempt;
}

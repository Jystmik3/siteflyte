import type { JobView } from "@/client/lib/flightFiles";

/*
 * When the Manage page asks about flight jobs (FlightsSection.tsx). No DOM, no React; tested in
 * jobPolling.test.ts.
 *
 * While a job is converting, or someone else's upload is sending parts, the page asks for the
 * job list: after 10 s, then 20 s, then every 30 s while nothing changes, and 10 s again after a
 * change. With nothing running it asks once a minute for a small summary (a count and a marker,
 * no R2 reads) and loads the list only when the marker moved. A hidden tab asks nothing; it asks
 * at once when it is shown again. A request never starts while the one before is still out.
 */

/** Active polling: the delay after 0, 1, 2+ polls in a row with no change. */
export const ACTIVE_DELAYS_MS = [10_000, 20_000, 30_000] as const;
/** Idle: one summary check a minute. */
export const IDLE_MS = 60_000;
/** An upload counts as someone's upload in progress while parts arrived this recently. */
export const UPLOAD_ACTIVE_MS = 5 * 60_000;
/** A conversion still "Starting…" after this long gets a note that it may take a while. */
export const STARTING_SLOW_MS = 2 * 60_000;

export type Mode = "active" | "idle";
export type PolledJob = JobView & { activityAt?: string | null };
export type Summary = { active: number; marker: string };

/** "2026-12-10 23:05:00" (UTC, as D1 stores it) or an ISO time, in ms; NaN if neither. */
export function utcMs(s: string | null | undefined): number {
  if (!s) return NaN;
  return Date.parse(
    /^\d{4}-\d{2}-\d{2} \d/.test(s) ? `${s.replace(" ", "T")}Z` : s,
  );
}

/**
 * True while there is something to watch: a conversion, or an upload that isn't this page's
 * own (`mine`) and still receiving parts.
 */
export function hasActiveJob(
  jobs: PolledJob[],
  mine: string | null,
  now: number,
): boolean {
  return jobs.some(
    (j) =>
      j.state === "converting" ||
      (j.state === "uploading" &&
        j.id !== mine &&
        now - utcMs(j.activityAt) <= UPLOAD_ACTIVE_MS),
  );
}

/** How long to wait before the next poll. */
export function nextDelay(mode: Mode, unchanged: number): number {
  if (mode === "idle") return IDLE_MS;
  return ACTIVE_DELAYS_MS[
    Math.min(Math.max(0, unchanged), ACTIVE_DELAYS_MS.length - 1)
  ];
}

/** What the page shows of the jobs: a change here resets the back-off. */
export function jobsSignature(jobs: PolledJob[]): string {
  return JSON.stringify(
    jobs.map((j) => [
      j.id,
      j.state,
      j.attempt,
      j.steps,
      j.live,
      j.message,
      j.warnings.length,
      j.files.map((f) => f.done),
      Object.values(j.partsDone).reduce((s, p) => s + p.length, 0),
    ]),
  );
}

/** What can change the published flights: a change here reloads the flight list. */
export function flightsSignature(jobs: PolledJob[]): string {
  return JSON.stringify(
    jobs
      .filter((j) => j.state !== "uploading")
      .map((j) => [j.id, j.state, j.attempt, j.steps]),
  );
}

/**
 * The new list, keeping what an earlier answer showed of a finished job (steps, live layers)
 * when the new one leaves it out: the list reads the converter's status only while it runs.
 */
export function mergeJobs(
  prev: PolledJob[] | null,
  next: PolledJob[],
): PolledJob[] {
  if (!prev) return next;
  return next.map((j) => {
    if (j.steps !== null || (j.state !== "done" && j.state !== "failed"))
      return j;
    const old = prev.find((p) => p.id === j.id && p.attempt === j.attempt);
    if (!old || old.steps === null) return j;
    return { ...j, steps: old.steps, live: j.live.length ? j.live : old.live };
  });
}

/** A conversion that has said nothing for over 2 minutes since it started. */
export function startingTooLong(job: PolledJob, now: number): boolean {
  if (job.state !== "converting" || job.steps !== null) return false;
  const started = utcMs(job.startedAt);
  return Number.isFinite(started) && now - started > STARTING_SLOW_MS;
}

/** One poll's outcome: whether something is running, and whether anything changed. */
export type Tick = { active: boolean; changed: boolean };

export type Poller = {
  /**
   * Runs a poll now (or once right after the one in flight) and then keeps the schedule.
   * Resolves when that poll is done.
   */
  poke: () => Promise<void>;
  /** Call on visibilitychange. */
  visibility: () => void;
  stop: () => void;
};

/**
 * The schedule. `tick(mode)` does one poll; a rejected tick counts as "no change". Starts with a
 * poll at once. Timer polls are dropped while a poll is in flight; a poke is kept and runs once
 * after it.
 */
export function createPoller(opts: {
  tick: (mode: Mode) => Promise<Tick>;
  hidden: () => boolean;
  initial?: Mode;
}): Poller {
  let mode: Mode = opts.initial ?? "active";
  let unchanged = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let again = false;
  let stopped = false;

  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    clear();
    if (stopped || opts.hidden()) return;
    timer = setTimeout(
      () => {
        timer = null;
        void run(false);
      },
      nextDelay(mode, unchanged),
    );
  };

  let current: Promise<void> = Promise.resolve();
  function run(poked: boolean): Promise<void> {
    if (stopped) return Promise.resolve();
    if (inFlight) {
      // A timer poll is dropped; a poke runs once more after the one in flight.
      if (poked) again = true;
      return current;
    }
    if (opts.hidden()) {
      clear();
      return Promise.resolve();
    }
    current = poll(poked);
    return current;
  }

  /** `fresh`: a first poll, or one asked for (an action, the tab shown): the back-off starts over. */
  async function poll(fresh: boolean): Promise<void> {
    clear();
    inFlight = true;
    let result: Tick = { active: mode === "active", changed: false };
    try {
      result = await opts.tick(mode);
    } catch {
      // Keep the mode; try again on the schedule.
    }
    inFlight = false;
    const nextMode: Mode = result.active ? "active" : "idle";
    unchanged =
      fresh || result.changed || nextMode !== mode ? 0 : unchanged + 1;
    mode = nextMode;
    if (stopped) return;
    if (again) {
      again = false;
      if (!opts.hidden()) return poll(true);
    }
    schedule();
  }

  void run(true);
  return {
    poke: () => run(true),
    visibility: () => {
      if (opts.hidden()) clear();
      else void run(true);
    },
    stop: () => {
      stopped = true;
      clear();
    },
  };
}

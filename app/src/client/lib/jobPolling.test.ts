import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPoller,
  flightsSignature,
  hasActiveJob,
  IDLE_MS,
  jobsSignature,
  mergeJobs,
  nextDelay,
  startingTooLong,
  utcMs,
  type Mode,
  type PolledJob,
  type Tick,
} from "./jobPolling";

const NOW = Date.parse("2026-12-12T18:00:00Z");
const job = (over: Partial<PolledJob> = {}): PolledJob => ({
  id: "a",
  dir: "20261117",
  label: "",
  state: "done",
  attempt: 1,
  files: [{ role: "ortho", name: "o.tif", size: 1, done: true }],
  partsDone: {},
  steps: null,
  live: [],
  message: null,
  warnings: [],
  startedAt: null,
  finishedAt: null,
  minutes: null,
  activityAt: null,
  ...over,
});

describe("hasActiveJob", () => {
  it("is true for a conversion", () => {
    expect(hasActiveJob([job({ state: "converting" })], null, NOW)).toBe(true);
  });
  it("is false with only settled jobs", () => {
    expect(
      hasActiveJob([job(), job({ id: "b", state: "failed" })], null, NOW),
    ).toBe(false);
  });
  it("counts someone else's upload only while parts keep arriving", () => {
    const recent = job({
      state: "uploading",
      activityAt: "2026-12-12 17:58:00",
    });
    const stale = job({
      state: "uploading",
      activityAt: "2026-12-12 17:50:00",
    });
    const none = job({ state: "uploading", activityAt: null });
    expect(hasActiveJob([recent], null, NOW)).toBe(true);
    expect(hasActiveJob([stale], null, NOW)).toBe(false);
    expect(hasActiveJob([none], null, NOW)).toBe(false);
  });
  it("leaves out this page's own upload", () => {
    const mine = job({ state: "uploading", activityAt: "2026-12-12 17:59:00" });
    expect(hasActiveJob([mine], "a", NOW)).toBe(false);
  });
});

describe("nextDelay", () => {
  it("backs off 10, 20, 30 s and stays at 30 s while active", () => {
    expect([0, 1, 2, 3, 9].map((n) => nextDelay("active", n))).toEqual([
      10_000, 20_000, 30_000, 30_000, 30_000,
    ]);
  });
  it("is one minute when idle", () => {
    expect(nextDelay("idle", 0)).toBe(IDLE_MS);
    expect(nextDelay("idle", 5)).toBe(60_000);
  });
});

describe("utcMs", () => {
  it("reads D1's UTC time and ISO times", () => {
    expect(utcMs("2026-12-12 18:00:00")).toBe(NOW);
    expect(utcMs("2026-12-12T18:00:00.000Z")).toBe(NOW);
    expect(utcMs(null)).toBeNaN();
  });
});

describe("signatures", () => {
  it("see a step change and another upload's progress; the flight one ignores uploads", () => {
    const a = [job({ state: "uploading", partsDone: { 0: [1] } })];
    const b = [job({ state: "uploading", partsDone: { 0: [1, 2] } })];
    expect(jobsSignature(a)).not.toBe(jobsSignature(b));
    expect(flightsSignature(a)).toBe(flightsSignature(b));
    const c = [job({ state: "converting", steps: null })];
    const d = [job({ state: "done", steps: null })];
    expect(flightsSignature(c)).not.toBe(flightsSignature(d));
  });
});

describe("mergeJobs", () => {
  const steps = {
    check: "done",
    ortho: "done",
    dsm: "failed",
    pointcloud: "pending",
    mesh: "pending",
    publish: "pending",
  } as const;
  it("keeps the steps of a job that settled while this page watched", () => {
    const prev = [job({ state: "failed", steps, live: ["2d"] })];
    const [m] = mergeJobs(prev, [job({ state: "failed" })]);
    expect(m.steps).toEqual(steps);
    expect(m.live).toEqual(["2d"]);
  });
  it("doesn't carry steps over to another attempt", () => {
    const prev = [job({ state: "failed", steps })];
    const [m] = mergeJobs(prev, [job({ state: "failed", attempt: 2 })]);
    expect(m.steps).toBeNull();
  });
  it("takes the new list as it is the first time", () => {
    const next = [job()];
    expect(mergeJobs(null, next)).toBe(next);
  });
});

describe("startingTooLong", () => {
  it("is true only past 2 minutes with no status yet", () => {
    const j = job({ state: "converting", startedAt: "2026-12-12T17:57:30Z" });
    expect(startingTooLong(j, NOW)).toBe(true);
    expect(
      startingTooLong({ ...j, startedAt: "2026-12-12T17:59:00Z" }, NOW),
    ).toBe(false);
    expect(
      startingTooLong(
        { ...j, steps: { check: "running" } as PolledJob["steps"] },
        NOW,
      ),
    ).toBe(false);
    expect(startingTooLong({ ...j, state: "done" }, NOW)).toBe(false);
  });
});

describe("createPoller", () => {
  let hidden = false;
  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
  });
  afterEach(() => vi.useRealTimers());

  /** A tick that answers from `answers` (the last one repeats) and records each mode. */
  function ticker(answers: Tick[]) {
    const modes: Mode[] = [];
    let i = 0;
    const tick = vi.fn(async (mode: Mode) => {
      modes.push(mode);
      return answers[Math.min(i++, answers.length - 1)];
    });
    return { tick, modes };
  }
  const flush = () => vi.advanceTimersByTimeAsync(0);

  it("polls at once, then backs off 10, 20, 30, 30 s while nothing changes", async () => {
    const { tick } = ticker([{ active: true, changed: false }]);
    const p = createPoller({ tick, hidden: () => hidden });
    await flush();
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(tick).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(tick).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(tick).toHaveBeenCalledTimes(5);
    p.stop();
  });

  it("goes back to 10 s after a change", async () => {
    const { tick } = ticker([
      { active: true, changed: false },
      { active: true, changed: false },
      { active: true, changed: true },
      { active: true, changed: false },
    ]);
    const p = createPoller({ tick, hidden: () => hidden });
    await flush(); // 1st
    await vi.advanceTimersByTimeAsync(10_000); // 2nd (no change)
    await vi.advanceTimersByTimeAsync(20_000); // 3rd (change)
    expect(tick).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tick).toHaveBeenCalledTimes(4);
    p.stop();
  });

  it("checks once a minute in idle mode", async () => {
    const { tick, modes } = ticker([{ active: false, changed: false }]);
    const p = createPoller({ tick, hidden: () => hidden });
    await flush();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(modes).toEqual(["active", "idle"]);
    p.stop();
  });

  it("switches to active polling when the idle check finds a job running", async () => {
    const { tick, modes } = ticker([
      { active: false, changed: false },
      { active: true, changed: true },
      { active: true, changed: false },
    ]);
    const p = createPoller({ tick, hidden: () => hidden });
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(modes).toEqual(["active", "idle", "active"]);
    p.stop();
  });

  it("never starts a poll while one is in flight; a timer poll is dropped", async () => {
    let release!: () => void;
    const tick = vi.fn(
      () =>
        new Promise<Tick>((r) => {
          release = () => r({ active: true, changed: false });
        }),
    );
    const p = createPoller({ tick, hidden: () => hidden });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(tick).toHaveBeenCalledTimes(1);
    release();
    await flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tick).toHaveBeenCalledTimes(2);
    p.stop();
  });

  it("runs a poke once after the poll in flight, however many came", async () => {
    let release!: () => void;
    const tick = vi.fn(
      () =>
        new Promise<Tick>((r) => {
          release = () => r({ active: true, changed: false });
        }),
    );
    const p = createPoller({ tick, hidden: () => hidden });
    const a = p.poke();
    void p.poke();
    expect(tick).toHaveBeenCalledTimes(1);
    release();
    await flush();
    expect(tick).toHaveBeenCalledTimes(2);
    release();
    await a;
    expect(tick).toHaveBeenCalledTimes(2);
    p.stop();
  });

  it("pauses while hidden and polls at once when shown again", async () => {
    const { tick } = ticker([{ active: true, changed: false }]);
    const p = createPoller({ tick, hidden: () => hidden });
    await flush();
    hidden = true;
    p.visibility();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(tick).toHaveBeenCalledTimes(1);
    hidden = false;
    p.visibility();
    await flush();
    expect(tick).toHaveBeenCalledTimes(2);
    p.stop();
  });

  it("doesn't start polling in a tab that opens hidden until it is shown", async () => {
    hidden = true;
    const { tick } = ticker([{ active: true, changed: false }]);
    const p = createPoller({ tick, hidden: () => hidden });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(tick).not.toHaveBeenCalled();
    hidden = false;
    p.visibility();
    await flush();
    expect(tick).toHaveBeenCalledTimes(1);
    p.stop();
  });

  it("keeps going on the schedule after a failed poll", async () => {
    const tick = vi
      .fn<(m: Mode) => Promise<Tick>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ active: true, changed: false });
    const p = createPoller({ tick, hidden: () => hidden });
    await flush();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(tick).toHaveBeenCalledTimes(2);
    p.stop();
  });

  it("stops", async () => {
    const { tick } = ticker([{ active: true, changed: false }]);
    const p = createPoller({ tick, hidden: () => hidden });
    await flush();
    p.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(tick).toHaveBeenCalledTimes(1);
  });
});

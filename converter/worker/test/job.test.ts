import { describe, expect, it } from "vitest";
import {
  claimIsJobs,
  failedStatus,
  nextStep,
  parseJob,
  TOOK_TOO_LONG,
} from "../src/job";

const JOB_ID = "01kbx3z5m4q7r8s9t0v1w2x3y4";
const base = `sites/demo/jobs/${JOB_ID}/in/`;
const job = {
  jobId: JOB_ID,
  attempt: 2,
  site: "demo",
  dir: "20261117",
  label: "",
  inputs: { ortho: `${base}ortho/ortho.tif`, mesh: [`${base}mesh/a.obj`] },
  previousPacks: ["2dab1231"],
};

describe("parseJob", () => {
  it("accepts a JobRequest", () => {
    expect(parseJob(job)).toEqual(job);
  });

  it("accepts a mesh by itself, and nothing else without an orthomosaic", () => {
    const mesh = [`${base}mesh/a.obj`, `${base}mesh/offset.xyz`];
    const only = { ...job, inputs: { mesh } };
    expect(parseJob(only)).toEqual(only);
    expect(parseJob({ ...job, inputs: { mesh: [] } })).toBeNull();
    expect(parseJob({ ...job, inputs: { mesh, dsm: `${base}dsm/dsm.tif` } })).toBeNull();
    expect(
      parseJob({ ...job, inputs: { mesh, pointcloud: `${base}pointcloud/c.laz` } }),
    ).toBeNull();
    expect(parseJob({ ...job, inputs: { dsm: `${base}dsm/dsm.tif` } })).toBeNull();
  });

  it("refuses what the container would refuse at the door", () => {
    expect(parseJob(null)).toBeNull();
    expect(parseJob({ ...job, jobId: "ABC" })).toBeNull();
    expect(parseJob({ ...job, attempt: 0 })).toBeNull();
    expect(parseJob({ ...job, attempt: 1.5 })).toBeNull();
    expect(parseJob({ ...job, site: "DEMO" })).toBeNull();
    expect(parseJob({ ...job, site: "../x" })).toBeNull();
    expect(parseJob({ ...job, dir: "2026-11-17" })).toBeNull();
    expect(parseJob({ ...job, dir: "20261117-01" })).toBeNull();
    expect(parseJob({ ...job, dir: "20261117-100" })).toBeNull();
    expect(parseJob({ ...job, label: 3 })).toBeNull();
    expect(parseJob({ ...job, inputs: {} })).toBeNull();
    expect(parseJob({ ...job, inputs: { ortho: 3, mesh: [`${base}mesh/a.obj`] } })).toBeNull();
    expect(parseJob({ ...job, previousPacks: "x" })).toBeNull();
  });
});

const NOW = "2026-12-03T22:00:00.000Z";
const running = {
  jobId: JOB_ID,
  attempt: 2,
  state: "running",
  steps: {
    check: "done",
    ortho: "done",
    dsm: "skipped",
    pointcloud: "done",
    mesh: "running",
    publish: "pending",
  },
  live: ["2d"],
  message: null,
  warnings: ["w"],
  startedAt: "2026-12-03T21:00:00.000Z",
  updatedAt: "2026-12-03T21:50:00.000Z",
  finishedAt: null,
};

describe("failedStatus", () => {
  it("fails a running status of this attempt, and its running step", () => {
    expect(failedStatus(running, job, TOOK_TOO_LONG, NOW)).toEqual({
      ...running,
      state: "failed",
      steps: { ...running.steps, mesh: "failed" },
      message:
        "The conversion took longer than 60 minutes and was stopped.",
      updatedAt: NOW,
      finishedAt: NOW,
    });
  });

  it("writes a fresh failed status when there is none, or only an older attempt's", () => {
    const fresh = {
      jobId: JOB_ID,
      attempt: 2,
      state: "failed",
      steps: {
        check: "pending",
        ortho: "pending",
        dsm: "pending",
        pointcloud: "pending",
        mesh: "pending",
        publish: "pending",
      },
      live: [],
      message: "m",
      warnings: [],
      startedAt: NOW,
      updatedAt: NOW,
      finishedAt: NOW,
    };
    expect(failedStatus(null, job, "m", NOW)).toEqual(fresh);
    expect(failedStatus("not json", job, "m", NOW)).toEqual(fresh);
    expect(failedStatus({ ...running, attempt: 1 }, job, "m", NOW)).toEqual(
      fresh,
    );
  });

  it("leaves a finished status and a newer attempt's alone", () => {
    expect(
      failedStatus({ ...running, state: "done" }, job, "m", NOW),
    ).toBeNull();
    expect(
      failedStatus({ ...running, state: "failed" }, job, "m", NOW),
    ).toBeNull();
    expect(failedStatus({ ...running, attempt: 3 }, job, "m", NOW)).toBeNull();
  });
});

describe("nextStep", () => {
  const T = 1_000_000_000;
  const s = { deadline: T + 60 * 60_000, finalSeenAt: null };
  const st = (over: object) => ({ ...running, ...over });

  it("comes back in 15 s while this attempt runs (status read + container ping)", () => {
    expect(nextStep(s, st({}), job, T)).toEqual({
      do: "wait",
      at: T + 15_000,
      finalSeenAt: null,
    });
    expect(nextStep(s, null, job, T)).toEqual({
      do: "wait",
      at: T + 15_000,
      finalSeenAt: null,
    });
    expect(nextStep(s, st({ attempt: 1, state: "done" }), job, T)).toEqual({
      do: "wait",
      at: T + 15_000,
      finalSeenAt: null,
    });
  });

  it("never waits past the deadline, and fails a running attempt there", () => {
    expect(nextStep(s, st({}), job, s.deadline - 10_000)).toEqual({
      do: "wait",
      at: s.deadline,
      finalSeenAt: null,
    });
    expect(nextStep(s, st({}), job, s.deadline)).toEqual({ do: "deadline" });
    expect(nextStep(s, null, job, s.deadline + 1)).toEqual({ do: "deadline" });
  });

  it("keeps a finished attempt's container 150 s, pinging it every 15 s, then stops it", () => {
    for (const state of ["done", "failed"])
      expect(nextStep(s, st({ state }), job, T)).toEqual({
        do: "wait",
        at: T + 15_000,
        finalSeenAt: T,
      });
    const seen = { ...s, finalSeenAt: T };
    expect(nextStep(seen, null, job, T + 140_000)).toEqual({
      do: "wait",
      at: T + 150_000,
      finalSeenAt: T,
    });
    expect(nextStep(seen, null, job, T + 150_000)).toEqual({ do: "stop" });
  });

  it("finishing just before the deadline still gets its 150 s", () => {
    const now = s.deadline - 1000;
    expect(nextStep(s, st({ state: "done" }), job, now)).toEqual({
      do: "wait",
      at: now + 15_000,
      finalSeenAt: now,
    });
    expect(
      nextStep({ ...s, finalSeenAt: now }, null, job, s.deadline + 1),
    ).toEqual({ do: "wait", at: s.deadline + 15_001, finalSeenAt: now });
    expect(
      nextStep({ ...s, finalSeenAt: now }, null, job, now + 150_000),
    ).toEqual({ do: "stop" });
  });

  it("stops a superseded attempt at once: a newer attempt owns the status", () => {
    expect(nextStep(s, st({ attempt: 3 }), job, T)).toEqual({ do: "stop" });
    expect(nextStep(s, st({ attempt: 3, state: "done" }), job, T)).toEqual({
      do: "stop",
    });
  });
});

describe("claimIsJobs", () => {
  const claim = { jobId: JOB_ID, attempt: 2, site: "demo", horizontal: {} };
  it("accepts this job's claim only", () => {
    expect(claimIsJobs(claim, job)).toBe(true);
    expect(claimIsJobs({ ...claim, site: "dem2" }, job)).toBe(false);
    expect(claimIsJobs({ ...claim, jobId: "x".repeat(26) }, job)).toBe(false);
    expect(claimIsJobs({ ...claim, attempt: 1 }, job)).toBe(false);
    expect(claimIsJobs({ ...claim, attempt: "2" }, job)).toBe(false);
    expect(claimIsJobs(null, job)).toBe(false);
  });

  it("forwards a mesh-only job's gate-only claim (no systems), for this job only", () => {
    const gate = { ...claim, horizontal: null, vertical: null, grid: null };
    expect(claimIsJobs(gate, job)).toBe(true);
    expect(claimIsJobs({ ...gate, attempt: 3 }, job)).toBe(false);
  });
});

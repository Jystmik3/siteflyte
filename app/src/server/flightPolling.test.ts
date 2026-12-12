import { describe, expect, it } from "vitest";
import type { JobsSummary, JobView } from "./flights";
import { dbTime } from "./siteClosed";
import { flightsHarness } from "./testFlights";

// What the Manage page's polling asks for: the job list reads the converter's status.json only
// for a running conversion, and the idle summary reads D1 only.

async function settled(state: "done" | "failed") {
  const h = await flightsHarness();
  const job = await h.newJob();
  await h.db
    .prepare(
      `UPDATE flight_jobs SET state = ?, attempt = 1, started_at = ?, finished_at = ? WHERE id = ?`,
    )
    .bind(state, new Date().toISOString(), new Date().toISOString(), job.id)
    .run();
  await h.r2.files.put(
    `sites/demo/jobs/${job.id}/status.json`,
    JSON.stringify({
      attempt: 1,
      state,
      updatedAt: new Date().toISOString(),
      live: ["2d"],
    }),
  );
  return { ...h, job };
}

describe("the job list", () => {
  it("doesn't read status.json for a finished or failed job", async () => {
    for (const state of ["done", "failed"] as const) {
      const { call, r2 } = await settled(state);
      const before = r2.calls.get ?? 0;
      const res = await call("GET", "jobs");
      const { jobs } = (await res.json()) as { jobs: JobView[] };
      expect(jobs[0].state).toBe(state);
      expect(r2.calls.get ?? 0).toBe(before);
    }
  });

  it("still reads it for a running conversion", async () => {
    const h = await flightsHarness();
    const job = await h.newJob();
    await h.db
      .prepare(
        `UPDATE flight_jobs SET state = 'converting', attempt = 1, started_at = ? WHERE id = ?`,
      )
      .bind(new Date().toISOString(), job.id)
      .run();
    const before = h.r2.calls.get ?? 0;
    await h.call("GET", "jobs");
    expect(h.r2.calls.get ?? 0).toBe(before + 1);
  });

  it("one job asked for by itself still shows the converter's status", async () => {
    const { call, job } = await settled("done");
    const view = (await (
      await call("GET", `jobs/${job.id}`)
    ).json()) as JobView;
    expect(view.live).toEqual(["2d"]);
  });
});

describe("the summary", () => {
  const summary = async (call: (m: string, p: string) => Promise<Response>) => {
    const res = await call("GET", "jobs/summary");
    expect(res.status).toBe(200);
    return (await res.json()) as JobsSummary;
  };

  it("counts conversions and uploads still receiving parts, without R2", async () => {
    const h = await flightsHarness();
    const before = { ...h.r2.calls };
    expect((await summary(h.call)).active).toBe(0);
    const job = await h.newJob();
    // Created, no part yet: not in progress.
    expect((await summary(h.call)).active).toBe(0);
    await h.db
      .prepare(`UPDATE flight_jobs SET activity_at = ? WHERE id = ?`)
      .bind(dbTime(new Date()), job.id)
      .run();
    expect((await summary(h.call)).active).toBe(1);
    await h.db
      .prepare(`UPDATE flight_jobs SET activity_at = ? WHERE id = ?`)
      .bind(dbTime(new Date(Date.now() - 10 * 60_000)), job.id)
      .run();
    expect((await summary(h.call)).active).toBe(0);
    await h.db
      .prepare(
        `UPDATE flight_jobs SET state = 'converting', attempt = 1 WHERE id = ?`,
      )
      .bind(job.id)
      .run();
    expect((await summary(h.call)).active).toBe(1);
    expect(h.r2.calls.get ?? 0).toBe(before.get ?? 0);
    expect(h.r2.calls.list ?? 0).toBe(before.list ?? 0);
  });

  it("changes its marker when a job is added, finishes or is canceled, and only then", async () => {
    const h = await flightsHarness();
    const m0 = (await summary(h.call)).marker;
    expect((await summary(h.call)).marker).toBe(m0);
    const job = await h.newJob();
    const m1 = (await summary(h.call)).marker;
    expect(m1).not.toBe(m0);
    await h.db
      .prepare(
        `UPDATE flight_jobs SET state = 'done', attempt = 1, finished_at = ? WHERE id = ?`,
      )
      .bind(new Date().toISOString(), job.id)
      .run();
    const m2 = (await summary(h.call)).marker;
    expect(m2).not.toBe(m1);
    const other = await h.newJob("20261118");
    const m3 = (await summary(h.call)).marker;
    expect(m3).not.toBe(m2);
    await h.call("DELETE", `jobs/${other.id}`);
    expect((await summary(h.call)).marker).not.toBe(m3);
  });

  it("answers GET only", async () => {
    const h = await flightsHarness();
    expect((await h.call("POST", "jobs/summary")).status).toBe(405);
  });
});

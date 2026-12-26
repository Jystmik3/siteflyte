import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONVERTER_PROTOCOL } from "./version";
import { outcomeOf, recordAttempt, STALLED } from "./attempts";
import { runSweep } from "./sweep";
import { testDb } from "./testDb";
import { flightsHarness } from "./testFlights";
import { REFRESH_NOW, refreshUsage, siteUsage, sizeText } from "./usage";

/** A bucket that lists two objects per page, to prove every page is read. */
function bucket(given: Record<string, number>) {
  const objects = { ...given };
  const seen: string[] = [];
  return {
    seen,
    objects,
    async list({ prefix, cursor }: { prefix: string; cursor?: string }) {
      seen.push(prefix);
      const keys = Object.keys(objects).filter((k) => k.startsWith(prefix)).sort();
      const from = cursor ? Number(cursor) : 0;
      const page = keys.slice(from, from + 2);
      const truncated = from + 2 < keys.length;
      return { objects: page.map((k) => ({ size: objects[k] })), truncated, cursor: truncated ? String(from + 2) : undefined };
    },
  };
}

describe("what each site stores", () => {
  let db: D1Database;
  beforeEach(async () => {
    db = testDb();
    await db.prepare(`INSERT INTO sites (code, name, created_by) VALUES ('AAA1', 'North yard', 't'), ('BBB2', 'Empty lot', 't'), ('CCC3', 'Quarry', 't')`).run();
  });
  const files = {
    "sites/aaa1/20261101/ortho.pack": 1_000_000,
    "sites/aaa1/20261101/dsm.pack": 500_000,
    "sites/aaa1/brand/logo": 2_000,
    "sites/aaa10/other": 9_999_999, // another prefix that starts the same: not counted
    "sites/ccc3/x": 7,
    "sites/zzz9/x": 7,
  };
  const stored = async () => (await siteUsage(db)).map((s) => [s.code, s.bytes, s.files, s.countedAt]);

  it("the panel reads saved counts and never lists the bucket", async () => {
    const b = bucket(files);
    expect(await stored()).toEqual([
      ["AAA1", null, null, null],
      ["BBB2", null, null, null],
      ["CCC3", null, null, null],
    ]);
    expect(b.seen).toEqual([]);
  });

  it("counts each site over every page and saves it with the time", async () => {
    const b = bucket(files);
    const done = await refreshUsage(db, b, { sites: 10, objects: 1000 }, new Date("2026-12-12T18:00:00Z"));
    expect(done).toEqual({ sites: 3, objects: 4 });
    expect(await stored()).toEqual([
      ["AAA1", 1_502_000, 3, "2026-12-12 18:00:00"],
      ["BBB2", 0, 0, "2026-12-12 18:00:00"],
      ["CCC3", 7, 1, "2026-12-12 18:00:00"],
    ]);
    // Folders are lowercase and end in a slash, so one site never counts another's files.
    expect(new Set(b.seen)).toEqual(new Set(["sites/aaa1/", "sites/bbb2/", "sites/ccc3/"]));
  });

  it("does a few sites per run: never counted first, then the oldest counts", async () => {
    const b = bucket(files);
    const day = (n: number) => new Date(`2026-12-${10 + n}T09:17:00Z`);
    expect(await refreshUsage(db, b, { sites: 2, objects: 1000 }, day(1))).toEqual({ sites: 2, objects: 3 });
    expect((await stored()).map((s) => s[3])).toEqual(["2026-12-11 09:17:00", "2026-12-11 09:17:00", null]);
    // Next run: the one never counted, then the oldest (AAA1 before BBB2 by code).
    b.objects["sites/aaa1/new.pack"] = 10;
    await refreshUsage(db, b, { sites: 2, objects: 1000 }, day(2));
    expect(await stored()).toEqual([
      ["AAA1", 1_502_010, 4, "2026-12-12 09:17:00"],
      ["BBB2", 0, 0, "2026-12-11 09:17:00"],
      ["CCC3", 7, 1, "2026-12-12 09:17:00"],
    ]);
    await refreshUsage(db, b, { sites: 1, objects: 1000 }, day(3));
    expect((await stored())[1]).toEqual(["BBB2", 0, 0, "2026-12-13 09:17:00"]);
  });

  it("stops once it has listed its share of objects, but always finishes a site it began", async () => {
    const b = bucket(files);
    // AAA1 alone has 3 objects: over the cap of 2, so it is counted whole and the run ends.
    expect(await refreshUsage(db, b, { sites: 10, objects: 2 })).toEqual({ sites: 1, objects: 3 });
    expect((await stored()).map((s) => s[2])).toEqual([3, null, null]);
  });

  it("the daily sweep refreshes the counts, and Refresh now is a small step", async () => {
    const h = await flightsHarness();
    vi.spyOn(console, "log").mockImplementation(() => {});
    h.r2.seed("sites/demo/20261101/a.000", "12345");
    const summary = await runSweep(h.env, new Date("2026-12-12T09:17:00Z"));
    expect(summary.usage).toEqual({ sites: 1, objects: 1 });
    expect(await siteUsage(h.db)).toEqual([
      { code: "DEMO", name: "Demo site", bytes: 5, files: 1, countedAt: "2026-12-12 09:17:00", flights: 0, minutes: 0 },
    ]);
    expect(REFRESH_NOW.sites).toBeLessThanOrEqual(5);
  });

  it("writes sizes the way storage is billed", () => {
    expect(sizeText(0)).toBe("0");
    expect(sizeText(400)).toBe("1 KB");
    expect(sizeText(2_400_000)).toBe("2 MB");
    expect(sizeText(7_140_000_000)).toBe("7.1 GB");
  });
});

describe("conversion time, attempt by attempt", () => {
  type Harness = Awaited<ReturnType<typeof flightsHarness>>;
  let h: Harness;
  const FILES = JSON.stringify([{ role: "ortho", name: "o.tiff", size: 5, key: "sites/demo/jobs/x/in/ortho/o.tiff", uploadId: null, done: true }]);
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const job = async (dir: string, state: string, attempt: number, startedAt: string | null = null) => {
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 26); // a job id: 26 letters and digits
    await h.db
      .prepare(`INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state, attempt, started_at) VALUES (?, 'DEMO', ?, ?, 't', ?, ?, ?)`)
      .bind(id, dir, FILES, state, attempt, startedAt)
      .run();
    return id;
  };
  const status = (id: string, s: Record<string, unknown>) => h.r2.seed(`sites/demo/jobs/${id}/status.json`, JSON.stringify(s));
  const attempts = async () =>
    (
      await h.db
        .prepare(`SELECT job_id, attempt, outcome, minutes FROM job_attempts ORDER BY id`)
        .all<{ job_id: string; attempt: number; outcome: string; minutes: number | null }>()
    ).results;
  const usage = async () => (await siteUsage(h.db))[0];

  beforeEach(async () => {
    h = await flightsHarness();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps a failed attempt's time through a retry, and both after the job is cleared", async () => {
    const started = ago(10);
    const id = await job("20261117", "converting", 1, started);
    status(id, { attempt: 1, state: "failed", message: "Bad file", updatedAt: ago(7), finishedAt: ago(7) });
    expect(((await (await h.call("GET", `jobs/${id}`)).json()) as { state: string }).state).toBe("failed");
    expect(await attempts()).toEqual([{ job_id: id, attempt: 1, outcome: "failed", minutes: 3 }]);

    // Retry: the row forgets the first attempt's time; the record does not.
    vi.stubGlobal("fetch", async () => Response.json({ started: "started", protocol: CONVERTER_PROTOCOL }, { status: 202 }));
    expect((await h.call("POST", `jobs/${id}/retry`)).status).toBe(200);
    expect(await h.row(id)).toMatchObject({ state: "converting", attempt: 2, minutes: null });
    expect(await attempts()).toHaveLength(1);
    const again = String((await h.row(id))!.started_at);
    const end = new Date(Date.parse(again) + 5 * 60_000).toISOString();
    status(id, { attempt: 2, state: "done", updatedAt: end, finishedAt: end });
    await h.call("GET", `jobs/${id}`);
    await h.call("GET", `jobs/${id}`); // seen again: recorded once
    expect(await attempts()).toEqual([
      { job_id: id, attempt: 1, outcome: "failed", minutes: 3 },
      { job_id: id, attempt: 2, outcome: "done", minutes: 5 },
    ]);
    expect(await usage()).toMatchObject({ flights: 1, minutes: 8 });

    // Clearing the finished job deletes its row. The totals stay.
    expect((await h.call("DELETE", `jobs/${id}`)).status).toBe(200);
    expect(await h.row(id)).toBeNull();
    expect(await attempts()).toHaveLength(2);
    expect(await usage()).toMatchObject({ flights: 1, minutes: 8 });
  });

  it("counts an attempt that stopped responding up to the converter's last report", async () => {
    const reported = await job("20261117", "converting", 1, ago(600));
    status(reported, { attempt: 1, state: "running", updatedAt: ago(596) });
    const silent = await job("20261118", "converting", 1, ago(600));
    await runSweep(h.env);
    expect(await h.row(reported)).toMatchObject({ state: "failed", error: STALLED, minutes: null });
    expect(await attempts()).toEqual([
      { job_id: reported, attempt: 1, outcome: "stalled", minutes: 4 },
      { job_id: silent, attempt: 1, outcome: "stalled", minutes: null },
    ]);
    expect(await usage()).toMatchObject({ flights: 0, minutes: 4 });
  });

  it("records an attempt the converter never took, with no time", async () => {
    const id = await job("20261117", "uploading", 0);
    vi.stubGlobal("fetch", async () => new Response("no", { status: 503 }));
    await h.call("POST", `jobs/${id}/start`);
    expect(await h.row(id)).toMatchObject({ state: "failed", attempt: 1 });
    expect(await attempts()).toEqual([{ job_id: id, attempt: 1, outcome: "failed", minutes: 0 }]);
  });

  it("records nothing for an upload that never started converting", async () => {
    const id = await job("20261117", "uploading", 0);
    expect((await h.call("DELETE", `jobs/${id}`)).status).toBe(200);
    expect(await attempts()).toEqual([]);
  });

  it("puts an unrecorded last attempt on record when its job is removed or started again", async () => {
    // A failed job from before attempts were recorded, with its time still on the row.
    const cleared = await job("20261117", "failed", 2, ago(30));
    await h.db.prepare(`UPDATE flight_jobs SET minutes = 6, error = 'Bad file' WHERE id = ?`).bind(cleared).run();
    await h.call("DELETE", `jobs/${cleared}`);
    expect(await attempts()).toEqual([{ job_id: cleared, attempt: 2, outcome: "canceled", minutes: 6 }]);

    const retried = await job("20261118", "failed", 1, ago(30));
    await h.db.prepare(`UPDATE flight_jobs SET minutes = 2, error = ? WHERE id = ?`).bind(STALLED, retried).run();
    vi.stubGlobal("fetch", async () => new Response(null, { status: 202 }));
    await h.call("POST", `jobs/${retried}/retry`);
    expect((await attempts())[1]).toEqual({ job_id: retried, attempt: 1, outcome: "stalled", minutes: 2 });
  });

  it("reads how an attempt ended from the job row", () => {
    expect(outcomeOf({ state: "done", error: null }, "superseded")).toBe("done");
    expect(outcomeOf({ state: "failed", error: "Bad file" }, "superseded")).toBe("failed");
    expect(outcomeOf({ state: "failed", error: `${STALLED} Its uploaded files were removed.` }, "superseded")).toBe("stalled");
    expect(outcomeOf({ state: "uploading", error: null }, "superseded")).toBe("superseded");
    expect(outcomeOf({ state: "canceled", error: null }, "canceled")).toBe("canceled");
  });

  it("records an attempt once", async () => {
    const row = { id: "j", siteCode: "demo", dir: "20261117", attempt: 1, startedAt: null, finishedAt: null, minutes: 1.5 };
    expect(await recordAttempt(h.db, row, "done")).toBe(true);
    expect(await recordAttempt(h.db, { ...row, minutes: 9 }, "failed")).toBe(false);
    expect(await recordAttempt(h.db, { ...row, attempt: 0 }, "failed")).toBe(false);
    expect(await attempts()).toEqual([{ job_id: "j", attempt: 1, outcome: "done", minutes: 1.5 }]);
  });
});

describe("the migration", () => {
  it("puts the finished and failed jobs already there on record", () => {
    const sqlite = new DatabaseSync(":memory:");
    const apply = (file: string) => {
      for (const statement of readFileSync(`drizzle/${file}`, "utf8").split("--> statement-breakpoint"))
        if (statement.trim()) sqlite.exec(statement);
    };
    const files = readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort();
    const at = files.indexOf("0018_usage.sql");
    files.slice(0, at).forEach(apply);
    const job = sqlite.prepare(
      `INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state, attempt, minutes, error) VALUES (?, 'AAA1', ?, '[]', 't', ?, ?, ?, ?)`,
    );
    job.run("j1", "20261101", "done", 1, 2.5, null);
    job.run("j2", "20261115", "done", 2, 1.5, null);
    job.run("j3", "20261120", "failed", 1, 0.5, "Bad file");
    job.run("j4", "20261121", "failed", 1, null, STALLED);
    job.run("j5", "20261122", "uploading", 0, null, null);
    job.run("j6", "20261123", "converting", 1, null, null);
    apply(files[at]);
    expect(sqlite.prepare(`SELECT job_id, attempt, outcome, minutes FROM job_attempts ORDER BY job_id`).all().map((r) => ({ ...r }))).toEqual([
      { job_id: "j1", attempt: 1, outcome: "done", minutes: 2.5 },
      { job_id: "j2", attempt: 2, outcome: "done", minutes: 1.5 },
      { job_id: "j3", attempt: 1, outcome: "failed", minutes: 0.5 },
      { job_id: "j4", attempt: 1, outcome: "stalled", minutes: null },
    ]);
    expect((sqlite.prepare(`SELECT count(*) AS n FROM flight_jobs`).get() as { n: number }).n).toBe(6);
  });
});

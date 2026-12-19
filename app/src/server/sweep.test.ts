import { beforeEach, describe, expect, it, vi } from "vitest";
import { CAPS, runSweep } from "./sweep";
import { flightsHarness, tiffBytes } from "./testFlights";

// The bucket stand-in dates objects from the real clock, so the sweep runs "now".
const NOW = new Date();
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const db = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const FILES = (over: Record<string, unknown> = {}) =>
  JSON.stringify([{ role: "ortho", name: "o.tiff", size: 5, key: "sites/demo/jobs/x/in/ortho/o.tiff", uploadId: null, done: true, ...over }]);

type Harness = Awaited<ReturnType<typeof flightsHarness>>;
let h: Harness;
let logs: string[];
const sql = (q: string, ...args: (string | number | null)[]) => h.db.prepare(q).bind(...args).run();
const rows = async (q: string) => (await h.db.prepare(q).all<Record<string, unknown>>()).results;
const sweep = () => runSweep(h.env, NOW);
const job = (id: string, dir: string, state: string, more: Record<string, string | number | null> = {}) => {
  const cols = { id, site_code: "DEMO", dir, files: FILES(), created_by: "t", state, ...more };
  return sql(
    `INSERT INTO flight_jobs (${Object.keys(cols).join(", ")}) VALUES (${Object.keys(cols).map(() => "?").join(", ")})`,
    ...Object.values(cols),
  );
};

beforeEach(async () => {
  h = await flightsHarness();
  logs = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => void logs.push(line));
});

describe("the daily sweep", () => {
  it("logs one line per job and does nothing on a quiet copy, twice", async () => {
    for (let i = 0; i < 2; i++) {
      logs = [];
      const summary = await sweep();
      expect(Object.keys(summary)).toEqual(["conversions", "uploads", "failed", "deleted", "packs", "media", "systems", "leftovers", "items", "removed", "usage"]);
      expect(logs).toHaveLength(11);
      expect(logs[0]).toBe("sweep conversions: looked 0, settled 0");
      expect(logs[3]).toBe("sweep deleted: flights 0, objects 0, skipped 0");
    }
  });

  it("one job failing doesn't stop the others", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await sql(`INSERT INTO deleted_flights (id, site_code, dir, flight_json, deleted_by, deleted_at, purge_after) VALUES ('t', 'DEMO', '20261001', '{}', 't', ?, ?)`, db(daysAgo(31)), db(daysAgo(1)));
    h.r2.seed("sites/demo/20261001/a.000", "x", 40);
    h.r2.fail.list = 1; // the purge's listing
    const summary = await sweep();
    expect(summary.deleted).toHaveProperty("error");
    expect(errors).toHaveBeenCalledOnce();
    expect(summary.media).toEqual({ panoramas: 0, overlays: 0, uploadsAborted: 0 });
    // Next day it goes through.
    expect((await sweep()).deleted).toEqual({ flights: 1, objects: 1, skipped: 0 });
  });
});

describe("1 conversions", () => {
  it("fails a conversion that stopped responding, without anyone polling, and frees the site's provisional system", async () => {
    await job("stale", "20261117", "converting", { attempt: 1, started_at: daysAgo(1).toISOString() });
    await job("fresh", "20261201", "converting", { attempt: 1, started_at: new Date().toISOString() });
    await sql(`UPDATE sites SET crs_code = 'EPSG:1', crs_wkt = 'w', crs_claimed_by = 'stale'`);
    expect((await sweep()).conversions).toEqual({ looked: 2, settled: 1 });
    expect(await rows(`SELECT id, state, error FROM flight_jobs ORDER BY id`)).toEqual([
      { id: "fresh", state: "converting", error: null },
      { id: "stale", state: "failed", error: "The conversion stopped responding. Retry it." },
    ]);
    // "fresh" is still converting in that system, so it stays for now.
    expect((await rows(`SELECT crs_code FROM sites`))[0].crs_code).toBe("EPSG:1");
  });

  it("takes a finished conversion's result from its status", async () => {
    await job("done1", "20261117", "converting", { attempt: 1, started_at: new Date().toISOString() });
    h.r2.seed("sites/demo/jobs/done1/status.json", JSON.stringify({ attempt: 1, state: "done", updatedAt: new Date().toISOString(), finishedAt: new Date().toISOString() }));
    await sweep();
    expect((await rows(`SELECT state FROM flight_jobs`))[0].state).toBe("done");
  });
});

describe("2 abandoned uploads", () => {
  it("cancels an upload nothing arrived for in 7 days: aborts its uploads, deletes its files and row", async () => {
    const live = await h.newJob("20261117", 50 * 1024 * 1024 + 4);
    await h.call("PUT", `jobs/${live.id}/files/0/parts/1`, tiffBytes(50 * 1024 * 1024));
    h.r2.seed(`sites/demo/jobs/${live.id}/in/ortho/leftover`, "x");
    expect(h.r2.uploads.size).toBe(1);
    expect((await h.row(live.id))!.activity_at).not.toBeNull();
    // Still active today: left alone.
    expect((await sweep()).uploads).toEqual({ abandoned: 0, removed: 0 });
    await sql(`UPDATE flight_jobs SET activity_at = ?, created_at = ?`, db(daysAgo(8)), db(daysAgo(20)));
    expect((await sweep()).uploads).toEqual({ abandoned: 1, removed: 1 });
    expect(await rows(`SELECT id FROM flight_jobs`)).toEqual([]);
    expect(await rows(`SELECT * FROM flight_job_parts`)).toEqual([]);
    expect(h.r2.uploads.size).toBe(0);
    expect(h.r2.keys("sites/demo/jobs/")).toEqual([]);
    // The date is free again.
    expect((await h.newJob("20261117")).dir).toBe("20261117");
  });

  it("goes by the last part, not by when the upload began; and by its start when no part ever came", async () => {
    await job("slow", "20261117", "uploading", { created_at: db(daysAgo(30)), activity_at: db(daysAgo(1)) });
    await job("never", "20261201", "uploading", { created_at: db(daysAgo(8)) });
    await job("new", "20261205", "uploading", { created_at: db(daysAgo(2)) });
    expect((await sweep()).uploads).toEqual({ abandoned: 1, removed: 1 });
    expect((await rows(`SELECT id FROM flight_jobs ORDER BY id`)).map((r) => r.id)).toEqual(["new", "slow"]);
  });

  it("finishes a cancel that was cut short, and handles a capped number per run", async () => {
    for (let i = 0; i < CAPS.uploads + 2; i++)
      await job(`old${i}`, `202610${String(i + 10)}`, "uploading", { created_at: db(daysAgo(9 + i)) });
    expect((await sweep()).uploads).toEqual({ abandoned: CAPS.uploads, removed: CAPS.uploads });
    expect((await sweep()).uploads).toEqual({ abandoned: 2, removed: 2 });
    await job("half", "20261117", "canceled");
    h.r2.seed("sites/demo/jobs/half/in/ortho/o.tiff", "x");
    expect((await sweep()).uploads).toEqual({ abandoned: 0, removed: 1 });
    expect(h.r2.keys()).toEqual([]);
  });
});

describe("3 failed jobs", () => {
  it("removes the uploaded files of a job that failed over 30 days ago, keeps the row and says so; Retry is refused", async () => {
    const id = "abcdefghijklmnopqrstuvwxyz";
    await job(id, "20261001", "failed", { attempt: 1, error: "The files are in latitude/longitude.", finished_at: daysAgo(31).toISOString() });
    await job("recent", "20261117", "failed", { attempt: 1, finished_at: daysAgo(29).toISOString() });
    h.r2.seed(`sites/demo/jobs/${id}/in/ortho/o.tiff`, "x");
    h.r2.seed(`sites/demo/jobs/${id}/status.json`, "{}");
    h.r2.seed("sites/demo/jobs/recent/in/ortho/o.tiff", "x");
    expect((await sweep()).failed).toEqual({ jobs: 1, objects: 2 });
    expect(h.r2.keys()).toEqual(["sites/demo/jobs/recent/in/ortho/o.tiff"]);
    const row = (await h.row(id))!;
    expect(row.state).toBe("failed");
    expect(row.error).toBe(
      "The files are in latitude/longitude. Its uploaded files were removed 30 days after it failed, so it can't be retried. Upload the flight again.",
    );
    const retry = await h.call("POST", `jobs/${id}/retry`);
    expect(retry.status).toBe(409);
    expect(await retry.text()).toContain("can't be retried");
    const view = (await (await h.call("GET", `jobs/${id}`)).json()) as { inputsGone: boolean };
    expect(view.inputsGone).toBe(true);
    // Twice changes nothing more.
    expect((await sweep()).failed).toEqual({ jobs: 0, objects: 0 });
    expect((await h.row(id))!.error).toBe(row.error);
  });
});

describe("4 deleted flights", () => {
  const trash = (id: string, dir: string, purgeAfter: Date) =>
    sql(`INSERT INTO deleted_flights (id, site_code, dir, flight_json, deleted_by, deleted_at, purge_after) VALUES (?, 'DEMO', ?, '{"packs":["a"]}', 't', ?, ?)`, id, dir, db(daysAgo(31)), db(purgeAfter));

  it("removes a flight whose 30 days are over, and leaves one that still has time", async () => {
    await trash("due", "20261001", daysAgo(1));
    await trash("not", "20261015", new Date(NOW.getTime() + 86_400_000));
    for (const dir of ["20261001", "20261015"]) {
      h.r2.seed(`sites/demo/${dir}/a.json`, "{}", 40);
      h.r2.seed(`sites/demo/${dir}/a.000`, "x", 40);
    }
    expect((await sweep()).deleted).toEqual({ flights: 1, objects: 2, skipped: 0 });
    expect(h.r2.keys()).toEqual(["sites/demo/20261015/a.000", "sites/demo/20261015/a.json"]);
    expect(await rows(`SELECT id, purged_at IS NOT NULL AS purged FROM deleted_flights ORDER BY id`)).toEqual([
      { id: "due", purged: 1 },
      { id: "not", purged: 0 },
    ]);
    expect((await sweep()).deleted).toEqual({ flights: 0, objects: 0, skipped: 0 });
  });

  it("leaves a date alone that somehow has a live flight", async () => {
    await trash("due", "20261001", daysAgo(1));
    h.r2.seed("sites/demo/20261001/flight.json", "{}", 1);
    expect((await sweep()).deleted).toEqual({ flights: 0, objects: 0, skipped: 1 });
    expect(h.r2.keys()).toHaveLength(1);
  });
});

describe("5 orphan packs", () => {
  const flight = (dir: string, packs: string[]) => h.r2.seed(`sites/demo/${dir}/flight.json`, JSON.stringify({ dir, date: "2026-11-17", packs }), 20);
  const pack = (dir: string, name: string, days: number) => {
    h.r2.seed(`sites/demo/${dir}/${name}.json`, "{}", days);
    h.r2.seed(`sites/demo/${dir}/${name}.000`, "x", days);
    h.r2.seed(`sites/demo/${dir}/${name}.001`, "x", days);
  };

  it("removes packs the live flight doesn't name once they are 7 days old, and nothing else", async () => {
    flight("20261117", ["ab12c1"]);
    pack("20261117", "ab12c1", 20); // live
    pack("20261117", "ab12c0", 20); // an earlier attempt's
    pack("20261117", "msab12c2", 3); // unnamed but young
    h.r2.seed("sites/demo/20261117/notes.txt", "x", 20); // not a pack file
    h.r2.seed("sites/demo/panos/p1/thumb.jpg", "x", 20);
    expect((await sweep()).packs).toEqual({ folders: 1, objects: 3 });
    expect(h.r2.keys("sites/demo/20261117/")).toEqual([
      "sites/demo/20261117/ab12c1.000",
      "sites/demo/20261117/ab12c1.001",
      "sites/demo/20261117/ab12c1.json",
      "sites/demo/20261117/flight.json",
      "sites/demo/20261117/msab12c2.000",
      "sites/demo/20261117/msab12c2.001",
      "sites/demo/20261117/msab12c2.json",
      "sites/demo/20261117/notes.txt",
    ]);
    expect(h.r2.store.has("sites/demo/panos/p1/thumb.jpg")).toBe(true);
    expect((await sweep()).packs).toEqual({ folders: 1, objects: 0 });
  });

  it("skips a date with an upload or conversion under way, with its flight in the trash, or with nothing certain", async () => {
    flight("20261101", ["a1"]);
    pack("20261101", "old1", 20);
    await job("j1", "20261101", "converting", { attempt: 1, started_at: new Date().toISOString() });
    flight("20261102", ["a1"]);
    pack("20261102", "old2", 20);
    await job("j2", "20261102", "uploading");
    pack("20261103", "old3", 20); // its flight is in the trash
    await sql(`INSERT INTO deleted_flights (id, site_code, dir, flight_json, deleted_by, deleted_at, purge_after) VALUES ('t', 'DEMO', '20261103', '{}', 't', ?, '2099-01-01 00:00:00')`, db(daysAgo(2)));
    pack("20261104", "old4", 20); // no flight.json and no record of one
    h.r2.seed("sites/demo/20261105/flight.json", "not json", 20);
    pack("20261105", "old5", 20);
    h.r2.seed("sites/demo/20261106/flight.json", JSON.stringify({ dir: "20261199", packs: [] }), 20); // not this folder's
    pack("20261106", "old6", 20);
    const before = h.r2.keys();
    const { packs } = await sweep();
    expect(packs).toMatchObject({ objects: 0 });
    expect(h.r2.keys()).toEqual(before);
  });

  it("finishes a permanent delete that was cut short: what it left behind goes, newer files stay", async () => {
    await sql(
      `INSERT INTO deleted_flights (id, site_code, dir, flight_json, deleted_by, deleted_at, purge_after, purged_at) VALUES ('t', 'DEMO', '20261001', '{}', 't', ?, ?, ?)`,
      db(daysAgo(45)),
      db(daysAgo(15)),
      db(daysAgo(10)),
    );
    pack("20261001", "left1", 40);
    h.r2.seed("sites/demo/20261001/thumb.jpg", "x", 40);
    h.r2.seed("sites/demo/20261001/new1.000", "x", 8); // written after the delete
    expect((await sweep()).packs).toEqual({ folders: 1, objects: 4 });
    expect(h.r2.keys()).toEqual(["sites/demo/20261001/new1.000"]);
  });
});

describe("6 unfinished photos, videos and plans", () => {
  it("removes rows never marked ready after 7 days, with their files; ready and recent ones stay", async () => {
    const pano = (id: string, ready: number, created: Date) =>
      sql(`INSERT INTO panoramas (id, site_code, flight_dir, lat, lon, width, height, ready, created_by, created_at) VALUES (?, 'DEMO', '20261117', 1, 1, 10, 5, ?, 't', ?)`, id, ready, db(created));
    const plan = (id: string, ready: number, created: Date) =>
      sql(`INSERT INTO overlays (id, site_code, width, height, tiles, ready, created_by, created_at) VALUES (?, 'DEMO', 10, 5, '{}', ?, 't', ?)`, id, ready, db(created));
    await pano("stuck", 0, daysAgo(8));
    await pano("ready", 1, daysAgo(8));
    await pano("today", 0, daysAgo(1));
    await plan("stuckplan", 0, daysAgo(8));
    await plan("readyplan", 1, daysAgo(8));
    for (const k of ["panos/stuck/thumb.jpg", "panos/stuck/phone.jpg", "panos/ready/thumb.jpg", "panos/today/thumb.jpg", "overlays/stuckplan/tiles.bin", "overlays/readyplan/tiles.bin"])
      h.r2.seed(`sites/demo/${k}`, "x");
    expect((await sweep()).media).toEqual({ panoramas: 1, overlays: 1, uploadsAborted: 0 });
    expect((await rows(`SELECT id FROM panoramas ORDER BY id`)).map((r) => r.id)).toEqual(["ready", "today"]);
    expect((await rows(`SELECT id FROM overlays`)).map((r) => r.id)).toEqual(["readyplan"]);
    expect(h.r2.keys()).toEqual(["sites/demo/overlays/readyplan/tiles.bin", "sites/demo/panos/ready/thumb.jpg", "sites/demo/panos/today/thumb.jpg"]);
    expect((await sweep()).media).toEqual({ panoramas: 0, overlays: 0, uploadsAborted: 0 });
  });

  it("files that could not be deleted are tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await sql(`INSERT INTO overlays (id, site_code, width, height, tiles, ready, created_by, created_at) VALUES ('stuck', 'DEMO', 10, 5, '{}', 0, 't', ?)`, db(daysAgo(8)));
    h.r2.seed("sites/demo/overlays/stuck/tiles.bin", "x");
    h.r2.fail.delete = 1;
    const first = await sweep();
    expect(first.media).toEqual({ panoramas: 0, overlays: 1, uploadsAborted: 0 });
    // The same run already tries again, right after.
    expect(first.leftovers).toEqual({ folders: 1, objects: 1, failed: 0 });
    expect(h.r2.keys()).toEqual([]);
  });
});

describe("7 coordinate systems", () => {
  it("clears a system whose claiming job is gone when the site has no flights, and confirms one whose job is done", async () => {
    await sql(`UPDATE sites SET crs_code = 'EPSG:1', crs_wkt = 'w', crs_claimed_by = 'gone'`);
    await sql(`INSERT INTO sites (code, name, created_by, crs_code, crs_wkt, crs_claimed_by) VALUES ('BBB2', 'B', 't', 'EPSG:2', 'w', 'ok')`);
    await sql(`INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state) VALUES ('ok', 'BBB2', '20261117', '[]', 't', 'done')`);
    expect((await sweep()).systems).toEqual({ looked: 2, confirmed: 1, cleared: 1 });
    expect(await rows(`SELECT code, crs_code, crs_claimed_by FROM sites ORDER BY code`)).toEqual([
      { code: "BBB2", crs_code: "EPSG:2", crs_claimed_by: null },
      { code: "DEMO", crs_code: null, crs_claimed_by: null },
    ]);
  });
});

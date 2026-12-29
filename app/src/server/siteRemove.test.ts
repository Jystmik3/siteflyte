// Removing a site: only an empty, open one goes; everything it owned goes with it; its billing
// history stays; and a clean-up that was cut short is finished later.
import { beforeEach, describe, expect, it } from "vitest";
import { countSites, monthRange } from "../../scripts/sites-lib.mjs";
import { setSiteClosed } from "./siteClosed";
import { clearLeftovers, removeBlockers, removeSite } from "./siteRemove";
import { runSweep } from "./sweep";
import { flightsHarness } from "./testFlights";

let h: Awaited<ReturnType<typeof flightsHarness>>;
const sql = (q: string, ...args: (string | number | null)[]) => h.db.prepare(q).bind(...args).run();
const rows = async (q: string) => (await h.db.prepare(q).all<Record<string, unknown>>()).results;
const count = async (table: string, code = "DEMO") =>
  Number((await rows(`SELECT count(*) AS n FROM ${table} WHERE site_code = '${code}'`))[0].n);
const remove = (code = "demo", now?: Date) => removeSite(h.env, code, "owner@example.com", now);

const media = (id: string, ready = 1, deletedAt: string | null = null, uploadId: string | null = null, code = "DEMO") =>
  sql(
    `INSERT INTO panoramas (id, site_code, flight_dir, lat, lon, width, height, ready, created_by, deleted_at, upload_id) VALUES (?, ?, '20261117', 1, 1, 1, 1, ?, 't', ?, ?)`,
    id, code, ready, deletedAt, uploadId,
  );
const plan = (id: string, deletedAt: string | null = null) =>
  sql(`INSERT INTO overlays (id, site_code, width, height, tiles, ready, created_by, deleted_at) VALUES (?, 'DEMO', 1, 1, '{}', 1, 't', ?)`, id, deletedAt);
const job = (id: string, state: string) =>
  sql(`INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state) VALUES (?, 'DEMO', '20261117', '[]', 't', ?)`, id, state);
const markup = (id: string, code = "DEMO") =>
  sql(`INSERT INTO markups (id, site_code, n, kind, geometry, label, detail, by) VALUES (?, ?, 1, 'Area', '{}', '', '', 't')`, id, code);

beforeEach(async () => {
  h = await flightsHarness();
  await sql(`INSERT INTO sites (code, name, created_by) VALUES ('KEEP', 'Other site', 't')`);
  await markup("other", "KEEP");
  h.r2.seed("sites/keep/brand/logo", "x");
});

describe("removing a site", () => {
  it("takes everything the site owned, and nothing of another site", async () => {
    await markup("m1");
    await media("old", 1, "2026-12-01 00:00:00");
    await plan("oldplan", "2026-12-01 00:00:00");
    await job("j1", "failed");
    await sql(`INSERT INTO flight_job_parts (job_id, file_index, part_number, etag, size) VALUES ('j1', 0, 1, 'e', 1)`);
    await sql(`INSERT INTO share_links (id, site_code, token_hash, label, created_by) VALUES ('s1', 'DEMO', 'h', 'GC', 't')`);
    await sql(`INSERT INTO usage_cache (site_code, bytes, objects, computed_at) VALUES ('DEMO', 1, 1, 'x')`);
    await sql(
      `INSERT INTO deleted_flights (id, site_code, dir, flight_json, deleted_by, deleted_at, purge_after) VALUES ('t1', 'DEMO', '20261117', '{}', 't', '2026-12-01 00:00:00', '2026-12-31 00:00:00')`,
    );
    const { uploadId } = await h.env.files.createMultipartUpload("sites/demo/panos/half/video.mp4");
    await media("half", 0, null, uploadId);
    for (const k of ["brand/logo", "20261117/a.000", "panos/old/thumb.jpg", "jobs/j1/in/ortho/o.tif"]) h.r2.seed(`sites/demo/${k}`, "x");

    expect(await remove("demo", new Date("2026-12-17T12:00:00Z"))).toEqual({ filesLeft: false });

    expect(await rows(`SELECT code FROM sites`)).toEqual([{ code: "KEEP" }]);
    for (const t of ["markups", "panoramas", "overlays", "flight_jobs", "share_links", "usage_cache", "deleted_flights"])
      expect([t, await count(t)]).toEqual([t, 0]);
    expect(await rows(`SELECT * FROM flight_job_parts`)).toEqual([]);
    expect(h.r2.keys()).toEqual(["sites/keep/brand/logo"]);
    expect(h.r2.uploads.size).toBe(0);
    expect(await count("markups", "KEEP")).toBe(1);
    expect(await rows(`SELECT kind, at, by FROM site_events WHERE site_code = 'DEMO' AND kind = 'removed'`)).toEqual([
      { kind: "removed", at: "2026-12-17 12:00:00", by: "owner@example.com" },
    ]);
  });

  it("refuses while anything is on the site, says what, and changes nothing", async () => {
    h.r2.seed("sites/demo/20261117/flight.json", "{}");
    await media("p1");
    await media("p2");
    await plan("pl");
    await job("j1", "converting");
    await markup("m1");
    expect(await removeBlockers(h.env, "demo")).toEqual([
      "flights",
      "a flight uploading or converting",
      "2 photos, panoramas or videos",
      "1 plan",
    ]);
    await expect(remove()).rejects.toThrow(
      "it still has flights, a flight uploading or converting, 2 photos, panoramas or videos and 1 plan.",
    );
    expect(await rows(`SELECT code FROM sites WHERE code = 'DEMO'`)).toHaveLength(1);
    expect(await count("markups")).toBe(1);
    expect(await rows(`SELECT * FROM site_events WHERE kind = 'removed'`)).toEqual([]);
    expect(h.r2.keys("sites/demo/")).toEqual(["sites/demo/20261117/flight.json"]);
  });

  it("refuses a closed site and one that does not exist", async () => {
    await setSiteClosed(h.db, "demo", true);
    await expect(remove()).rejects.toThrow("This site is closed");
    await expect(remove("nope")).rejects.toThrow("no longer exists");
  });

  it("something added between the check and the removal keeps the site and all it has", async () => {
    await markup("m1");
    const batch = h.env.DB.batch.bind(h.env.DB);
    const env = {
      ...h.env,
      DB: new Proxy(h.env.DB, {
        get: (t, k) =>
          k === "batch"
            ? async (s: D1PreparedStatement[]) => (await plan("late"), batch(s))
            : typeof t[k as keyof D1Database] === "function"
              ? (t[k as keyof D1Database] as (...a: unknown[]) => unknown).bind(t)
              : t[k as keyof D1Database],
      }),
    };
    await expect(removeSite(env, "demo", "o")).rejects.toThrow("it still has 1 plan");
    expect(await rows(`SELECT code FROM sites WHERE code = 'DEMO'`)).toHaveLength(1);
    expect(await count("markups")).toBe(1);
    expect(await rows(`SELECT * FROM site_events WHERE kind = 'removed'`)).toEqual([]);
  });

  it("files that could not be deleted go with the next daily sweep, or before the code is used again", async () => {
    h.r2.seed("sites/demo/brand/logo", "x");
    h.r2.fail.delete = 1;
    expect(await remove()).toEqual({ filesLeft: true });
    expect(h.r2.keys("sites/demo/")).toHaveLength(1);
    expect((await runSweep(h.env)).removed).toEqual({ sites: 1, objects: 1 });
    expect(h.r2.keys()).toEqual(["sites/keep/brand/logo"]);

    h.r2.seed("sites/demo/brand/logo", "x");
    await clearLeftovers(h.env, "demo");
    expect(h.r2.keys()).toEqual(["sites/keep/brand/logo"]);
  });

  it("never clears the files of a site that exists, even if its code was removed before", async () => {
    await remove();
    await sql(`INSERT INTO sites (code, name, created_by) VALUES ('DEMO', 'New one', 't')`);
    h.r2.seed("sites/demo/brand/logo", "new");
    expect((await runSweep(h.env)).removed).toEqual({ sites: 0, objects: 0 });
    await clearLeftovers(h.env, "demo");
    await clearLeftovers(h.env, "keep");
    expect(h.r2.keys()).toEqual(["sites/demo/brand/logo", "sites/keep/brand/logo"]);
  });
});

describe("counting a removed site", () => {
  const e = (kind: string, at: string) => ({ site_code: "GONE", kind, at: `${at} 18:00:00` });
  const counted = (month: string, events: ReturnType<typeof e>[], live: { code: string; name: string }[] = []) => {
    const c = countSites(live, monthRange(month), events);
    return { active: c.active.map((s) => s.name), closed: c.closed.map((s) => s.name), later: c.later.map((s) => s.name) };
  };
  const none = { active: [], closed: [], later: [] };

  it("counts for the months it was open in, and is left out after", () => {
    const events = [e("created", "2026-10-05"), e("removed", "2026-12-17")];
    expect(counted("2026-11", events).active).toEqual(["(removed site)"]);
    expect(counted("2026-12", events).active).toEqual(["(removed site)"]);
    expect(counted("2027-01", events)).toEqual(none);
  });

  it("is counted once when added and removed in the same month", () => {
    const events = [e("created", "2026-12-16"), e("removed", "2026-12-17")];
    expect(counted("2026-12", events).active).toEqual(["(removed site)"]);
    expect(counted("2027-01", events)).toEqual(none);
  });

  it("counts again from when its code is used for a new site", () => {
    const events = [e("created", "2026-09-05"), e("removed", "2026-10-10"), e("created", "2026-12-10")];
    const live = [{ code: "GONE", name: "New one" }];
    expect(counted("2026-11", events, live).active).toEqual([]);
    expect(counted("2026-12", events, live).active).toEqual(["New one"]);
    expect(counted("2027-01", events, live).active).toEqual(["New one"]);
  });

  it("leaves out history with no site and no removal, as before", () => {
    expect(counted("2026-12", [e("created", "2026-10-05")])).toEqual(none);
  });
});

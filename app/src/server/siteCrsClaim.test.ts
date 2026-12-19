import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { CLAIM_PATH, handleConverterClaim } from "./converter";
import { sign } from "./signing";
import { setSiteClosed } from "./siteClosed";
import { canResetCrs, releaseCrsClaim, resetSiteCrs } from "./siteCrs";
import { flightsHarness } from "./testFlights";
import { purgeFlightNow } from "./trash";

const JOB = "abcdefghijklmnopqrstuvwxyz";
const DIR = "20261117";
const H = { code: "EPSG:6342", name: "NAD83(2011) / UTM zone 13N", wkt: "PROJCS[UTM]", proj4: "+proj=utm +zone=13", unit: "m" };
const FILES = JSON.stringify([{ role: "ortho", name: "o.tiff", size: 5, key: "k", uploadId: null, done: true }]);
const CRS = ["crs_code", "crs_name", "crs_wkt", "crs_proj4", "crs_unit", "v_datum", "v_name", "v_unit", "dsm_grid", "crs_claimed_by"];

/** A site whose first flight is converting and has just claimed the site's system. */
async function claimed() {
  const h = await flightsHarness();
  const sql = (q: string, ...args: (string | number | null)[]) => h.db.prepare(q).bind(...args).run();
  await sql(
    `INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state, attempt, started_at) VALUES (?, 'DEMO', ?, ?, 't', 'converting', 1, ?)`,
    JOB,
    DIR,
    FILES,
    new Date().toISOString(),
  );
  const claim = async (jobId = JOB) => {
    const body = JSON.stringify({ jobId, attempt: 1, site: "demo", horizontal: H, vertical: { datum: "EPSG:5703", name: "NAVD88", unit: "m" }, grid: [1, 2, 3, 4] });
    const time = Math.floor(Date.now() / 1000);
    return handleConverterClaim(
      new Request(`https://portal.test${CLAIM_PATH}`, {
        method: "POST",
        headers: { "x-wdd-time": String(time), "x-wdd-sig": await sign("k", time, "POST", CLAIM_PATH, body) },
        body,
      }),
      h.env,
    );
  };
  expect((await claim()).status).toBe(200);
  const site = async () => (await h.db.prepare(`SELECT * FROM sites WHERE code = 'DEMO'`).first<Record<string, unknown>>())!;
  const cleared = async () => {
    const s = await site();
    return CRS.every((c) => s[c] === null);
  };
  /** The converter's status.json for the running attempt. */
  const status = (state: "done" | "failed") =>
    h.r2.seed(
      `sites/demo/jobs/${JOB}/status.json`,
      JSON.stringify({ jobId: JOB, attempt: 1, state, updatedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), message: state === "failed" ? "Wrong system." : null }),
    );
  const publish = (dir = DIR) => h.r2.seed(`sites/demo/${dir}/flight.json`, JSON.stringify({ dir, date: "2026-11-17", packs: [] }));
  return { ...h, sql, claim, site, cleared, status, publish };
}

describe("the first flight's claim on the site's coordinate system is provisional", () => {
  it("records which job set the system", async () => {
    const { site } = await claimed();
    expect(await site()).toMatchObject({ crs_code: "EPSG:6342", v_datum: "EPSG:5703", dsm_grid: "1,2,3,4", crs_claimed_by: JOB });
  });

  it("a later flight's claim doesn't take the claim over", async () => {
    const { sql, claim, site } = await claimed();
    const other = "zyxwvutsrqponmlkjihgfedcba";
    await sql(`INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state, attempt, started_at) VALUES (?, 'DEMO', '20261201', ?, 't', 'converting', 1, ?)`, other, FILES, new Date().toISOString());
    expect((await claim(other)).status).toBe(200);
    expect((await site()).crs_claimed_by).toBe(JOB);
  });

  it("stays when the job is done, and is no longer provisional", async () => {
    const { call, status, publish, site } = await claimed();
    publish();
    status("done");
    await call("GET", `jobs/${JOB}`); // the page's poll settles the job
    expect(await site()).toMatchObject({ crs_code: "EPSG:6342", crs_claimed_by: null });
  });

  it("is cleared when the first upload fails before anything is published", async () => {
    const { call, status, cleared } = await claimed();
    status("failed");
    await call("GET", `jobs/${JOB}`);
    expect(await cleared()).toBe(true);
  });

  it("is cleared when the first conversion stops responding (settled by a poll)", async () => {
    const { call, sql, cleared } = await claimed();
    await sql(`UPDATE flight_jobs SET started_at = '2026-01-01T00:00:00.000Z' WHERE id = ?`, JOB);
    await call("GET", "jobs");
    expect(await cleared()).toBe(true);
  });

  it("is kept when the job failed after its 2D went live, and cleared once that flight is deleted for good", async () => {
    const h = await claimed();
    h.publish();
    h.status("failed");
    await h.call("GET", `jobs/${JOB}`);
    expect(await h.cleared()).toBe(false);
    // Canceling the failed job changes nothing while the flight is live.
    expect((await h.call("DELETE", `jobs/${JOB}`)).status).toBe(200);
    expect(await h.cleared()).toBe(false);
    // In the trash it still counts.
    expect((await h.call("DELETE", DIR)).status).toBe(200);
    expect(await releaseCrsClaim(h.env, "demo")).toBe("kept");
    const orm = drizzle(h.db, { schema });
    const [t] = await orm.select().from(schema.deletedFlights);
    await purgeFlightNow(h.env, orm, "demo", t.id);
    expect(await h.cleared()).toBe(true);
  });

  it("is cleared when the failed first upload is canceled, and the next upload claims afresh", async () => {
    const h = await claimed();
    await h.sql(`UPDATE flight_jobs SET state = 'failed' WHERE id = ?`, JOB);
    expect(await h.cleared()).toBe(false); // nothing has looked yet
    expect((await h.call("DELETE", `jobs/${JOB}`)).status).toBe(200);
    expect(await h.cleared()).toBe(true);
  });

  it("is not cleared while another flight of the site is converting in that system", async () => {
    const h = await claimed();
    await h.sql(`INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state, attempt) VALUES ('other', 'DEMO', '20261201', '[]', 't', 'converting', 1)`);
    await h.sql(`UPDATE flight_jobs SET state = 'failed' WHERE id = ?`, JOB);
    expect(await releaseCrsClaim(h.env, "demo")).toBe("kept");
    await h.sql(`UPDATE flight_jobs SET state = 'failed' WHERE id = 'other'`);
    expect(await releaseCrsClaim(h.env, "demo")).toBe("cleared");
  });

  it("leaves a site from before this change alone (no claiming job recorded)", async () => {
    const h = await claimed();
    await h.sql(`UPDATE sites SET crs_claimed_by = NULL`);
    await h.sql(`UPDATE flight_jobs SET state = 'failed' WHERE id = ?`, JOB);
    expect(await releaseCrsClaim(h.env, "demo")).toBe("kept");
    expect((await h.site()).crs_code).toBe("EPSG:6342");
  });

  describe("when the converter refuses the start", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("a retried first upload that can't start gives the system back", async () => {
      const h = await claimed();
      await h.sql(`UPDATE flight_jobs SET state = 'failed' WHERE id = ?`, JOB);
      vi.stubGlobal("fetch", async () => new Response("no", { status: 503 }));
      expect((await h.call("POST", `jobs/${JOB}/retry`)).status).toBe(200);
      expect(await h.cleared()).toBe(true);
    });
  });
});

describe("Reset coordinate system (owner)", () => {
  it("clears the system of a site with no flights, uploads or conversions", async () => {
    const h = await claimed();
    await h.sql(`UPDATE flight_jobs SET state = 'done' WHERE id = ?`, JOB);
    await h.sql(`UPDATE sites SET crs_claimed_by = NULL`);
    expect(await canResetCrs(h.env, "demo")).toBe(true);
    await resetSiteCrs(h.env, "demo");
    expect(await h.cleared()).toBe(true);
    expect(await canResetCrs(h.env, "demo")).toBe(false); // nothing to reset now
  });

  it("is not offered, and is refused, on a closed site until it is reopened", async () => {
    const h = await claimed();
    await h.sql(`UPDATE flight_jobs SET state = 'done' WHERE id = ?`, JOB);
    await setSiteClosed(h.env.DB, "demo", true);
    expect(await canResetCrs(h.env, "demo")).toBe(false);
    await expect(resetSiteCrs(h.env, "demo")).rejects.toThrow("This site is closed");
    expect((await h.site()).crs_code).toBe("EPSG:6342");
    await setSiteClosed(h.env.DB, "demo", false);
    expect(await canResetCrs(h.env, "demo")).toBe(true);
    await resetSiteCrs(h.env, "demo");
    expect(await h.cleared()).toBe(true);
  });

  it("is refused by the server with a live flight, a flight in the trash, or an upload or conversion under way", async () => {
    const refused = "can only be reset while the site has no flights";
    const converting = await claimed();
    expect(await canResetCrs(converting.env, "demo")).toBe(false);
    await expect(resetSiteCrs(converting.env, "demo")).rejects.toThrow(refused);

    const uploading = await claimed();
    await uploading.sql(`UPDATE flight_jobs SET state = 'uploading' WHERE id = ?`, JOB);
    await expect(resetSiteCrs(uploading.env, "demo")).rejects.toThrow(refused);

    const live = await claimed();
    await live.sql(`UPDATE flight_jobs SET state = 'done' WHERE id = ?`, JOB);
    live.publish();
    expect(await canResetCrs(live.env, "demo")).toBe(false);
    await expect(resetSiteCrs(live.env, "demo")).rejects.toThrow(refused);

    // The same flight, deleted but still in the trash.
    expect((await live.call("DELETE", DIR)).status).toBe(200);
    expect(await canResetCrs(live.env, "demo")).toBe(false);
    await expect(resetSiteCrs(live.env, "demo")).rejects.toThrow(refused);
    expect((await live.site()).crs_code).toBe("EPSG:6342");
  });
});

import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { setSiteClosed } from "./siteClosed";
import { flightsHarness } from "./testFlights";
import { daysLeft, listTrash, purgeFlight, purgeFlightNow, restoreFlight } from "./trash";

const DIR = "20261117";
const FLIGHT = JSON.stringify({ dir: DIR, date: "2026-11-17", label: "After grading", layers: ["ortho"], packs: ["ab12c1", "msab12c1"] });

/** A site with one published flight: flight.json, two packs, and one object no pack names. */
async function published() {
  const h = await flightsHarness();
  const p = `sites/demo/${DIR}/`;
  h.r2.seed(`${p}flight.json`, FLIGHT);
  for (const pack of ["ab12c1", "msab12c1"]) {
    h.r2.seed(`${p}${pack}.json`, "{}");
    h.r2.seed(`${p}${pack}.000`, "bytes");
  }
  h.r2.seed(`${p}thumb.jpg`, "x");
  h.r2.seed("sites/demo/20261201/flight.json", "{}"); // another date, never touched
  const db = drizzle(h.db, { schema });
  const trash = () => listTrash(db, "DEMO");
  return { ...h, p, orm: db, trash, del: () => h.call("DELETE", DIR) };
}

describe("deleting a flight", () => {
  it("removes only flight.json and keeps its text, who and when", async () => {
    const { del, r2, p, trash, db } = await published();
    const before = r2.keys(p).length;
    expect((await del()).status).toBe(200);
    expect(r2.store.has(`${p}flight.json`)).toBe(false);
    expect(r2.keys(p)).toHaveLength(before - 1); // the packs stay where they are
    const [t] = await trash();
    expect(t).toMatchObject({ dir: DIR, date: "2026-11-17", label: "After grading", deletedBy: "pilot@example.com", daysLeft: 30 });
    const row = await db.prepare(`SELECT flight_json FROM deleted_flights`).first<{ flight_json: string }>();
    expect(row!.flight_json).toBe(FLIGHT);
  });

  it("answers 404 for a date with no flight, and says so when it is already deleted", async () => {
    const { del, call } = await published();
    expect((await call("DELETE", "20270101")).status).toBe(404);
    await del();
    const again = await del();
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("already deleted");
  });

  it("stays refused while the flight is being converted", async () => {
    const { del, db, r2, p } = await published();
    await db.prepare(`INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state, attempt) VALUES ('j', 'DEMO', ?, '[]', 't', 'converting', 1)`).bind(DIR).run();
    expect((await del()).status).toBe(409);
    expect(r2.store.has(`${p}flight.json`)).toBe(true);
  });

  it("leaves the flight live when flight.json can't be removed", async () => {
    const { del, r2, trash, p } = await published();
    r2.fail.delete = 1;
    await expect(del()).rejects.toThrow();
    expect(r2.store.has(`${p}flight.json`)).toBe(true);
    expect(await trash()).toEqual([]);
  });
});

describe("a date whose flight is in the trash", () => {
  it("refuses a new upload, a start and a retry, offering to restore or delete permanently", async () => {
    const h = await published();
    // A replacing upload that was already under way, all files in.
    const waiting = { id: "abcdefghijklmnopqrstuvwxyz" };
    await h.db
      .prepare(`INSERT INTO flight_jobs (id, site_code, dir, files, created_by, replace) VALUES (?, 'DEMO', ?, ?, 't', 1)`)
      .bind(waiting.id, DIR, JSON.stringify([{ role: "ortho", name: "o.tiff", size: 5, key: "k", uploadId: null, done: true }]))
      .run();
    await h.del();
    const res = await h.call("POST", "jobs", { dir: DIR, label: "", replace: true, files: [{ role: "ortho", name: "b-orthomosaic.tiff", size: 5 }] });
    expect(res.status).toBe(409);
    expect(await res.text()).toBe(
      `The Nov 17, 2026 flight was deleted and can still be restored. An owner can restore it or delete it permanently under "Recently deleted" on the site's Manage page; then upload again.`,
    );
    expect((await h.call("POST", `jobs/${waiting.id}/start`)).status).toBe(409);
    await h.db.prepare(`UPDATE flight_jobs SET state = 'failed', attempt = 1 WHERE id = ?`).bind(waiting.id).run();
    expect((await h.call("POST", `jobs/${waiting.id}/retry`)).status).toBe(409);
    // Another date is free.
    expect((await h.newJob("20261205")).dir).toBe("20261205");
  });
});

describe("restoring a deleted flight", () => {
  it("writes flight.json back as it was and takes it out of the trash", async () => {
    const { del, r2, p, trash, env, orm } = await published();
    await del();
    const [t] = await trash();
    await restoreFlight(env, orm, "demo", t.id);
    expect(new TextDecoder().decode(r2.store.get(`${p}flight.json`)!.bytes)).toBe(FLIGHT);
    expect(await trash()).toEqual([]);
    await restoreFlight(env, orm, "demo", t.id); // twice is fine
    // And it can be deleted again.
    expect((await del()).status).toBe(200);
    expect(await trash()).toHaveLength(1);
  });

  it("is refused when a pack it names is gone, on a closed site, and when the date has a flight again", async () => {
    const { del, r2, p, trash, env, orm, db } = await published();
    await del();
    const [t] = await trash();
    const first = r2.store.get(`${p}msab12c1.000`)!;
    r2.store.delete(`${p}msab12c1.000`);
    await expect(restoreFlight(env, orm, "demo", t.id)).rejects.toThrow("no longer there");
    r2.store.set(`${p}msab12c1.000`, first);

    await setSiteClosed(db, "demo", true);
    await expect(restoreFlight(env, orm, "demo", t.id)).rejects.toThrow("This site is closed");
    await expect(purgeFlightNow(env, orm, "demo", t.id)).rejects.toThrow("This site is closed");
    await setSiteClosed(db, "demo", false);

    r2.seed(`${p}flight.json`, `{"other":true}`);
    await expect(restoreFlight(env, orm, "demo", t.id)).rejects.toThrow("has a flight again");
    expect(await trash()).toHaveLength(1);
    expect(r2.store.has(`${p}flight.json`)).toBe(true);
  });

  it("puts it back in the trash when flight.json can't be written", async () => {
    const { del, r2, trash, env, orm } = await published();
    await del();
    const [t] = await trash();
    r2.fail.put = 1;
    await expect(restoreFlight(env, orm, "demo", t.id)).rejects.toThrow();
    expect(await trash()).toHaveLength(1);
  });

  it("refuses another site's flight and one that was purged", async () => {
    const { del, trash, env, orm } = await published();
    await del();
    const [t] = await trash();
    await expect(restoreFlight(env, orm, "othr", t.id)).rejects.toThrow("no longer in the trash");
    await purgeFlightNow(env, orm, "demo", t.id);
    await expect(restoreFlight(env, orm, "demo", t.id)).rejects.toThrow("no longer in the trash");
  });
});

describe("deleting a flight permanently", () => {
  it("removes everything under the date's folder, and only that; then the date is free", async () => {
    const h = await published();
    await h.del();
    const [t] = await h.trash();
    await purgeFlightNow(h.env, h.orm, "demo", t.id);
    expect(h.r2.keys(h.p)).toEqual([]);
    expect(h.r2.keys()).toEqual(["sites/demo/20261201/flight.json"]);
    expect(await h.trash()).toEqual([]);
    expect((await h.newJob(DIR)).dir).toBe(DIR);
  });

  it("is safe to run twice, and goes back in the trash when the delete fails", async () => {
    const { del, r2, env, orm, p } = await published();
    await del();
    const row = (await orm.select().from(schema.deletedFlights))[0];
    r2.fail.list = 1;
    await expect(purgeFlight(env, orm, row)).rejects.toThrow();
    expect((await orm.select().from(schema.deletedFlights))[0].purgedAt).toBeNull();
    expect(await purgeFlight(env, orm, row)).toBe(5);
    expect(await purgeFlight(env, orm, row)).toBeNull();
    expect(r2.keys(p)).toEqual([]);
  });
});

describe("daysLeft", () => {
  it("counts whole days, never below zero", () => {
    const now = Date.parse("2026-12-12T12:00:00Z");
    expect(daysLeft("2027-01-11 12:00:00", now)).toBe(30);
    expect(daysLeft("2026-12-13 11:00:00", now)).toBe(1);
    expect(daysLeft("2026-12-01 00:00:00", now)).toBe(0);
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { countSites, monthRange } from "../../scripts/sites-lib.mjs";
import { changesSiteData, closedAtOf, dbTime, setSiteClosed } from "./siteClosed";
import { testDb } from "./testDb";

async function withSite() {
  const db = testDb();
  await db
    .prepare(`INSERT INTO sites (code, name, created_by) VALUES ('DEMO', 'Demo site', 'owner@example.com')`)
    .run();
  return db;
}

describe("closing a site", () => {
  it("a new site is open", async () => {
    expect(await closedAtOf(await withSite(), "demo")).toBeNull();
  });

  it("closes with the time, in the database's own form, and reopens", async () => {
    const db = await withSite();
    const at = new Date("2026-12-10T23:05:09.123Z");
    expect(await setSiteClosed(db, "demo", true, at)).toBe("2026-12-10 23:05:09");
    expect(await closedAtOf(db, "DEMO")).toBe("2026-12-10 23:05:09");
    expect(await setSiteClosed(db, "demo", false, at)).toBeNull();
    expect(await closedAtOf(db, "demo")).toBeNull();
  });

  it("closing twice keeps the first time", async () => {
    const db = await withSite();
    await setSiteClosed(db, "demo", true, new Date("2026-11-30T12:00:00Z"));
    expect(await setSiteClosed(db, "demo", true, new Date("2026-12-05T12:00:00Z"))).toBe("2026-11-30 12:00:00");
  });

  it("refuses a site that does not exist, and touches no other site", async () => {
    const db = await withSite();
    await expect(setSiteClosed(db, "nope", true)).rejects.toThrow("no longer exists");
    expect(await closedAtOf(db, "demo")).toBeNull();
    expect(await closedAtOf(db, "nope")).toBeNull();
  });

  it("refuses to close while a flight is uploading or converting, naming each", async () => {
    const db = await withSite();
    const job = `INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state) VALUES (?, 'DEMO', ?, '[]', 't', ?)`;
    await db.prepare(job).bind("a", "20261117", "uploading").run();
    await db.prepare(job).bind("b", "20261201", "converting").run();
    await db.prepare(job).bind("c", "20261205", "failed").run();
    await expect(setSiteClosed(db, "demo", true)).rejects.toThrow(
      "This site can't be closed yet: the Nov 17, 2026 flight is uploading and the Dec 1, 2026 flight is converting. Wait for them to finish, or cancel the upload on its date's page, then close the site.",
    );
    expect(await closedAtOf(db, "demo")).toBeNull();
    await db.prepare(`DELETE FROM flight_jobs WHERE id = 'a'`).run();
    await expect(setSiteClosed(db, "demo", true)).rejects.toThrow("the Dec 1, 2026 flight is converting. Wait for it to finish");
    // Finished, failed and canceled uploads don't stand in the way.
    await db.prepare(`UPDATE flight_jobs SET state = 'done' WHERE id = 'b'`).run();
    expect(await setSiteClosed(db, "demo", true, new Date("2026-12-10T23:05:09Z"))).toBe("2026-12-10 23:05:09");
  });

  it("writes time the way created_at is written", () => {
    expect(dbTime(new Date("2026-01-02T03:04:05Z"))).toBe("2026-01-02 03:04:05");
  });
});

describe("the history of closing and reopening", () => {
  const events = async (db: D1Database) =>
    (await db.prepare(`SELECT site_code, kind, at, by FROM site_events ORDER BY id`).all<{ site_code: string; kind: string; at: string; by: string }>()).results;

  it("adds a row for each close and reopen, with who did it", async () => {
    const db = await withSite();
    await setSiteClosed(db, "demo", true, new Date("2026-09-05T18:00:00Z"), "owner@example.com");
    await setSiteClosed(db, "demo", false, new Date("2026-12-03T18:00:00Z"), "owner@example.com");
    await setSiteClosed(db, "demo", true, new Date("2026-12-20T18:00:00Z"), "other@example.com");
    expect(await events(db)).toEqual([
      { site_code: "DEMO", kind: "closed", at: "2026-09-05 18:00:00", by: "owner@example.com" },
      { site_code: "DEMO", kind: "reopened", at: "2026-12-03 18:00:00", by: "owner@example.com" },
      { site_code: "DEMO", kind: "closed", at: "2026-12-20 18:00:00", by: "other@example.com" },
    ]);
    expect(await closedAtOf(db, "demo")).toBe("2026-12-20 18:00:00");
  });

  it("adds nothing when nothing changes", async () => {
    const db = await withSite();
    await setSiteClosed(db, "demo", false); // already open
    await setSiteClosed(db, "demo", true, new Date("2026-09-05T18:00:00Z"));
    await setSiteClosed(db, "demo", true, new Date("2026-09-06T18:00:00Z")); // already closed
    expect((await events(db)).map((e) => e.kind)).toEqual(["closed"]);
    // A close that is refused leaves no row either.
    await setSiteClosed(db, "demo", false, new Date("2026-09-07T18:00:00Z"));
    await db
      .prepare(`INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state) VALUES ('a', 'DEMO', '20261117', '[]', 't', 'uploading')`)
      .run();
    await expect(setSiteClosed(db, "demo", true)).rejects.toThrow("can't be closed yet");
    expect((await events(db)).map((e) => e.kind)).toEqual(["closed", "reopened"]);
  });

  it("the count for a past month is the same before and after a reopen", async () => {
    const db = await withSite();
    await db.prepare(`UPDATE sites SET created_at = '2026-01-10 12:00:00' WHERE code = 'DEMO'`).run();
    await db.prepare(`INSERT INTO site_events (site_code, kind, at, by) VALUES ('DEMO', 'created', '2026-01-10 12:00:00', '')`).run();
    const active = async (month: string) => {
      const rows = (await db.prepare(`SELECT code, name, created_at, closed_at FROM sites`).all<{ code: string; name: string; created_at: string; closed_at: string | null }>()).results;
      return countSites(rows, monthRange(month), await events(db)).active.length;
    };
    await setSiteClosed(db, "demo", true, new Date("2026-09-05T18:00:00Z"));
    expect(await active("2026-10")).toBe(0);
    await setSiteClosed(db, "demo", false, new Date("2026-12-03T18:00:00Z"));
    expect(await active("2026-10")).toBe(0);
    // Reopened Dec 3: not open when December began, so first billed in January.
    expect(await active("2026-12")).toBe(0);
    expect(await active("2027-01")).toBe(1);
  });

  it("the migration fills in the history of sites that were already there", () => {
    const sqlite = new DatabaseSync(":memory:");
    const apply = (file: string) => {
      for (const statement of readFileSync(`drizzle/${file}`, "utf8").split("--> statement-breakpoint"))
        if (statement.trim()) sqlite.exec(statement);
    };
    const files = readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort();
    const at = files.indexOf("0016_site_events.sql");
    files.slice(0, at).forEach(apply);
    sqlite.exec(`INSERT INTO sites (code, name, created_by, created_at) VALUES ('OPEN', 'Open', 'a@example.com', '2026-01-10 12:00:00')`);
    sqlite.exec(`INSERT INTO sites (code, name, created_by, created_at, closed_at) VALUES ('SHUT', 'Shut', 'b@example.com', '2026-02-01 12:00:00', '2026-09-05 18:00:00')`);
    apply(files[at]);
    expect(sqlite.prepare(`SELECT site_code, kind, at, by FROM site_events ORDER BY id`).all().map((r) => ({ ...r }))).toEqual([
      { site_code: "OPEN", kind: "created", at: "2026-01-10 12:00:00", by: "a@example.com" },
      { site_code: "SHUT", kind: "created", at: "2026-02-01 12:00:00", by: "b@example.com" },
      { site_code: "SHUT", kind: "closed", at: "2026-09-05 18:00:00", by: "" },
    ]);
    // Both sites are still there, untouched.
    expect(sqlite.prepare(`SELECT code, closed_at FROM sites ORDER BY code`).all().map((r) => ({ ...r }))).toEqual([
      { code: "OPEN", closed_at: null },
      { code: "SHUT", closed_at: "2026-09-05 18:00:00" },
    ]);
  });
});

describe("what a closed site freezes", () => {
  it("uploads, changes and deletes of flights, photos, plans and the logo", () => {
    for (const part of ["flights", "panoramas", "overlays", "logo"])
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "post"])
        expect(changesSiteData(method, part)).toBe(true);
  });

  it("never a read, and never markups or the site's files", () => {
    for (const part of ["flights", "panoramas", "overlays", "logo"])
      for (const method of ["GET", "HEAD", "OPTIONS", "get"])
        expect(changesSiteData(method, part)).toBe(false);
    expect(changesSiteData("POST", "markups")).toBe(false);
    expect(changesSiteData("DELETE", "markups")).toBe(false);
    expect(changesSiteData("GET", "site.json")).toBe(false);
    expect(changesSiteData("POST", undefined)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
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

  it("writes time the way created_at is written", () => {
    expect(dbTime(new Date("2026-01-02T03:04:05Z"))).toBe("2026-01-02 03:04:05");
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

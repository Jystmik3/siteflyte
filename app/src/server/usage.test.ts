import { beforeEach, describe, expect, it } from "vitest";
import { testDb } from "./testDb";
import { siteUsage, sizeText } from "./usage";

let db: D1Database;
beforeEach(async () => {
  db = testDb();
  await db.prepare(`INSERT INTO sites (code, name, created_by) VALUES ('AAA1', 'North yard', 't'), ('BBB2', 'Empty lot', 't')`).run();
  const job = `INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state, minutes) VALUES (?, ?, ?, '[]', 't', ?, ?)`;
  await db.prepare(job).bind("j1", "AAA1", "20261101", "done", 2.5).run();
  await db.prepare(job).bind("j2", "AAA1", "20261115", "done", 1.5).run();
  await db.prepare(job).bind("j3", "AAA1", "20261120", "failed", 0.5).run();
  await db.prepare(job).bind("j4", "AAA1", "20261121", "uploading", null).run();
});

/** A bucket that lists two objects per page, to prove every page is read. */
function bucket(objects: Record<string, number>) {
  const seen: string[] = [];
  return {
    seen,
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

describe("usage", () => {
  it("adds up each site's stored bytes over every page, and its conversions", async () => {
    const b = bucket({
      "sites/aaa1/20261101/ortho.pack": 1_000_000,
      "sites/aaa1/20261101/dsm.pack": 500_000,
      "sites/aaa1/brand/logo": 2_000,
      "sites/aaa10/other": 9_999_999, // another prefix that starts the same: not counted
      "sites/zzz9/x": 7,
    });
    const usage = await siteUsage(db, b);
    expect(usage).toEqual([
      { code: "AAA1", name: "North yard", bytes: 1_502_000, files: 3, flights: 2, minutes: 4.5 },
      { code: "BBB2", name: "Empty lot", bytes: 0, files: 0, flights: 0, minutes: 0 },
    ]);
    // Folders are lowercase and end in a slash, so one site never counts another's files.
    expect(new Set(b.seen)).toEqual(new Set(["sites/aaa1/", "sites/bbb2/"]));
  });

  it("writes sizes the way storage is billed", () => {
    expect(sizeText(0)).toBe("0");
    expect(sizeText(400)).toBe("1 KB");
    expect(sizeText(2_400_000)).toBe("2 MB");
    expect(sizeText(7_140_000_000)).toBe("7.1 GB");
  });
});

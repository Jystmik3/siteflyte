// The site count for billing (scripts/copy-sites.mjs): the month's edges and who counts.
import { describe, expect, it } from "vitest";
import { copyReport, countSites, currentMonth, dbInstant, monthRange, rowsFromWrangler } from "../../scripts/sites-lib.mjs";

describe("monthRange", () => {
  it("runs from midnight on the 1st to midnight on the next 1st, Mountain time", () => {
    const dec = monthRange("2026-12");
    expect(dec.start.toISOString()).toBe("2026-12-01T07:00:00.000Z"); // MST, UTC-7
    expect(dec.end.toISOString()).toBe("2027-01-01T07:00:00.000Z");
  });

  it("follows daylight time", () => {
    const mar = monthRange("2026-03");
    expect(mar.start.toISOString()).toBe("2026-03-01T07:00:00.000Z"); // MST
    expect(mar.end.toISOString()).toBe("2026-04-01T06:00:00.000Z"); // MDT, UTC-6
    expect(monthRange("2026-11").start.toISOString()).toBe("2026-11-01T06:00:00.000Z"); // still MDT at midnight
  });

  it("takes another zone", () => {
    expect(monthRange("2026-07", "UTC").start.toISOString()).toBe("2026-07-01T00:00:00.000Z");
    expect(monthRange("2026-07", "America/New_York").start.toISOString()).toBe("2026-07-01T04:00:00.000Z");
  });

  it("refuses anything that is not a month or a zone", () => {
    for (const bad of ["2026-13", "2026-1", "26-12", "december", "", undefined])
      expect(() => monthRange(bad)).toThrow("--month");
    expect(() => monthRange("2026-12", "Mars/Olympus")).toThrow("--tz");
  });
});

describe("currentMonth", () => {
  it("is the month in the zone, not in UTC", () => {
    // 3 AM UTC on Jan 1 is still Dec 31 in Denver.
    expect(currentMonth(new Date("2027-01-01T03:00:00Z"))).toBe("2026-12");
    expect(currentMonth(new Date("2027-01-01T03:00:00Z"), "UTC")).toBe("2027-01");
  });
});

describe("countSites", () => {
  const dec = monthRange("2026-12");
  const row = (code: string, created_at: string, closed_at: string | null = null) => ({ code, name: `Site ${code}`, created_at, closed_at });
  const codes = (list: { code: string }[]) => list.map((s) => s.code);

  it("counts a site that was open at any moment of the month", () => {
    const c = countSites(
      [
        row("OPEN", "2026-10-01 12:00:00"),
        row("NEWW", "2026-12-20 12:00:00"),
        row("CLMO", "2026-10-01 12:00:00", "2026-12-15 12:00:00"), // closed during the month
        row("CLBF", "2026-10-01 12:00:00", "2026-11-20 12:00:00"), // closed before it
        row("CLAF", "2026-10-01 12:00:00", "2027-01-05 12:00:00"), // closed after it
        row("LATE", "2027-01-02 12:00:00"),
      ],
      dec,
    );
    expect(codes(c.active)).toEqual(["OPEN", "NEWW", "CLMO", "CLAF"]);
    expect(codes(c.closed)).toEqual(["CLBF"]);
    expect(codes(c.later)).toEqual(["LATE"]);
  });

  it("uses the zone's midnight for the edges", () => {
    // Nov 30, 11:30 PM Mountain = Dec 1, 06:30 UTC: closed before December began.
    expect(codes(countSites([row("EDGE", "2026-10-01 12:00:00", "2026-12-01 06:30:00")], dec).closed)).toEqual(["EDGE"]);
    // Dec 1, 12:30 AM Mountain = 07:30 UTC: open for half an hour of December, so it counts.
    expect(codes(countSites([row("EDGE", "2026-10-01 12:00:00", "2026-12-01 07:30:00")], dec).active)).toEqual(["EDGE"]);
    // Created Dec 31, 11:30 PM Mountain = Jan 1, 06:30 UTC: counts for December.
    expect(codes(countSites([row("EDGE", "2027-01-01 06:30:00")], dec).active)).toEqual(["EDGE"]);
  });

  it("counts a site whose dates cannot be read rather than dropping it", () => {
    expect(codes(countSites([{ code: "ODD1", name: "x", created_at: "garbage", closed_at: null }], dec).active)).toEqual(["ODD1"]);
  });
});

describe("reading Wrangler's answer", () => {
  it("takes the rows out of the JSON, whatever is printed before it", () => {
    const out = `some notice\n[\n {"results":[{"code":"DEMO","name":"Demo"}],"success":true,"meta":{}}\n]`;
    expect(rowsFromWrangler(out)).toEqual([{ code: "DEMO", name: "Demo" }]);
  });

  it("fails in Wrangler's own words", () => {
    expect(() => rowsFromWrangler("X [ERROR] no such column: closed_at")).toThrow("no such column");
    expect(() => rowsFromWrangler("")).toThrow();
  });

  it("reads database times as UTC", () => {
    expect(dbInstant("2026-12-10 23:05:00")?.toISOString()).toBe("2026-12-10T23:05:00.000Z");
    expect(dbInstant(null)).toBeNull();
    expect(dbInstant("nope")).toBeNull();
  });
});

describe("copyReport", () => {
  it("gives the count, the amount and each site with its dates in the zone", () => {
    const dec = monthRange("2026-12");
    const lines = copyReport(
      "acme",
      countSites(
        [
          { code: "AAAA", name: "First", created_at: "2026-10-01 12:00:00", closed_at: null },
          { code: "BBBB", name: "Second", created_at: "2026-10-01 12:00:00", closed_at: "2026-12-15 12:00:00" },
          { code: "CCCC", name: "Third", created_at: "2026-10-01 12:00:00", closed_at: "2026-11-02 12:00:00" },
        ],
        dec,
      ),
      { price: 25 },
    );
    expect(lines[0]).toBe("acme: 2 active sites = $50.00");
    expect(lines[1]).toContain("active  AAAA  First  (added 2026-10-01)");
    expect(lines[2]).toContain("closed 2026-12-15: last month it counts");
    expect(lines[3]).toContain("closed  CCCC  Third  (closed 2026-11-02, not counted)");
  });

  it("does not call it the last month for a site closed after the month ended", () => {
    const nov = monthRange("2026-11");
    const rows = [{ code: "BBBB", name: "Second", created_at: "2026-10-01 12:00:00", closed_at: "2026-12-15 12:00:00" }];
    const lines = copyReport("acme", countSites(rows, nov), { price: 25, end: nov.end });
    expect(lines[0]).toBe("acme: 1 active site = $25.00");
    expect(lines[1]).toBe("    active  BBBB  Second  (added 2026-10-01)");
  });
});

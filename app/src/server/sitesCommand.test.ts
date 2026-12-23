// The site count for billing (scripts/copy-sites.mjs): the month's edges and who counts.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  addStorage,
  amountOf,
  compareSnapshots,
  copyReport,
  countSites,
  currentMonth,
  dbInstant,
  keepSnapshot,
  monthRange,
  periodRange,
  RULE_PERIOD,
  rowsFromWrangler,
  snapshotOf,
} from "../../scripts/sites-lib.mjs";
import type { SiteRow } from "../../scripts/sites-lib.d.mts";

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

describe("periodRange (a client's own billing day)", () => {
  it("runs from midnight on the billing day to midnight on the same day next month, Mountain time", () => {
    const p = periodRange("2027-01-21");
    expect(p.month).toBe("2027-01-21");
    expect(p.period).toBe(true);
    expect(p.start.toISOString()).toBe("2027-01-21T07:00:00.000Z"); // MST
    expect(p.end.toISOString()).toBe("2027-02-21T07:00:00.000Z");
  });

  it("follows daylight time and crosses the year", () => {
    expect(periodRange("2027-03-05").end.toISOString()).toBe("2027-04-05T06:00:00.000Z"); // MDT
    expect(periodRange("2026-12-15").end.toISOString()).toBe("2027-01-15T07:00:00.000Z");
  });

  it("ends on the next month's last day when that month is shorter", () => {
    expect(periodRange("2027-01-31").end.toISOString()).toBe("2027-02-28T07:00:00.000Z");
    expect(periodRange("2028-01-30").end.toISOString()).toBe("2028-02-29T07:00:00.000Z"); // leap year
  });

  it("refuses anything that is not a real day or a zone", () => {
    for (const bad of ["2027-01", "2027-02-30", "2027-13-01", "21-01-2027", "", null])
      expect(() => periodRange(bad)).toThrow(/--date/);
    expect(() => periodRange("2027-01-21", "Mars/Olympus")).toThrow(/--tz/);
  });

  it("counts the sites open when the billing period began", () => {
    const p = periodRange("2027-01-21");
    const row = (code: string, created_at: string, closed_at: string | null = null) => ({ code, name: code, created_at, closed_at });
    const c = countSites(
      [
        row("OPEN", "2026-12-01 12:00:00"),
        row("NEWW", "2027-01-25 12:00:00"), // added during the period
        row("CLBF", "2026-12-01 12:00:00", "2027-01-10 12:00:00"), // closed before it
        row("EDGE", "2027-01-21 06:59:00"), // added 11:59 pm on the 20th, Mountain time
      ],
      p,
    );
    expect(c.active.map((s) => s.code)).toEqual(["OPEN", "EDGE"]);
    expect(c.closed.map((s) => s.code)).toEqual(["CLBF"]);
    expect(c.later.map((s) => s.code)).toEqual(["NEWW"]);
    const lines = copyReport("acme", c, { end: p.end, period: true });
    expect(lines.at(-1)).toContain("after the period began: billed from the first billing day it is open on");
    const snap = snapshotOf("acme", c, { month: p.month, rule: RULE_PERIOD, takenAt: new Date("2027-01-21T15:00:00Z") });
    expect(snap).toMatchObject({ month: "2027-01-21", rule: "open when the billing period began", activeSites: 2, amount: 30 });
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

  it("counts the sites open when the month began", () => {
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
    expect(codes(c.active)).toEqual(["OPEN", "CLMO", "CLAF"]);
    expect(codes(c.closed)).toEqual(["CLBF"]);
    // Added during the month: on next month's bill if still open then.
    expect(codes(c.later)).toEqual(["NEWW", "LATE"]);
  });

  it("uses the zone's midnight for the edges", () => {
    // Nov 30, 11:30 PM Mountain = Dec 1, 06:30 UTC: closed before December began.
    expect(codes(countSites([row("EDGE", "2026-10-01 12:00:00", "2026-12-01 06:30:00")], dec).closed)).toEqual(["EDGE"]);
    // Dec 1, 12:30 AM Mountain = 07:30 UTC: open when December began, so it counts.
    expect(codes(countSites([row("EDGE", "2026-10-01 12:00:00", "2026-12-01 07:30:00")], dec).active)).toEqual(["EDGE"]);
    // Created Nov 30, 11:30 PM Mountain = Dec 1, 06:30 UTC: open when December began.
    expect(codes(countSites([row("EDGE", "2026-12-01 06:30:00")], dec).active)).toEqual(["EDGE"]);
    // Created Dec 1, 12:30 AM Mountain: after December began, so it waits for January.
    expect(codes(countSites([row("EDGE", "2026-12-01 07:30:00")], dec).later)).toEqual(["EDGE"]);
  });

  it("counts a site whose dates cannot be read rather than dropping it", () => {
    expect(codes(countSites([{ code: "ODD1", name: "x", created_at: "garbage", closed_at: null }], dec).active)).toEqual(["ODD1"]);
  });
});

describe("countSites from the history of closing and reopening", () => {
  // Added in January; closed Sep 5; reopened Dec 3; closed again Dec 20.
  const site: { code: string; name: string; created_at: string; closed_at: string | null } = { code: "DEMO", name: "Demo", created_at: "2026-01-10 12:00:00", closed_at: "2026-12-20 18:00:00" };
  const history = [
    { site_code: "DEMO", kind: "created", at: "2026-01-10 12:00:00" },
    { site_code: "DEMO", kind: "closed", at: "2026-09-05 18:00:00" },
    { site_code: "DEMO", kind: "reopened", at: "2026-12-03 18:00:00" },
    { site_code: "DEMO", kind: "closed", at: "2026-12-20 18:00:00" },
  ];
  const billed = (month: string, events: typeof history | null = history, row = site) =>
    countSites([row], monthRange(month), events).active.length === 1;

  it("bills the months it was open on the 1st", () => {
    expect(billed("2026-08")).toBe(true);
    expect(billed("2026-09")).toBe(true); // open on Sep 1, closed Sep 5
    expect(billed("2026-10")).toBe(false);
    expect(billed("2026-11")).toBe(false);
    // Reopened Dec 3 and closed again Dec 20: never open on a 1st, so never billed for it.
    expect(billed("2026-12")).toBe(false);
    expect(billed("2027-01")).toBe(false);
    expect(countSites([site], monthRange("2025-12"), history).later).toHaveLength(1);
  });

  it("gives the same answer for a past month while the site is open again", () => {
    // As the database stood on Dec 10: reopened, so closed_at is empty.
    const open = { ...site, closed_at: null };
    const sofar = history.slice(0, 3);
    expect(billed("2026-10", sofar, open)).toBe(false);
    expect(billed("2026-11", sofar, open)).toBe(false);
    expect(billed("2026-09", sofar, open)).toBe(true);
    expect(billed("2026-12", sofar, open)).toBe(false); // reopened Dec 3
    expect(billed("2027-01", sofar, open)).toBe(true);
    // Without the history (a copy on older code) the closure is forgotten: the old behavior.
    expect(billed("2026-10", null, open)).toBe(true);
  });

  it("says in the report when a closed site was opened again", () => {
    const sep = monthRange("2026-09");
    expect(copyReport("acme", countSites([site], sep, history), { end: sep.end })[1]).toBe(
      "    active  DEMO  Demo  (added 2026-01-10, closed 2026-09-05: reopened 2026-12-03)",
    );
    const oct = monthRange("2026-10");
    expect(copyReport("acme", countSites([site], oct, history), { end: oct.end })).toEqual([
      "acme: 0 active sites = $0.00",
      "    closed  DEMO  Demo  (closed since 2026-09-05, not counted; reopened 2026-12-03)",
    ]);
    const dec = monthRange("2026-12");
    expect(copyReport("acme", countSites([site], dec, history), { end: dec.end })[1]).toBe(
      "    closed  DEMO  Demo  (closed since 2026-09-05, not counted; reopened 2026-12-03)",
    );
  });

  it("keeps the month edges of the simple rule", () => {
    const dec = monthRange("2026-12");
    const one = (closed: string) =>
      countSites([{ code: "EDGE", name: "", created_at: "2026-10-01 12:00:00", closed_at: closed }], dec, [
        { site_code: "EDGE", kind: "created", at: "2026-10-01 12:00:00" },
        { site_code: "EDGE", kind: "closed", at: closed },
      ]);
    expect(one("2026-12-01 06:30:00").closed).toHaveLength(1); // Nov 30, 11:30 PM Mountain
    expect(one("2026-12-01 07:30:00").active).toHaveLength(1); // Dec 1, 12:30 AM Mountain
  });

  it("counts a site that has no history rows from its created_at, and ignores a repeated event", () => {
    const dec = monthRange("2026-12");
    const row = { code: "HAND", name: "", created_at: "2026-10-01 12:00:00", closed_at: null };
    expect(countSites([row], dec, []).active).toHaveLength(1);
    expect(countSites([{ ...row, created_at: "2027-02-01 12:00:00" }], dec, []).later).toHaveLength(1);
    const twice = [
      { site_code: "HAND", kind: "closed", at: "2026-10-05 12:00:00" },
      { site_code: "HAND", kind: "closed", at: "2026-10-05 12:00:00" },
      { site_code: "HAND", kind: "reopened", at: "2026-12-10 12:00:00" },
    ];
    expect(countSites([row], monthRange("2026-11"), twice).closed).toHaveLength(1);
    expect(countSites([row], dec, twice).closed).toHaveLength(1); // reopened Dec 10
    expect(countSites([row], monthRange("2027-01"), twice).active).toHaveLength(1);
  });
});

describe("snapshots of a month's count", () => {
  const nov = monthRange("2026-11");
  const rows = [
    { code: "AAAA", name: "First", created_at: "2026-10-01 12:00:00", closed_at: null },
    { code: "BBBB", name: "Second", created_at: "2026-10-01 12:00:00", closed_at: null },
  ];
  const events = [
    { site_code: "AAAA", kind: "created", at: "2026-10-01 12:00:00" },
    { site_code: "BBBB", kind: "created", at: "2026-10-01 12:00:00" },
    { site_code: "BBBB", kind: "closed", at: "2026-10-20 12:00:00" },
  ];
  const snap = (ev: typeof events | null, pricing = { first: 25, extra: 5 }) =>
    snapshotOf("acme", countSites(rows, nov, ev), { month: "2026-11", pricing, takenAt: new Date("2026-12-01T15:00:00Z"), history: Boolean(ev) });

  it("holds the month, the sites and the amount", () => {
    expect(snap(events)).toMatchObject({
      copy: "acme",
      month: "2026-11",
      timeZone: "America/Denver",
      rule: "open when the month began",
      firstSite: 25,
      eachAdditional: 5,
      takenAt: "2026-12-01T15:00:00.000Z",
      fromHistory: true,
      activeSites: 1,
      amount: 25,
      active: [{ code: "AAAA", name: "First", added: "2026-10-01T12:00:00.000Z", closed: null }],
      closed: [{ code: "BBBB", closed: "2026-10-20T12:00:00.000Z" }],
      later: [],
    });
  });

  it("is written once; a second run compares and never replaces it", () => {
    const dir = mkdtempSync(join(tmpdir(), "siteflyte-snap-"));
    try {
      const out = join(dir, "billing"); // made if it is not there
      const first = keepSnapshot(out, snap(events));
      expect(first.written).toBe(true);
      expect(first.file).toBe(join(out, "sites-acme-2026-11.json"));
      const onFile = readFileSync(first.file, "utf8");
      expect(JSON.parse(onFile).activeSites).toBe(1);

      const again = keepSnapshot(out, snap(events));
      expect(again).toMatchObject({ written: false, same: true, lines: [] });

      // The count now differs (here: the history is gone, so BBBB counts again).
      const changed = keepSnapshot(out, snap(null));
      expect(changed).toMatchObject({ written: false, same: false, lines: ["BBBB is counted now and was not in the snapshot"] });
      expect(readFileSync(first.file, "utf8")).toBe(onFile);

      writeFileSync(first.file, "not json");
      expect(keepSnapshot(out, snap(events))).toMatchObject({ written: false, same: false });
      expect(readFileSync(first.file, "utf8")).toBe("not json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names every difference", () => {
    const { same, lines } = compareSnapshots(snap(null, { first: 30, extra: 5 }), snap(events));
    expect(same).toBe(false);
    expect(lines).toEqual([
      "BBBB was in the snapshot and is not counted now",
      "the price was $30.00 for the first active site, $5.00 for each additional and is $25.00 for the first active site, $5.00 for each additional now",
    ]);
  });

  it("tells a snapshot made under the old rule and price apart", () => {
    const { rule: _r, firstSite: _f, eachAdditional: _e, ...old } = snap(events);
    const { lines } = compareSnapshots({ ...old, price: 25 }, snap(events));
    expect(lines).toEqual([
      'the rule was "open at any moment of the month" and is "open when the month began" now',
      "the price was $25.00 per active site and is $25.00 for the first active site, $5.00 for each additional now",
    ]);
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
      {},
    );
    expect(lines[0]).toBe("acme: 2 active sites = $30.00");
    expect(lines[1]).toContain("active  AAAA  First  (added 2026-10-01)");
    expect(lines[2]).toContain("closed 2026-12-15: last month it counts");
    expect(lines[3]).toContain("closed  CCCC  Third  (closed since 2026-11-02, not counted)");
  });

  it("does not call it the last month for a site closed after the month ended", () => {
    const nov = monthRange("2026-11");
    const rows = [{ code: "BBBB", name: "Second", created_at: "2026-10-01 12:00:00", closed_at: "2026-12-15 12:00:00" }];
    const lines = copyReport("acme", countSites(rows, nov), { end: nov.end });
    expect(lines[0]).toBe("acme: 1 active site = $25.00");
    expect(lines[1]).toBe("    active  BBBB  Second  (added 2026-10-01)");
  });
});

describe("amountOf", () => {
  it("is $25 for the first active site and $5 for each additional one", () => {
    expect(amountOf(0)).toBe(0);
    expect(amountOf(1)).toBe(25);
    expect(amountOf(4)).toBe(40);
    expect(amountOf(3, { first: 30, extra: 7.5 })).toBe(45);
  });
});

describe("addStorage", () => {
  const GB = 1e9;
  const range = monthRange("2026-12");
  const rows = [
    { code: "AAAA", name: "First", created_at: "2026-10-01 12:00:00", closed_at: null },
    { code: "BBBB", name: "Second", created_at: "2026-11-01 12:00:00", closed_at: null },
  ];
  const at = (bytes: number, code: string, computed_at = "2026-12-31 21:00:00") => ({ site_code: code, bytes, computed_at });
  const count = (usage: Parameters<typeof addStorage>[2], r: SiteRow[] = rows) => addStorage(countSites(r, range), r, usage);

  it("averages what a site stores over its life", () => {
    const { active } = count([at(30 * GB, "AAAA"), at(10 * GB, "BBBB")]);
    // Added Oct 1, counted Dec 31 at 91.375 days: 3.002 average months.
    expect(active[0].storage?.gbPerMonth).toBeCloseTo(9.99, 1);
    expect(active[1].storage?.gbPerMonth).toBeCloseTo(5.05, 1);
    expect(active.map((s) => s.over)).toEqual([false, false]);
  });

  it("marks an additional site over the limit, never the oldest one", () => {
    const { active } = count([at(300 * GB, "AAAA"), at(21 * GB, "BBBB")]);
    expect(active.map((s) => [s.code, s.over])).toEqual([["AAAA", false], ["BBBB", true]]);
    // Whatever order the sites come in.
    const turned = count([at(300 * GB, "AAAA"), at(21 * GB, "BBBB")], [...rows].reverse());
    expect(turned.active.map((s) => [s.code, s.over])).toEqual([["BBBB", true], ["AAAA", false]]);
    // With the older site gone, the other is the copy's first site.
    expect(count([at(300 * GB, "BBBB")], [rows[1]]).active[0].over).toBe(false);
  });

  it("is not over at exactly the limit, and counts a new site as a month old", () => {
    const young = [rows[0], { ...rows[1], created_at: "2026-11-30 12:00:00" }];
    const on = (bytes: number) => count([at(bytes, "bbbb", "2026-12-02 12:00:00")], young).active[1];
    expect(on(10 * GB).storage?.gbPerMonth).toBe(10);
    expect(on(10 * GB).over).toBe(false);
    expect(on(10.1 * GB).over).toBe(true);
  });

  it("says so when storage is not known", () => {
    for (const usage of [null, [], [at(50 * GB, "AAAA")]]) {
      const b = count(usage).active[1];
      expect(b.storage).toBeNull();
      expect(b.over).toBe(false);
    }
    expect(copyReport("acme", count([]), {})[1]).toContain("storage not counted");
  });

  it("starts over for a code used anew after its site was removed", () => {
    const anew = [rows[0], { ...rows[1], created_at: "2026-11-20 12:00:00" }];
    const events = [
      { site_code: "AAAA", kind: "created", at: "2026-10-01 12:00:00" },
      { site_code: "BBBB", kind: "created", at: "2026-02-01 12:00:00" },
      { site_code: "BBBB", kind: "removed", at: "2026-11-10 12:00:00" },
      { site_code: "BBBB", kind: "created", at: "2026-11-20 12:00:00" },
    ];
    const counted = addStorage(countSites(anew, range, events), anew, [at(12 * GB, "BBBB", "2026-12-05 12:00:00")]);
    expect(counted.active.find((s) => s.code === "BBBB")?.storage?.gbPerMonth).toBe(12);
    // It is the newer site now, so AAAA is the first one.
    expect(counted.active.map((s) => [s.code, s.over])).toEqual([["AAAA", false], ["BBBB", true]]);
  });

  it("never takes a site with no date for the oldest", () => {
    const undated = [{ code: "CCCC", name: "Undated", created_at: null, closed_at: null }, ...rows];
    const { active } = count([at(300 * GB, "AAAA")], undated);
    expect(active.map((s) => [s.code, s.over])).toEqual([["CCCC", false], ["AAAA", false], ["BBBB", false]]);
  });

  it("shows on the report and the snapshot, and leaves the amount alone", () => {
    const counted = count([at(1 * GB, "AAAA"), at(42 * GB, "BBBB")]);
    const lines = copyReport("acme", counted, {});
    expect(lines[0]).toBe("acme: 2 active sites = $30.00");
    expect(lines[2]).toContain("42.0 GB stored, 21.2 GB a month (counted 2026-12-31)");
    expect(lines[3]).toContain("OVER 10 GB a month");
    expect(lines[3]).toContain("$25.00");
    const snap = snapshotOf("acme", counted, { month: "2026-12" });
    expect(snap.amount).toBe(30);
    expect(snap.active[1]).toMatchObject({ over: true, storage: { bytes: 42 * GB, gbPerMonth: 21.17 } });
    // Storage grows all the time: it is not a difference between two counts.
    const later = snapshotOf("acme", count([at(1 * GB, "AAAA"), at(90 * GB, "BBBB")]), { month: "2026-12" });
    expect(compareSnapshots(snap, later).same).toBe(true);
  });
});

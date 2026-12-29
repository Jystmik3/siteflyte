// The site count for billing (scripts/copy-sites.mjs): the month's edges and who counts.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  addStorage,
  billingRange,
  compareSnapshots,
  copyReport,
  countSites,
  currentMonth,
  dbInstant,
  invoiceOf,
  keepSnapshot,
  monthInvoiceRange,
  monthRange,
  openSitesAt,
  RULE,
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

describe("billingRange (a client's own billing day)", () => {
  it("covers the period that ends on the billing day, Mountain time", () => {
    const p = billingRange("2027-02-21");
    expect(p).toMatchObject({ month: "2027-02-21", period: true, unsure: false });
    expect(p.start.toISOString()).toBe("2027-01-21T07:00:00.000Z"); // MST
    expect(p.end.toISOString()).toBe("2027-02-21T07:00:00.000Z");
  });

  it("follows daylight time and crosses the year", () => {
    expect(billingRange("2027-04-05").end.toISOString()).toBe("2027-04-05T06:00:00.000Z"); // MDT
    expect(billingRange("2027-04-05").start.toISOString()).toBe("2027-03-05T07:00:00.000Z"); // MST
    expect(billingRange("2027-01-15").start.toISOString()).toBe("2026-12-15T07:00:00.000Z");
  });

  it("leaves no gap and no overlap for a client billed on the 31st", () => {
    const days = ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"];
    const ranges = days.map((d) => billingRange(d, "America/Denver", "31"));
    for (let i = 1; i < ranges.length; i++) expect(ranges[i].start).toEqual(ranges[i - 1].end);
    // Without --day the last day of a short month is taken as it is, and the command says so.
    expect(billingRange("2027-02-28")).toMatchObject({ unsure: true, start: new Date("2027-01-28T07:00:00Z") });
    expect(ranges[1].unsure).toBe(false);
  });

  it("refuses anything that is not a real billing day or a zone", () => {
    for (const bad of ["2027-01", "2027-02-30", "2027-13-01", "21-01-2027", "", null])
      expect(() => billingRange(bad)).toThrow(/--date/);
    expect(() => billingRange("2027-01-21", "Mars/Olympus")).toThrow(/--tz/);
    expect(() => billingRange("2027-03-28", "America/Denver", "31")).toThrow(/not a billing day/);
    expect(() => billingRange("2027-01-21", "America/Denver", "x")).toThrow(/--day/);
  });
});

describe("monthInvoiceRange", () => {
  it("covers the month before the 1st it is for", () => {
    const jan = monthInvoiceRange("2027-01");
    expect(jan.month).toBe("2027-01");
    expect(jan.start).toEqual(monthRange("2026-12").start);
    expect(jan.end).toEqual(monthRange("2027-01").start);
    expect(() => monthInvoiceRange("2027-13")).toThrow("--month");
  });
});

describe("invoiceOf", () => {
  const e = (site_code: string, kind: string, at: string) => ({ site_code, kind, at });
  /** The invoice of a billing day for sites whose history is these events. */
  const invoice = (date: string, events: ReturnType<typeof e>[], kind: "" | "new" | "last" = "") => {
    const last = new Map<string, string>();
    for (const x of events) last.set(x.site_code, x.kind);
    const rows = [...last].filter(([, k]) => k !== "removed").map(([code]) => ({ code, name: code, created_at: events.find((x) => x.site_code === code)?.at }));
    const range = billingRange(date);
    return invoiceOf(countSites(rows, range, events), openSitesAt(rows, range.end, events), { kind });
  };
  const A = e("AAAA", "created", "2027-01-08 18:00:00"); // in the trial, which ends Jan 20

  it("bills the first site ahead and each additional one the month after", () => {
    const events = [A, e("BBBB", "created", "2027-01-25 18:00:00"), e("CCCC", "created", "2027-02-10 18:00:00")];
    expect(invoice("2027-01-21", events, "new")).toMatchObject({ ahead: 25, missed: 0, extras: 0, amount: 25 });
    expect(invoice("2027-02-21", events)).toMatchObject({ ahead: 25, missed: 0, additional: 2, extras: 10, amount: 35 });
  });

  it("bills an additional site that was open for one day", () => {
    const events = [A, e("BBBB", "created", "2027-02-01 18:00:00"), e("BBBB", "closed", "2027-02-02 18:00:00")];
    expect(invoice("2027-02-21", events).amount).toBe(30);
    expect(invoice("2027-03-21", events).amount).toBe(25); // closed for all of the next month
  });

  it("bills the first site when it is closed before each billing day and reopened after it", () => {
    const events = [
      A,
      e("AAAA", "closed", "2027-01-20 18:00:00"),
      e("AAAA", "reopened", "2027-02-01 18:00:00"),
      e("AAAA", "closed", "2027-02-02 18:00:00"),
    ];
    expect(invoice("2027-01-21", events, "new").amount).toBe(0);
    expect(invoice("2027-02-21", events)).toMatchObject({ ahead: 0, missed: 25, extras: 0, amount: 25 });
    expect(invoice("2027-03-21", events).amount).toBe(0);
  });

  it("bills the missed first site and the month ahead together when a site stays open", () => {
    const events = [A, e("AAAA", "closed", "2027-01-20 18:00:00"), e("AAAA", "reopened", "2027-02-01 18:00:00")];
    expect(invoice("2027-02-21", events)).toMatchObject({ ahead: 25, missed: 25, extras: 0, amount: 50 });
    expect(invoice("2027-03-21", events)).toMatchObject({ ahead: 25, missed: 0, amount: 25 });
  });

  it("does not bill sites that were open only in the trial", () => {
    const events = [A, e("BBBB", "created", "2027-01-09 18:00:00"), e("BBBB", "closed", "2027-01-20 18:00:00")];
    expect(invoice("2027-01-21", events, "new").amount).toBe(25);
    expect(invoice("2027-02-21", events).amount).toBe(25);
  });

  it("bills a site that was added and removed between two billing days", () => {
    const events = [A, e("BBBB", "created", "2027-02-01 18:00:00"), e("BBBB", "removed", "2027-02-01 19:00:00")];
    expect(invoice("2027-02-21", events)).toMatchObject({ additional: 1, amount: 30 });
  });

  it("bills each site that used the same code", () => {
    const events = [
      A,
      e("BBBB", "created", "2027-01-22 18:00:00"),
      e("BBBB", "removed", "2027-01-30 18:00:00"),
      e("BBBB", "created", "2027-01-31 18:00:00"),
      e("BBBB", "removed", "2027-02-09 18:00:00"),
      e("BBBB", "created", "2027-02-10 18:00:00"),
    ];
    expect(invoice("2027-02-21", events)).toMatchObject({ additional: 3, amount: 40 });
    expect(invoice("2027-03-21", events)).toMatchObject({ additional: 1, amount: 30 });
  });

  it("has no month ahead for a client who is leaving", () => {
    const events = [A, e("BBBB", "created", "2027-02-01 18:00:00")];
    expect(invoice("2027-02-21", events, "last")).toMatchObject({ ahead: 0, extras: 5, amount: 5 });
  });

  it("takes other prices", () => {
    const active = ["AAAA", "BBBB", "CCCC"].map((code) => ({ code, name: "", created: null, closedAt: null, openAtStart: true }));
    expect(invoiceOf({ active, closed: [], later: [] }, ["AAAA"], { pricing: { first: 30, extra: 7.5 } }).amount).toBe(45);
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

  it("counts the sites open at any time in the month", () => {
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
    expect(c.active.map((s) => s.openAtStart)).toEqual([true, false, true, true]);
  });

  it("uses the zone's midnight for the edges", () => {
    // Nov 30, 11:30 PM Mountain = Dec 1, 06:30 UTC: closed before December began.
    expect(codes(countSites([row("EDGE", "2026-10-01 12:00:00", "2026-12-01 06:30:00")], dec).closed)).toEqual(["EDGE"]);
    // Dec 1, 12:30 AM Mountain = 07:30 UTC: open when December began, so it counts.
    expect(codes(countSites([row("EDGE", "2026-10-01 12:00:00", "2026-12-01 07:30:00")], dec).active)).toEqual(["EDGE"]);
    // Created Dec 31, 11:30 PM Mountain = Jan 1, 06:30 UTC: still in December.
    expect(codes(countSites([row("EDGE", "2027-01-01 06:30:00")], dec).active)).toEqual(["EDGE"]);
    // Created Jan 1, 12:30 AM Mountain: after December.
    expect(codes(countSites([row("EDGE", "2027-01-01 07:30:00")], dec).later)).toEqual(["EDGE"]);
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

  it("counts every month it was open in", () => {
    expect(billed("2026-08")).toBe(true);
    expect(billed("2026-09")).toBe(true); // open on Sep 1, closed Sep 5
    expect(billed("2026-10")).toBe(false);
    expect(billed("2026-11")).toBe(false);
    expect(billed("2026-12")).toBe(true); // reopened Dec 3, closed again Dec 20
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
    expect(billed("2026-12", sofar, open)).toBe(true); // reopened Dec 3
    expect(billed("2027-01", sofar, open)).toBe(true);
    // Without the history (a copy on older code) the closure is forgotten: the old behavior.
    expect(billed("2026-10", null, open)).toBe(true);
  });

  it("says in the report when a closed site was opened again", () => {
    const line = (month: string) => {
      const range = monthRange(month);
      const counted = countSites([site], range, history);
      return copyReport("acme", counted, invoiceOf(counted, openSitesAt([site], range.end, history)), { range }).at(-1);
    };
    expect(line("2026-09")).toBe("    active  DEMO  Demo  (added 2026-01-10, closed 2026-09-05, reopened 2026-12-03; open 5 days of 30)");
    expect(line("2026-10")).toBe("    closed  DEMO  Demo  (closed since 2026-09-05, not counted; reopened 2026-12-03)");
    expect(line("2026-12")).toBe("    active  DEMO  Demo  (added 2026-01-10, opened again 2026-12-03, closed 2026-12-20; open 17 days of 31)");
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
    expect(countSites([row], dec, twice).active).toHaveLength(1); // reopened Dec 10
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
    snapshotOf("acme", countSites(rows, nov, ev), invoiceOf(countSites(rows, nov, ev), openSitesAt(rows, nov.end, ev), { pricing }), { month: "2026-12", range: nov, pricing, takenAt: new Date("2026-12-01T15:00:00Z"), history: Boolean(ev) });

  it("holds the month, the sites and the amount", () => {
    expect(snap(events)).toMatchObject({
      copy: "acme",
      month: "2026-12",
      timeZone: "America/Denver",
      rule: RULE,
      invoice: "regular",
      countedFrom: nov.start.toISOString(),
      countedTo: nov.end.toISOString(),
      openOnBillingDay: ["AAAA"],
      monthAhead: 25,
      missedFirstSite: 0,
      additionalSites: 0,
      additionalAmount: 0,
      firstSite: 25,
      eachAdditional: 5,
      takenAt: "2026-12-01T15:00:00.000Z",
      fromHistory: true,
      activeSites: 1,
      amount: 25,
      active: [{ code: "AAAA", name: "First", added: "2026-10-01T12:00:00.000Z", closed: null, opened: null }],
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
      expect(first.file).toBe(join(out, "sites-acme-2026-12.json"));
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
      "the month ahead was $30.00 and is $25.00 now",
    ]);
  });

  it("tells a snapshot made under the old rule and price apart", () => {
    const { rule: _r, firstSite: _f, eachAdditional: _e, invoice: _i, monthAhead: _m, missedFirstSite: _s, ...old } = snap(events);
    const { lines } = compareSnapshots({ ...old, price: 25 }, snap(events));
    expect(lines).toEqual([
      `the rule was "open at any moment of the month" and is "${RULE}" now`,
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
  const range = monthRange("2026-12");
  const rows = [
    { code: "AAAA", name: "First", created_at: "2026-10-01 12:00:00", closed_at: null },
    { code: "BBBB", name: "Second", created_at: "2026-12-14 12:00:00", closed_at: "2026-12-15 12:00:00" },
    { code: "CCCC", name: "Third", created_at: "2026-10-01 12:00:00", closed_at: "2026-11-02 12:00:00" },
    { code: "DDDD", name: "Fourth", created_at: "2027-01-05 12:00:00", closed_at: null },
  ];
  const report = (r: typeof rows, kind: "" | "new" | "last" = "") => {
    const counted = countSites(r, range);
    return copyReport("acme", counted, invoiceOf(counted, openSitesAt(r, range.end), { kind }), { range });
  };

  it("gives the amount, what it is made of, and each site with its dates in the zone", () => {
    expect(report(rows)).toEqual([
      "acme: $30.00",
      "    $25.00  the month ahead, from 2027-01-01: 1 site open (AAAA)",
      "    $5.00  additional sites from 2026-12-01 to 2027-01-01: 2 sites open at some time, 1 after the first",
      "    active  AAAA  First  (added 2026-10-01)",
      "    active  BBBB  Second  (added 2026-12-14, closed 2026-12-15; open 1 day of 31)",
      "    closed  CCCC  Third  (closed since 2026-11-02, not counted)",
      "    later   DDDD  Fourth  (added 2027-01-05: on the next invoice)",
    ]);
  });

  it("names a first site that was not billed ahead", () => {
    const lines = report([rows[1]]);
    expect(lines[0]).toBe("acme: $25.00");
    expect(lines[1]).toContain("$0.00  the month ahead, from 2027-01-01: no site is open");
    expect(lines[2]).toBe("    $25.00  the first site from 2026-12-01 to 2027-01-01: none was open on 2026-12-01, so it was not billed ahead");
  });

  it("counts nothing before a first invoice, and nothing ahead on a last one", () => {
    const first = report(rows, "new");
    expect(first[0]).toBe("acme: $25.00");
    expect(first).toHaveLength(3);
    expect(first[2]).toContain("the trial");
    const last = report(rows, "last");
    expect(last[0]).toBe("acme: $5.00");
    expect(last.join()).not.toContain("the month ahead");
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

  const inv = (c: ReturnType<typeof count>) => invoiceOf(c, ["AAAA", "BBBB"]);
  const report = (c: ReturnType<typeof count>) => copyReport("acme", c, inv(c), { range }).join("\n");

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
    expect(report(count([]))).toContain("storage not counted");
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

  it("does not give a removed site the storage of the site that has its code now", () => {
    const anew = [rows[0], { ...rows[1], created_at: "2026-12-20 12:00:00" }];
    const events = [
      { site_code: "AAAA", kind: "created", at: "2026-10-01 12:00:00" },
      { site_code: "BBBB", kind: "created", at: "2026-11-01 12:00:00" },
      { site_code: "BBBB", kind: "removed", at: "2026-12-10 12:00:00" },
      { site_code: "BBBB", kind: "created", at: "2026-12-20 12:00:00" },
    ];
    const { active } = addStorage(countSites(anew, range, events), anew, [at(12 * GB, "BBBB")]);
    expect(active.map((s) => [s.code, s.name, s.over])).toEqual([["AAAA", "First", false], ["BBBB", "Second", true], ["BBBB", "(removed site)", false]]);
    expect(active[2].storage).toBeNull();
  });

  it("never takes a site with no date for the oldest", () => {
    const undated = [{ code: "CCCC", name: "Undated", created_at: null, closed_at: null }, ...rows];
    const { active } = count([at(300 * GB, "AAAA")], undated);
    expect(active.map((s) => [s.code, s.over])).toEqual([["CCCC", false], ["AAAA", false], ["BBBB", false]]);
  });

  it("shows on the report and the snapshot, and leaves the amount alone", () => {
    const counted = count([at(1 * GB, "AAAA"), at(42 * GB, "BBBB")]);
    const lines = report(counted).split("\n");
    expect(lines[0]).toBe("acme: $30.00");
    expect(lines[4]).toContain("42.0 GB stored, 21.2 GB a month (counted 2026-12-31)");
    expect(lines[5]).toContain("OVER 10 GB a month");
    expect(lines[5]).toContain("$25.00");
    const snap = snapshotOf("acme", counted, inv(counted), { month: "2027-01" });
    expect(snap.amount).toBe(30);
    expect(snap.active[1]).toMatchObject({ over: true, storage: { bytes: 42 * GB, gbPerMonth: 21.17 } });
    // Storage grows all the time: it is not a difference between two counts.
    const grown = count([at(1 * GB, "AAAA"), at(90 * GB, "BBBB")]);
    const later = snapshotOf("acme", grown, inv(grown), { month: "2027-01" });
    expect(compareSnapshots(snap, later).same).toBe(true);
  });
});

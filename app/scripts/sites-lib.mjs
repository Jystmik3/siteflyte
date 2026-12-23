// The site count for billing (scripts/copy-sites.mjs): the parts that only work on text and
// dates, so they can be tested.
//
// The rule (Michael, 2026-12-16): a month is billed at its start, for the sites open at that
// moment. A site is ACTIVE in a month if it was open when the month began (midnight on the
// 1st, in the chosen time zone). A site added during the month is first billed the month
// after, if it is still open then; a site closed during the month was billed for it and is not
// billed the month after.
//
// The price is $25 for a copy's first active site and $5 for each additional one: see amountOf.
//
// Which moments a site was open comes from its history (the site_events table: added, closed,
// reopened, removed), not from its closed_at, which only says how it stands today. So a site closed in
// September and reopened in December is not counted for October or November, whenever the
// count is run. A removed site has no row left, only its history: it still counts for the
// months it was open at the start of.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** How far the zone is ahead of UTC at that instant, in ms (negative west of Greenwich). */
function zoneOffsetMs(at, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const n = (type) => Number(parts.find((p) => p.type === type).value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant of midnight starting that day in the zone. */
function dayStart(year, month, day, timeZone) {
  const guess = Date.UTC(year, month - 1, day);
  let at = guess - zoneOffsetMs(new Date(guess), timeZone);
  at = guess - zoneOffsetMs(new Date(at), timeZone);
  return new Date(at);
}

/** The instant of midnight starting the 1st of that month in the zone. */
const monthStart = (year, month, timeZone) => dayStart(year, month, 1, timeZone);

/** How many days that month has. */
const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** "2026-12" → { month, start, end } (end is the start of the next month). Throws on anything else. */
export function monthRange(month, timeZone = "America/Denver") {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month ?? ""));
  if (!m) throw new Error("--month must look like 2026-12");
  const y = Number(m[1]);
  const mo = Number(m[2]);
  try {
    return {
      month: m[0],
      start: monthStart(y, mo, timeZone),
      end: mo === 12 ? monthStart(y + 1, 1, timeZone) : monthStart(y, mo + 1, timeZone),
    };
  } catch {
    throw new Error(`--tz: "${timeZone}" is not a time zone name (for example America/Denver)`);
  }
}

/**
 * A client's billing period (Michael, 2026-12-18: billing starts the day after the trial ends,
 * no partial months, so each client has their own billing day). "2027-01-21" → { month, start,
 * end, period: true }: from midnight starting that day to midnight starting the same day a month
 * later. A billing day past the end of the next month (the 31st, say) ends on that month's last
 * day. `month` holds the date, so snapshots are kept per period. Throws on anything else.
 */
export function periodRange(date, timeZone = "America/Denver") {
  const m = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(String(date ?? ""));
  if (!m || Number(m[3]) > daysIn(Number(m[1]), Number(m[2])))
    throw new Error("--date must be a real day, for example 2027-01-21");
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const [ny, nm] = mo === 12 ? [y + 1, 1] : [y, mo + 1];
  try {
    return {
      month: m[0],
      start: dayStart(y, mo, d, timeZone),
      end: dayStart(ny, nm, Math.min(d, daysIn(ny, nm)), timeZone),
      period: true,
    };
  } catch {
    throw new Error(`--tz: "${timeZone}" is not a time zone name (for example America/Denver)`);
  }
}

/** The month it is now in the zone: "2026-12". */
export function currentMonth(now = new Date(), timeZone = "America/Denver") {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(now);
  return `${parts.find((p) => p.type === "year").value}-${parts.find((p) => p.type === "month").value}`;
}

/** A database time (UTC, "2026-12-10 23:05:00") as an instant; null for none or unreadable. */
export function dbInstant(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const s = text.trim();
  const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * When a site was open, from its history: a list of [from, to) with to = null while still open.
 * events: that site's { kind, at } rows. A site with no "created" event (added by hand, or by
 * code older than the history) starts at its created_at.
 */
export function openSpans(row, events) {
  const list = (events ?? [])
    .map((e, i) => ({ kind: String(e.kind), at: dbInstant(e.at), i }))
    .filter((e) => e.at)
    .sort((x, y) => x.at - y.at || x.i - y.i);
  const created = list.find((e) => e.kind === "created")?.at ?? dbInstant(row.created_at);
  const spans = [];
  let from = created ?? new Date(0);
  for (const e of list) {
    if ((e.kind === "closed" || e.kind === "removed") && from) {
      spans.push([from, e.at]);
      from = null;
    } else if ((e.kind === "reopened" || e.kind === "created") && !from) from = e.at; // "created" again: the code was used anew after its site was removed
  }
  if (from) spans.push([from, null]);
  return { created, spans };
}

/**
 * Sorts a copy's sites for one month. rows: { code, name, created_at, closed_at }.
 *   active   open when the month began (billable)
 *   closed   added before the month began, but closed at that moment
 *   later    added after the month began (on a later month's bill)
 *
 * events: the copy's site_events rows { site_code, kind, at }, in order. With them a month is
 * counted from the history of closing and reopening, so the answer for a past month never
 * changes. Without them (null: a copy on older code that has no such table) it falls back to
 * each site's created_at and closed_at, which forget an earlier closure once a site is reopened.
 *
 * A site in events with no row was removed. It is named "(removed site)", and once it was gone
 * when the month began it is left out altogether.
 *
 * On each site, closedAt is when it was last closed: for an active site, as of the end of the
 * month (null if it was open then); for a closed one, before the month began. reopenedAt is
 * when it was opened again after that, if it has been.
 */
export function countSites(rows, range, events = null) {
  const out = { active: [], closed: [], later: [] };
  if (!events) {
    for (const r of rows) {
      const created = dbInstant(r.created_at);
      const closedAt = dbInstant(r.closed_at);
      const site = { code: String(r.code), name: String(r.name ?? ""), created, closedAt };
      if (created && created > range.start) out.later.push(site);
      else if (closedAt && closedAt <= range.start) out.closed.push(site);
      else out.active.push(site);
    }
    return out;
  }
  const bySite = new Map();
  for (const e of events) {
    const key = String(e.site_code).toUpperCase();
    if (!bySite.has(key)) bySite.set(key, []);
    bySite.get(key).push(e);
  }
  const known = new Set(rows.map((r) => String(r.code).toUpperCase()));
  const removed = [];
  for (const [code, list] of bySite) {
    const at = known.has(code) ? null : dbInstant(list.findLast((e) => e.kind === "removed")?.at);
    if (at && at > range.start) removed.push({ code, name: "(removed site)", created_at: null });
  }
  for (const r of [...rows, ...removed]) {
    const { created, spans } = openSpans(r, bySite.get(String(r.code).toUpperCase()));
    const name = String(r.name ?? "");
    if (created && created > range.start) {
      out.later.push({ code: String(r.code), name, created, closedAt: null, reopenedAt: null });
      continue;
    }
    if (spans.some(([from, to]) => from <= range.start && (!to || to > range.start))) {
      // Closed during the month (or later): the last close by the month's end, and whether
      // it was opened again after it.
      const sofar = spans.filter(([from]) => from < range.end);
      const last = sofar.at(-1);
      const closedAt = last && last[1] && last[1] < range.end ? last[1] : null;
      const reopenedAt = (closedAt && spans[sofar.length]?.[0]) || null;
      out.active.push({ code: String(r.code), name, created, closedAt, reopenedAt });
    } else {
      // Closed when the month began: its last close before then, and when it reopened, if it did.
      const before = spans.filter(([, to]) => to && to <= range.start);
      const i = before.length - 1;
      const closedAt = i >= 0 ? before[i][1] : null;
      const reopenedAt = i >= 0 ? (spans[spans.indexOf(before[i]) + 1]?.[0] ?? null) : null;
      out.closed.push({ code: String(r.code), name, created, closedAt, reopenedAt });
    }
  }
  return out;
}

/** The counting rule, as snapshots record it. */
export const RULE = "open when the month began";

/** The rule for a client's own billing period (`--date`). */
export const RULE_PERIOD = "open when the billing period began";

/** The default price: $25 for a copy's first active site, $5 for each additional one. */
export const PRICING = Object.freeze({ first: 25, extra: 5 });

/** What a copy owes for `n` active sites: the first at `first` dollars, each other at `extra`. */
export function amountOf(n, { first, extra } = PRICING) {
  return n > 0 ? Number((first + (n - 1) * extra).toFixed(2)) : 0;
}

/** The price in words: "$25.00 for the first active site, $5.00 for each additional". */
export function pricingText({ first, extra } = PRICING) {
  return `$${Number(first).toFixed(2)} for the first active site, $${Number(extra).toFixed(2)} for each additional`;
}

/**
 * The most new data a month, in GB (1 GB = 1,000,000,000 bytes), that the additional-site price
 * covers, averaged over the life of the site (Michael, 2026-12-18). A site that regularly runs
 * over is billed at the first-site price instead, after talking with the client.
 */
export const GB_PER_MONTH = 10;

/** An average month, for "a month, over the life of the site". */
const MONTH_MS = (365.25 / 12) * 86_400_000;

/**
 * Adds to every counted site what it stores: { bytes, countedAt, gbPerMonth }, or null when that
 * is not known (never counted yet, or the site was removed).
 *
 * usage: the copy's usage_cache rows { site_code, bytes, computed_at }, which the app recounts
 * daily. It is what the site stored when last counted, not at the start of a past month.
 * gbPerMonth is that divided by the site's age in months at the count, a site younger than a
 * month counting as one month old. The age runs from the site's own created_at, not from its
 * history: a code used anew after its site was removed starts over.
 *
 * On each active site, `over` is true when it is an additional site (not the copy's oldest
 * active one, which has no limit) above GB_PER_MONTH. Nothing here changes the amount:
 * moving a site to the higher price follows a talk with the client.
 */
export function addStorage(counted, rows, usage) {
  const createdAt = new Map(rows.map((r) => [String(r.code).toUpperCase(), dbInstant(r.created_at)]));
  const stored = new Map((usage ?? []).map((u) => [String(u.site_code).toUpperCase(), u]));
  const withStorage = (s) => {
    const code = s.code.toUpperCase();
    const u = stored.get(code);
    const countedAt = dbInstant(u?.computed_at);
    const from = createdAt.get(code);
    if (!countedAt || !from) return { ...s, storage: null };
    const bytes = Number(u.bytes);
    if (!Number.isFinite(bytes) || bytes < 0 || u.bytes === null) return { ...s, storage: null };
    const months = Math.max(1, (countedAt - from) / MONTH_MS);
    return { ...s, storage: { bytes, countedAt, gbPerMonth: bytes / 1e9 / months } };
  };
  // The same date as the age above (a removed site has only its history); no date at all: newest.
  const born = (s) => createdAt.get(s.code.toUpperCase()) ?? s.created ?? Infinity;
  const oldest = counted.active.reduce((a, s) => (!a || born(s) < born(a) ? s : a), null);
  return {
    active: counted.active.map((s) => {
      const site = withStorage(s);
      return { ...site, over: s !== oldest && (site.storage?.gbPerMonth ?? 0) > GB_PER_MONTH };
    }),
    closed: counted.closed.map(withStorage),
    later: counted.later.map(withStorage),
  };
}

/** The record of one copy's count for one month, as `--snapshot` writes it. */
export function snapshotOf(name, counted, { month, timeZone = "America/Denver", pricing = PRICING, takenAt = new Date(), history = true, rule = RULE }) {
  const iso = (d) => (d ? d.toISOString() : null);
  const site = (s) => ({
    code: s.code,
    name: s.name,
    added: iso(s.created),
    closed: iso(s.closedAt),
    // Only when storage was read (addStorage); null when this site's is not known.
    ...(s.storage === undefined
      ? {}
      : {
          storage: s.storage && {
            bytes: s.storage.bytes,
            countedAt: iso(s.storage.countedAt),
            gbPerMonth: Number(s.storage.gbPerMonth.toFixed(2)),
          },
        }),
    ...(s.over ? { over: true } : {}),
  });
  return {
    copy: name,
    month,
    timeZone,
    rule,
    firstSite: pricing.first,
    eachAdditional: pricing.extra,
    takenAt: takenAt.toISOString(),
    // false: the copy had no history table, so this count came from closed_at alone.
    fromHistory: history,
    activeSites: counted.active.length,
    amount: amountOf(counted.active.length, pricing),
    active: counted.active.map(site),
    closed: counted.closed.map(site),
    later: counted.later.map(site),
  };
}

/** Where a snapshot goes inside the folder the operator named. */
export function snapshotFile(name, month) {
  return `sites-${name}-${month}.json`;
}

/** A snapshot's price in words; a snapshot from before 2026-12-16 had one price per site. */
function snapshotPricing(snap) {
  if (snap?.firstSite !== undefined) return pricingText({ first: snap.firstSite, extra: snap.eachAdditional });
  return `$${Number(snap?.price).toFixed(2)} per active site`;
}

/**
 * Compares a snapshot on file with the count made now. `same` is true when the same sites are
 * active under the same rule and price; `lines` say what changed, one per difference.
 */
export function compareSnapshots(before, now) {
  const codes = (snap) => new Set((snap?.active ?? []).map((s) => String(s.code)));
  const was = codes(before);
  const is = codes(now);
  const lines = [];
  for (const c of is) if (!was.has(c)) lines.push(`${c} is counted now and was not in the snapshot`);
  for (const c of was) if (!is.has(c)) lines.push(`${c} was in the snapshot and is not counted now`);
  const rule = (snap) => snap?.rule ?? "open at any moment of the month";
  if (rule(before) !== rule(now)) lines.push(`the rule was "${rule(before)}" and is "${rule(now)}" now`);
  if (snapshotPricing(before) !== snapshotPricing(now))
    lines.push(`the price was ${snapshotPricing(before)} and is ${snapshotPricing(now)} now`);
  if (before?.timeZone !== now.timeZone) lines.push(`the time zone was ${before?.timeZone} and is ${now.timeZone} now`);
  return { same: lines.length === 0, lines };
}

/**
 * Keeps a month's count on file in `dir`. The first snapshot of a copy and month is written;
 * after that the file is never replaced: the answer says how today's count compares with it.
 *   { file, written: true }
 *   { file, written: false, before, same, lines }
 */
export function keepSnapshot(dir, snap) {
  const file = join(dir, snapshotFile(snap.copy, snap.month));
  if (existsSync(file)) {
    let before = null;
    try {
      before = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return { file, written: false, before: null, same: false, lines: ["the snapshot on file cannot be read"] };
    }
    return { file, written: false, before, ...compareSnapshots(before, snap) };
  }
  mkdirSync(dir, { recursive: true });
  // "wx": never over a file that appeared in the meantime.
  writeFileSync(file, `${JSON.stringify(snap, null, 2)}\n`, { flag: "wx" });
  return { file, written: true };
}

/** The rows of `wrangler d1 execute --json` output; throws with Wrangler's own words on failure. */
export function rowsFromWrangler(text) {
  const start = text.indexOf("[");
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start));
  } catch {
    throw new Error(text.trim().split("\n").slice(-3).join(" ").slice(0, 300) || "no answer");
  }
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!first || first.success === false || !Array.isArray(first.results))
    throw new Error(String(first?.error ?? "the database did not answer with rows").slice(0, 300));
  return first.results;
}

const day = (d, timeZone) =>
  d ? new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d) : "?";

/** What a site stores, for the end of its line; "" when storage was not read (no addStorage). */
function storageText(s, timeZone) {
  if (s.storage === undefined) return "";
  if (!s.storage) return "  storage not counted";
  const { bytes, countedAt, gbPerMonth } = s.storage;
  return `  ${(bytes / 1e9).toFixed(1)} GB stored, ${gbPerMonth.toFixed(1)} GB a month (counted ${day(countedAt, timeZone)})`;
}

/**
 * One copy's lines for the report. `end` is the month's end: a site closed after it was still
 * open that month.
 */
export function copyReport(name, counted, { pricing = PRICING, timeZone = "America/Denver", note = "", end = null, period = false }) {
  const span = period ? "period" : "month";
  const n = counted.active.length;
  const lines = [`${name}: ${n} active site${n === 1 ? "" : "s"} = $${amountOf(n, pricing).toFixed(2)}${note ? `   (${note})` : ""}`];
  for (const s of counted.active) {
    lines.push(`    active  ${s.code}  ${s.name}  (added ${day(s.created, timeZone)}${s.closedAt && (!end || s.closedAt < end) ? `, closed ${day(s.closedAt, timeZone)}: ${s.reopenedAt ? `reopened ${day(s.reopenedAt, timeZone)}` : `last ${span} it counts`}` : ""})${storageText(s, timeZone)}`);
    if (s.over)
      lines.push(`            OVER ${GB_PER_MONTH} GB a month: talk with the client, then bill it at $${Number(pricing.first).toFixed(2)} if it keeps up. The amount above has it at $${Number(pricing.extra).toFixed(2)}.`);
  }
  for (const s of counted.closed)
    lines.push(`    closed  ${s.code}  ${s.name}  (${s.closedAt ? `closed since ${day(s.closedAt, timeZone)}` : `closed when the ${span} began`}, not counted${s.reopenedAt ? `; reopened ${day(s.reopenedAt, timeZone)}` : ""})${storageText(s, timeZone)}`);
  for (const s of counted.later)
    lines.push(`    later   ${s.code}  ${s.name}  (added ${day(s.created, timeZone)}, after the ${span} began: billed from the first ${period ? "billing day it is open on" : "month it is open on the 1st"})${storageText(s, timeZone)}`);
  return lines;
}

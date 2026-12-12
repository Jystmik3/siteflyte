// The site count for billing (scripts/copy-sites.mjs): the parts that only work on text and
// dates, so they can be tested.
//
// The rule: a site is ACTIVE in a month if it existed and was open at any moment of that
// month. So a site closed during the month still counts for it, and a site closed before the
// month began does not. Months start and end at midnight in the chosen time zone.
//
// Which moments a site was open comes from its history (the site_events table: added, closed,
// reopened), not from its closed_at, which only says how it stands today. So a site closed in
// September and reopened in December is not counted for October or November, whenever the
// count is run.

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

/** The instant of midnight starting the 1st of that month in the zone. */
function monthStart(year, month, timeZone) {
  const guess = Date.UTC(year, month - 1, 1);
  let at = guess - zoneOffsetMs(new Date(guess), timeZone);
  at = guess - zoneOffsetMs(new Date(at), timeZone);
  return new Date(at);
}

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
    if (e.kind === "closed" && from) {
      spans.push([from, e.at]);
      from = null;
    } else if (e.kind === "reopened" && !from) from = e.at;
  }
  if (from) spans.push([from, null]);
  return { created, spans };
}

/**
 * Sorts a copy's sites for one month. rows: { code, name, created_at, closed_at }.
 *   active   existed and was open at some moment of the month (billable)
 *   closed   closed for the whole month
 *   later    created after the month ended
 *
 * events: the copy's site_events rows { site_code, kind, at }, in order. With them a month is
 * counted from the history of closing and reopening, so the answer for a past month never
 * changes. Without them (null: a copy on older code that has no such table) it falls back to
 * each site's created_at and closed_at, which forget an earlier closure once a site is reopened.
 *
 * On each site, closedAt is when it was last closed as of the end of the month (null if it was
 * open then), and reopenedAt is when it was opened again after that, if it has been.
 */
export function countSites(rows, range, events = null) {
  const out = { active: [], closed: [], later: [] };
  if (!events) {
    for (const r of rows) {
      const created = dbInstant(r.created_at);
      const closedAt = dbInstant(r.closed_at);
      const site = { code: String(r.code), name: String(r.name ?? ""), created, closedAt };
      if (created && created >= range.end) out.later.push(site);
      else if (closedAt && closedAt < range.start) out.closed.push(site);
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
  for (const r of rows) {
    const { created, spans } = openSpans(r, bySite.get(String(r.code).toUpperCase()));
    // What had happened by the end of the month; anything later belongs to later months.
    const sofar = spans.filter(([from]) => from < range.end);
    const last = sofar.at(-1);
    const closedAt = last && last[1] && last[1] < range.end ? last[1] : null;
    // If it was opened again after the month, the month it was closed in is not its last.
    const reopenedAt = (closedAt && spans[sofar.length]?.[0]) || null;
    const site = { code: String(r.code), name: String(r.name ?? ""), created, closedAt, reopenedAt };
    if (created && created >= range.end) out.later.push(site);
    else if (sofar.some(([, to]) => !to || to >= range.start)) out.active.push(site);
    else out.closed.push(site);
  }
  return out;
}

/** The record of one copy's count for one month, as `--snapshot` writes it. */
export function snapshotOf(name, counted, { month, timeZone = "America/Denver", price, takenAt = new Date(), history = true }) {
  const iso = (d) => (d ? d.toISOString() : null);
  const site = (s) => ({ code: s.code, name: s.name, added: iso(s.created), closed: iso(s.closedAt) });
  return {
    copy: name,
    month,
    timeZone,
    price,
    takenAt: takenAt.toISOString(),
    // false: the copy had no history table, so this count came from closed_at alone.
    fromHistory: history,
    activeSites: counted.active.length,
    amount: Number((counted.active.length * price).toFixed(2)),
    active: counted.active.map(site),
    closed: counted.closed.map(site),
    later: counted.later.map(site),
  };
}

/** Where a snapshot goes inside the folder the operator named. */
export function snapshotFile(name, month) {
  return `sites-${name}-${month}.json`;
}

/**
 * Compares a snapshot on file with the count made now. `same` is true when the same sites are
 * active at the same price; `lines` say what changed, one per difference.
 */
export function compareSnapshots(before, now) {
  const codes = (snap) => new Set((snap?.active ?? []).map((s) => String(s.code)));
  const was = codes(before);
  const is = codes(now);
  const lines = [];
  for (const c of is) if (!was.has(c)) lines.push(`${c} is counted now and was not in the snapshot`);
  for (const c of was) if (!is.has(c)) lines.push(`${c} was in the snapshot and is not counted now`);
  if (Number(before?.price) !== Number(now.price))
    lines.push(`the price was $${Number(before?.price).toFixed(2)} and is $${Number(now.price).toFixed(2)} now`);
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

/** One copy's lines for the report. `end` is the month's end: a site closed after it was still open that month. */
export function copyReport(name, counted, { price, timeZone = "America/Denver", note = "", end = null }) {
  const lines = [`${name}: ${counted.active.length} active site${counted.active.length === 1 ? "" : "s"} = $${(counted.active.length * price).toFixed(2)}${note ? `   (${note})` : ""}`];
  for (const s of counted.active)
    lines.push(`    active  ${s.code}  ${s.name}  (added ${day(s.created, timeZone)}${s.closedAt && (!end || s.closedAt < end) ? `, closed ${day(s.closedAt, timeZone)}: ${s.reopenedAt ? `reopened ${day(s.reopenedAt, timeZone)}` : "last month it counts"}` : ""})`);
  for (const s of counted.closed)
    lines.push(`    closed  ${s.code}  ${s.name}  (closed ${day(s.closedAt, timeZone)}, not counted${s.reopenedAt ? `; reopened ${day(s.reopenedAt, timeZone)}` : ""})`);
  for (const s of counted.later)
    lines.push(`    later   ${s.code}  ${s.name}  (added ${day(s.created, timeZone)}, after this month)`);
  return lines;
}

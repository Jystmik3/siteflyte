// The site count for billing (scripts/copy-sites.mjs): the parts that only work on text and
// dates, so they can be tested.
//
// The rule: a site is ACTIVE in a month if it existed and was open at any moment of that
// month. So a site closed during the month still counts for it, and a site closed before the
// month began does not. Months start and end at midnight in the chosen time zone.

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
 * Sorts a copy's sites for one month. rows: { code, name, created_at, closed_at }.
 *   active   existed and was open at some moment of the month (billable)
 *   closed   closed before the month began
 *   later    created after the month ended
 */
export function countSites(rows, range) {
  const out = { active: [], closed: [], later: [] };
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
    lines.push(`    active  ${s.code}  ${s.name}  (added ${day(s.created, timeZone)}${s.closedAt && (!end || s.closedAt < end) ? `, closed ${day(s.closedAt, timeZone)}: last month it counts` : ""})`);
  for (const s of counted.closed)
    lines.push(`    closed  ${s.code}  ${s.name}  (closed ${day(s.closedAt, timeZone)}, not counted)`);
  for (const s of counted.later)
    lines.push(`    later   ${s.code}  ${s.name}  (added ${day(s.created, timeZone)}, after this month)`);
  return lines;
}

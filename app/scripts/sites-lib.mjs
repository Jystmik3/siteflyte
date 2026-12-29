// The site count for billing (scripts/copy-sites.mjs): the parts that only work on text and
// dates, so they can be tested.
//
// The rule (Michael, 2026-12-28), for the invoice of one billing day:
//   1. The month ahead: the first-site price, if any site is open on the billing day.
//   2. The month just finished: the additional-site price for each site after the first that was
//      open at ANY time in it, even for a day.
//   3. The month just finished, first site: if no site was open when it began, nothing was
//      billed ahead for it. If a site was then opened during it, the first-site price is owed now.
// So a site opened and closed between two billing days is always billed, and a site that stays
// closed for the whole month costs nothing. See invoiceOf.
//
// Which moments a site was open comes from its history (the site_events table: added, closed,
// reopened, removed), not from its closed_at, which only says how it stands today. So the count
// for a past month is the same whenever it is run. A removed site has no row left, only its
// history: it still counts for the months it was open in.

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
 * The invoice of the 1st of a month: { month, start, end }, where `end` is that 1st and `start`
 * the 1st before it. The month from start to end is the one just finished.
 */
export function monthInvoiceRange(month, timeZone = "America/Denver") {
  const at = monthRange(month, timeZone);
  const [y, mo] = at.month.split("-").map(Number);
  return { month: at.month, start: mo === 1 ? monthStart(y - 1, 12, timeZone) : monthStart(y, mo - 1, timeZone), end: at.start };
}

/**
 * The invoice of a client's own billing day (Michael, 2026-12-18: billing starts the day after
 * the trial ends, no partial months). "2027-02-21" → { month, start, end, period: true }: `end`
 * is midnight starting that day and `start` midnight starting the billing day a month before, so
 * start to end is the period just finished. `month` holds the date, so snapshots are kept per
 * invoice.
 *
 * `day` is the client's real billing day, needed only when the month is too short for it: a
 * client billed on the 31st is billed on February 28, for the period since January 31. Without
 * it the days from January 28 to 31 would be counted twice. Throws on anything else.
 */
export function billingRange(date, timeZone = "America/Denver", day = undefined) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(String(date ?? ""));
  if (!m || Number(m[3]) > daysIn(Number(m[1]), Number(m[2])))
    throw new Error("--date must be a real day, for example 2027-01-21");
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const billingDay = day === undefined ? d : Number(day);
  if (!Number.isInteger(billingDay) || billingDay < 1 || billingDay > 31) throw new Error("--day must be a day of the month, 1 to 31");
  if (Math.min(billingDay, daysIn(y, mo)) !== d)
    throw new Error(`--date ${m[0]} is not a billing day of a client billed on day ${billingDay}`);
  const [py, pm] = mo === 1 ? [y - 1, 12] : [y, mo - 1];
  try {
    return {
      month: m[0],
      start: dayStart(py, pm, Math.min(billingDay, daysIn(py, pm)), timeZone),
      end: dayStart(y, mo, d, timeZone),
      period: true,
      // The last day of a short month could be the billing day of a client billed later in the month.
      unsure: day === undefined && d === daysIn(y, mo) && d < 31,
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

/** One code's events split into the sites that used it: each "removed" ends one. */
function lifetimes(list) {
  const sorted = list
    .map((e, i) => ({ e, at: dbInstant(e.at), i }))
    .filter((x) => x.at)
    .sort((x, y) => x.at - y.at || x.i - y.i);
  const out = [[]];
  for (const { e } of sorted) {
    out.at(-1).push(e);
    if (e.kind === "removed") out.push([]);
  }
  return out;
}

/**
 * Every site of a copy with its open spans; a removed site (history only) has removedAt. A code
 * used again after its site was removed is a new site: each one counts on its own.
 */
function siteSpans(rows, events) {
  if (!events)
    return rows.map((r) => ({ row: r, ...openSpans(r, r.closed_at ? [{ kind: "closed", at: r.closed_at }] : []) }));
  const bySite = new Map();
  for (const e of events) {
    const key = String(e.site_code).toUpperCase();
    if (!bySite.has(key)) bySite.set(key, []);
    bySite.get(key).push(e);
  }
  const out = rows.map((r) => ({ row: r, ...openSpans(r, lifetimes(bySite.get(String(r.code).toUpperCase()) ?? []).at(-1)) }));
  for (const [code, list] of bySite)
    for (const life of lifetimes(list).slice(0, -1))
      out.push({ row: { code, name: "(removed site)", created_at: null }, removedAt: dbInstant(life.at(-1).at), ...openSpans({ created_at: null }, life) });
  return out;
}

/** The codes of the sites open at that instant. */
export function openSitesAt(rows, at, events = null) {
  return siteSpans(rows, events)
    .filter(({ spans }) => spans.some(([from, to]) => from <= at && (!to || to > at)))
    .map(({ row }) => String(row.code));
}

/**
 * Sorts a copy's sites for the time from range.start to range.end. rows: { code, name, created_at, closed_at }.
 *   active   open at any time in it, even for a moment
 *   closed   added before it, and closed for all of it
 *   later    added after it
 *
 * events: the copy's site_events rows { site_code, kind, at }, in order. With them a month is
 * counted from the history of closing and reopening, so the answer for a past month never
 * changes. Without them (null: a copy on older code that has no such table) it falls back to
 * each site's created_at and closed_at, which forget an earlier closure once a site is reopened.
 *
 * A site in events with no row was removed. It is named "(removed site)", and once it was gone
 * when the time began it is left out altogether.
 *
 * On each site, closedAt is when it was last closed by range.end (null if it was open then), and
 * reopenedAt when it was opened again after that, if it has been. An active site also has
 * openAtStart, openedAt (when it was first opened inside the time; null if open at the start)
 * and openMs (how long it was open inside it).
 */
export function countSites(rows, range, events = null) {
  const out = { active: [], closed: [], later: [] };
  for (const { row, created, spans, removedAt } of siteSpans(rows, events)) {
    if (removedAt && removedAt <= range.start) continue;
    const site = { code: String(row.code), name: String(row.name ?? ""), created, ...(removedAt ? { removed: true } : {}) };
    const within = spans.filter(([from, to]) => from < range.end && (!to || to > range.start));
    if (within.length) {
      const [from] = within[0];
      const last = within.at(-1);
      const closedAt = last[1] && last[1] < range.end ? last[1] : null;
      out.active.push({
        ...site,
        closedAt,
        reopenedAt: (closedAt && spans[spans.indexOf(last) + 1]?.[0]) || null,
        openAtStart: from <= range.start,
        openedAt: from <= range.start ? null : from,
        openMs: within.reduce((ms, [a, b]) => ms + Math.min(b ?? range.end, range.end) - Math.max(a, range.start), 0),
      });
    } else if (!spans.length || spans[0][0] >= range.end) {
      out.later.push({ ...site, closedAt: null, reopenedAt: null });
    } else {
      const last = spans.findLast(([, to]) => to && to <= range.start);
      out.closed.push({ ...site, closedAt: last?.[1] ?? null, reopenedAt: (last && spans[spans.indexOf(last) + 1]?.[0]) || null });
    }
  }
  return out;
}

/** The counting rule, as snapshots record it. */
export const RULE = "first site a month ahead; each additional site open at any time in the month before";

/** The default price: $25 for a copy's first active site, $5 for each additional one. */
export const PRICING = Object.freeze({ first: 25, extra: 5 });

/**
 * What one invoice is made of, in dollars.
 *   counted   countSites of the month just finished
 *   open      the codes of the sites open on the billing day (openSitesAt)
 *   kind      "new": the client's first invoice, so the month before was the trial and is free
 *             "last": the client is leaving, so there is no month ahead
 * → { kind, open, ahead, missed, additional, extras, amount }
 *   ahead       the first site, for the month ahead
 *   missed      the first site, for the month just finished, when it was not billed ahead
 *   additional  how many sites after the first were open in the month just finished
 *   extras      what those come to
 */
export function invoiceOf(counted, open, { pricing = PRICING, kind = "" } = {}) {
  const active = kind === "new" ? [] : counted.active;
  const ahead = kind !== "last" && open.length ? pricing.first : 0;
  const missed = active.length && !active.some((s) => s.openAtStart) ? pricing.first : 0;
  const additional = Math.max(0, active.length - 1);
  const extras = Number((additional * pricing.extra).toFixed(2));
  return { kind, open, ahead, missed, additional, extras, amount: Number((ahead + missed + extras).toFixed(2)) };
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
    if (s.removed) return { ...s, storage: null }; // its code may belong to a newer site now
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
  const born = (s) => (s.removed ? s.created : createdAt.get(s.code.toUpperCase()) ?? s.created) ?? Infinity;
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

/** The record of one copy's invoice, as `--snapshot` writes it. */
export function snapshotOf(name, counted, invoice, { month, range = null, timeZone = "America/Denver", pricing = PRICING, takenAt = new Date(), history = true }) {
  const iso = (d) => (d ? d.toISOString() : null);
  const site = (s) => ({
    code: s.code,
    name: s.name,
    added: iso(s.created),
    closed: iso(s.closedAt),
    ...(s.openMs === undefined ? {} : { opened: iso(s.openedAt), daysOpen: Number((s.openMs / DAY_MS).toFixed(2)) }),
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
  // On a first invoice the time before was the trial: it is not billed, so it is not recorded.
  const active = invoice.kind === "new" ? [] : counted.active;
  return {
    copy: name,
    month,
    timeZone,
    rule: RULE,
    invoice: invoice.kind || "regular",
    countedFrom: iso(range?.start),
    countedTo: iso(range?.end),
    firstSite: pricing.first,
    eachAdditional: pricing.extra,
    takenAt: takenAt.toISOString(),
    // false: the copy had no history table, so this count came from closed_at alone.
    fromHistory: history,
    openOnBillingDay: invoice.open,
    monthAhead: invoice.ahead,
    missedFirstSite: invoice.missed,
    additionalSites: invoice.additional,
    additionalAmount: invoice.extras,
    activeSites: active.length,
    amount: invoice.amount,
    active: active.map(site),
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
 * active under the same rule and price, and the first site is billed the same way; `lines` say what changed, one per difference.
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
  const money = (snap, key) => `$${Number(snap[key]).toFixed(2)}`;
  for (const [key, what] of [["monthAhead", "the month ahead"], ["missedFirstSite", "the first site not billed ahead"]])
    if (before?.[key] !== undefined && before[key] !== now[key]) lines.push(`${what} was ${money(before, key)} and is ${money(now, key)} now`);
  if (before?.invoice !== undefined && before.invoice !== now.invoice) lines.push(`the invoice was "${before.invoice}" and is "${now.invoice}" now`);
  if (before?.timeZone !== now.timeZone) lines.push(`the time zone was ${before?.timeZone} and is ${now.timeZone} now`);
  // The same codes and still another amount: a code that was used for more than one site.
  if (!lines.length && before?.additionalAmount !== undefined && before.additionalAmount !== now.additionalAmount)
    lines.push(`the additional sites were ${money(before, "additionalAmount")} and are ${money(now, "additionalAmount")} now`);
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

const DAY_MS = 86_400_000;

const day = (d, timeZone) =>
  d ? new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d) : "?";

/** What a site stores, for the end of its line; "" when storage was not read (no addStorage). */
function storageText(s, timeZone) {
  if (s.storage === undefined) return "";
  if (!s.storage) return "  storage not counted";
  const { bytes, countedAt, gbPerMonth } = s.storage;
  return `  ${(bytes / 1e9).toFixed(1)} GB stored, ${gbPerMonth.toFixed(1)} GB a month (counted ${day(countedAt, timeZone)})`;
}

/** How long a site was open in the time counted, for its line; "" when it was open for all of it. */
function openText(s, range, timeZone) {
  const last = s.closedAt ? `closed ${day(s.closedAt, timeZone)}${s.reopenedAt ? `, reopened ${day(s.reopenedAt, timeZone)}` : ""}` : "";
  if (s.openMs === undefined || s.openMs >= range.end - range.start) return last ? `, ${last}` : "";
  const days = Math.round(s.openMs / DAY_MS);
  const long = s.openMs < DAY_MS / 2 ? "less than a day" : `${days} day${days === 1 ? "" : "s"}`;
  const opened = s.openedAt && s.created && s.openedAt > s.created ? `, opened again ${day(s.openedAt, timeZone)}` : "";
  return `${opened}${last ? `, ${last}` : ""}; open ${long} of ${Math.round((range.end - range.start) / DAY_MS)}`;
}

/** One copy's lines for the report. `range` is the time counted; `invoice` comes from invoiceOf. */
export function copyReport(name, counted, invoice, { range, pricing = PRICING, timeZone = "America/Denver", note = "" }) {
  const usd = (n) => `$${Number(n).toFixed(2)}`;
  const from = day(range.start, timeZone);
  const to = day(range.end, timeZone);
  const n = counted.active.length;
  const sites = (k) => `${k} site${k === 1 ? "" : "s"}`;
  const lines = [`${name}: ${usd(invoice.amount)}${note ? `   (${note})` : ""}`];
  if (invoice.kind !== "last")
    lines.push(`    ${usd(invoice.ahead)}  the month ahead, from ${to}: ${invoice.open.length ? `${sites(invoice.open.length)} open (${invoice.open.join(" ")})` : "no site is open"}`);
  if (invoice.kind === "new") {
    lines.push("    First invoice: the time before it was the trial, so no site is counted for it.");
    return lines;
  }
  if (invoice.missed) lines.push(`    ${usd(invoice.missed)}  the first site from ${from} to ${to}: none was open on ${from}, so it was not billed ahead`);
  lines.push(`    ${usd(invoice.extras)}  additional sites from ${from} to ${to}: ${sites(n)} open at some time, ${invoice.additional} after the first`);
  for (const s of counted.active) {
    lines.push(`    active  ${s.code}  ${s.name}  (added ${day(s.created, timeZone)}${openText(s, range, timeZone)})${storageText(s, timeZone)}`);
    if (s.over)
      lines.push(`            OVER ${GB_PER_MONTH} GB a month: talk with the client, then bill it at ${usd(pricing.first)} if it keeps up. The amount above has it at ${usd(pricing.extra)}.`);
  }
  for (const s of counted.closed)
    lines.push(`    closed  ${s.code}  ${s.name}  (${s.closedAt ? `closed since ${day(s.closedAt, timeZone)}` : "closed the whole time"}, not counted${s.reopenedAt ? `; reopened ${day(s.reopenedAt, timeZone)}` : ""})${storageText(s, timeZone)}`);
  for (const s of counted.later)
    lines.push(`    later   ${s.code}  ${s.name}  (added ${day(s.created, timeZone)}: on the next invoice)${storageText(s, timeZone)}`);
  return lines;
}

/*
 * A site's dates. Everything dated on a site (a flight, its photos, panoramas and videos)
 * is filed under a day written "YYYYMMDD" (the flight folder name). The Manage page lists
 * the days; each day has its own page.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** True for a real calendar day written YYYYMMDD, from the year 2000 on. */
export function isDay(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{8}$/.test(s)) return false;
  const [y, m, d] = [+s.slice(0, 4), +s.slice(4, 6), +s.slice(6, 8)];
  const date = new Date(Date.UTC(y, m - 1, d));
  return y >= 2000 && date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/*
 * A flight's key (its folder name). The first flight of a day is the day itself, "20261223";
 * more flights that day are "20261223-02", "-03" … "-99", numbered in upload order. Two digits
 * keep plain text order the same as upload order, so every sort by key stays right.
 */
const KEY = /^(\d{8})(?:-(0[2-9]|[1-9]\d))?$/;

/** True for a flight key: a real day, optionally followed by "-02" to "-99". */
export function isFlightKey(s: unknown): s is string {
  const m = typeof s === "string" ? KEY.exec(s) : null;
  return !!m && isDay(m[1]);
}

/** The day a flight key is filed under: "20261223" from "20261223-02". */
export const dayOfKey = (key: string) => key.slice(0, 8);

/**
 * The key for one more flight on `day`, given the keys already taken there (live, uploading,
 * failed or in the trash): the day itself when none is, otherwise one past the highest number.
 * null when all 99 are taken.
 */
export function nextFlightKey(day: string, taken: string[]): string | null {
  let top = 0;
  for (const k of taken) {
    const m = KEY.exec(k);
    if (!m || m[1] !== day) continue;
    top = Math.max(top, m[2] ? Number(m[2]) : 1);
  }
  if (top === 0) return day;
  if (top >= 99) return null;
  return `${day}-${String(top + 1).padStart(2, "0")}`;
}

/**
 * How a flight is named where a day can hold several: "Dec 23, 2026" when it is the day's only
 * flight, "Dec 23, 2026 (2)" for the second of them (counting the day's flights in key order).
 */
export function flightName(key: string, keys: string[]): string {
  const day = dayOfKey(key);
  const same = keys.filter((k) => isFlightKey(k) && dayOfKey(k) === day).sort();
  const n = same.indexOf(key) + 1;
  return same.length > 1 && n > 0 ? `${longDate(day)} (${n})` : longDate(day);
}

/** "2026-12-01" from "20261201". */
export const isoOf = (dir: string) => `${dir.slice(0, 4)}-${dir.slice(4, 6)}-${dir.slice(6, 8)}`;

/** "20261201" from "2026-12-01", or null when that isn't a real day. */
export function dayOf(iso: string): string | null {
  const dir = iso.replace(/-/g, "");
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && isDay(dir) ? dir : null;
}

/** "Dec 1, 2026" from "20261201". */
export const longDate = (dir: string) =>
  `${MONTHS[Number(dir.slice(4, 6)) - 1] ?? dir.slice(4, 6)} ${Number(dir.slice(6, 8))}, ${dir.slice(0, 4)}`;

/** A flight key in words where its day's other flights aren't at hand: "Dec 23, 2026 (flight 2)". */
export const keyDate = (key: string) => (key.length > 8 ? `${longDate(key)} (flight ${Number(key.slice(9))})` : longDate(key));

/** A flight's label, or "" for the one the converter writes when none was given ("Dec 23, 2026 flight"). */
export const ownLabel = (label: string) => (/^[A-Z][a-z]{2} \d{1,2}, \d{4} flight$/.test(label) ? "" : label);

export type DayFlight = { dir: string; label: string; layers: string[] };
export type DayMedia = { flightDir: string; kind: "pano" | "photo" | "video" };
export type DayJob = { dir: string; state: string };
export type Day = {
  dir: string;
  /** The day's flights in key order (upload order); empty when it has none yet. */
  flights: DayFlight[];
  /** The newest unfinished upload or conversion for the day, if any. */
  job: "uploading" | "converting" | "failed" | null;
  photos: number;
  panos: number;
  videos: number;
};

/** Every day the site has anything for, newest first. */
export function siteDays(flights: DayFlight[], media: DayMedia[], jobs: DayJob[]): Day[] {
  const days = new Map<string, Day>();
  const day = (dir: string) => {
    let d = days.get(dir);
    if (!d) days.set(dir, (d = { dir, flights: [], job: null, photos: 0, panos: 0, videos: 0 }));
    return d;
  };
  for (const f of [...flights].sort((a, b) => a.dir.localeCompare(b.dir)))
    if (isFlightKey(f.dir)) day(dayOfKey(f.dir)).flights.push(f);
  for (const m of media) {
    if (!isDay(m.flightDir)) continue;
    const d = day(m.flightDir);
    if (m.kind === "photo") d.photos++;
    else if (m.kind === "video") d.videos++;
    else d.panos++;
  }
  const rank = { uploading: 1, failed: 2, converting: 3 } as const;
  for (const j of jobs) {
    if (!isFlightKey(j.dir) || !(j.state in rank)) continue;
    const d = day(dayOfKey(j.dir));
    const s = j.state as keyof typeof rank;
    if (!d.job || rank[s] > rank[d.job]) d.job = s;
  }
  return [...days.values()].sort((a, b) => b.dir.localeCompare(a.dir));
}

/** What a site holds, for the home page's list and map: its flights, or its photos when it has no map. */
export function siteSummary(s: { flights: number; latest: string | null; latestMedia: string | null }): string {
  if (s.flights) return `${s.flights} flight${s.flights === 1 ? "" : "s"} · latest ${s.latest}`;
  return s.latestMedia ? `Photos and videos · latest ${isoOf(s.latestMedia)}` : "Nothing published yet";
}

/** One line on what a day holds, for the list of days. */
export function daySummary(d: Day): string {
  const count = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : null);
  const parts = [
    d.flights.length === 1
      ? `Flight: ${d.flights[0].layers.join(", ") || "no layers"}`
      : d.flights.length > 1
        ? `${d.flights.length} flights`
        : null,
    d.job === "converting" ? "converting" : d.job === "uploading" ? "upload not finished" : d.job === "failed" ? "conversion failed" : null,
    count(d.photos, "photo", "photos"),
    count(d.panos, "360° panorama", "360° panoramas"),
    count(d.videos, "video", "videos"),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Nothing uploaded yet";
}

// Times are stored in UTC. Show the date in one fixed zone (a per-copy setting later), rather than the
// browser's zone so the server render and the browser agree: "2026-11-19".
const denverDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Denver",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
/** A database or ISO time as a Mountain-time date: "2026-12-10" (its first 10 characters if unreadable). */
export function localDate(s: string) {
  const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) : denverDate.format(d);
}

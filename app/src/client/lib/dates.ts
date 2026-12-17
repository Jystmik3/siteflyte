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

export type DayFlight = { dir: string; label: string; layers: string[] };
export type DayMedia = { flightDir: string; kind: "pano" | "photo" | "video" };
export type DayJob = { dir: string; state: string };
export type Day = {
  dir: string;
  flight: DayFlight | null;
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
    if (!d) days.set(dir, (d = { dir, flight: null, job: null, photos: 0, panos: 0, videos: 0 }));
    return d;
  };
  for (const f of flights) if (isDay(f.dir)) day(f.dir).flight = f;
  for (const m of media) {
    if (!isDay(m.flightDir)) continue;
    const d = day(m.flightDir);
    if (m.kind === "photo") d.photos++;
    else if (m.kind === "video") d.videos++;
    else d.panos++;
  }
  const rank = { uploading: 1, failed: 2, converting: 3 } as const;
  for (const j of jobs) {
    if (!isDay(j.dir) || !(j.state in rank)) continue;
    const d = day(j.dir);
    const s = j.state as keyof typeof rank;
    if (!d.job || rank[s] > rank[d.job]) d.job = s;
  }
  return [...days.values()].sort((a, b) => b.dir.localeCompare(a.dir));
}

/** One line on what a day holds, for the list of days. */
export function daySummary(d: Day): string {
  const count = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : null);
  const parts = [
    d.flight ? `Flight: ${d.flight.layers.join(", ") || "no layers"}` : null,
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

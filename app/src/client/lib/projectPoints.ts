// A site's project coordinates (WET-75): the surveyor's control points (a CSV) matched by
// name to the pilot's shots of the same points (a CSV in the site's state plane). The fit
// between them says, in plain words, whether the surveyor's drawings are in state plane, a
// modified state plane or a local grid, and moves their drawings onto the site.
//
// The pilot is never asked for a scale factor, base point or EPSG code: the fit finds them.
import proj4 from "proj4";
import { applySimilarity, fitSimilarity } from "./similarity";
import type { Fit, XY } from "./dxf/types";

export type SurveyPoint = { name: string; x: number; y: number; z: number | null; lon?: number; lat?: number };
export type PointsFile = {
  points: SurveyPoint[];
  format: "emlid" | "header" | "pnezd" | "penzd" | "nez";
  columns: { name: string; e: string; n: string; z: string | null };
  warnings: string[];
};
export type Pair = { name: string; from: SurveyPoint; to: SurveyPoint };

/** A pair is flagged when its horizontal error is over this many feet. */
export const FLAG_FT = 0.2;

// ---------- reading a CSV

/** One CSV line into fields: quotes ("a, b"), doubled quotes inside them, spaces trimmed. */
function fields(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

const number = (s: string | undefined): number | null => {
  if (s === undefined || s.trim() === "") return null;
  const v = Number(s.replace(/,/g, ""));
  return Number.isFinite(v) ? v : null;
};
const isNumeric = (s: string) => number(s) !== null;

const HEADER = {
  name: ["name", "point", "pt", "point name", "point id", "pt#", "pt #", "id", "number", "point number"],
  e: ["easting", "east", "e", "x"],
  n: ["northing", "north", "n", "y"],
  z: ["elevation", "elev", "z", "height", "el"],
  lon: ["longitude", "lon", "long"],
  lat: ["latitude", "lat"],
};

/**
 * The points in a CSV, with which columns were taken for what. A header row is recognized by
 * its column names (an Emlid Flow export, or any file naming Easting and Northing). Without
 * one: four or more columns are read as point, northing, easting, elevation (PNEZD), three as
 * northing, easting, elevation (an OPUS-style file; points named 1, 2, 3...). `swap`
 * exchanges the two horizontal columns.
 */
export function readPointsCsv(text: string, opts: { swap?: boolean } = {}): PointsFile | { error: string } {
  const rows = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .map(fields)
    // An export's trailing commas make empty columns at the end of every row.
    .map((r) => {
      while (r.length > 1 && r[r.length - 1] === "") r.pop();
      return r;
    });
  if (rows.length === 0) return { error: "This file has no points." };

  const head = rows[0].map((h) => h.toLowerCase().replace(/\s+/g, " ").trim());
  const find = (names: string[]) => head.findIndex((h) => names.includes(h));
  const isHeader = find(HEADER.e) >= 0 && find(HEADER.n) >= 0;
  const nameCol = isHeader ? find(HEADER.name) : -1;
  // A first row of words with no coordinates in it is a header we can't read.
  if (!isHeader && rows[0].filter(isNumeric).length < 2)
    return { error: "This file's columns don't include an easting and a northing." };

  let format: PointsFile["format"];
  let col: { name: number; e: number; n: number; z: number; lon: number; lat: number };
  let labels: PointsFile["columns"];
  let body = rows;
  if (isHeader) {
    format = head.includes("code description") || head.includes("averaging start") ? "emlid" : "header";
    col = { name: nameCol, e: find(HEADER.e), n: find(HEADER.n), z: find(HEADER.z), lon: find(HEADER.lon), lat: find(HEADER.lat) };
    body = rows.slice(1);
    const raw = rows[0];
    labels = { name: col.name >= 0 ? raw[col.name] : "", e: raw[col.e], n: raw[col.n], z: col.z >= 0 ? raw[col.z] : null };
  } else {
    const width = Math.max(...rows.map((r) => r.length));
    if (width >= 4) {
      format = "pnezd";
      col = { name: 0, n: 1, e: 2, z: 3, lon: -1, lat: -1 };
      labels = { name: "column 1", n: "column 2", e: "column 3", z: "column 4" };
    } else if (width === 3) {
      format = "nez";
      col = { name: -1, n: 0, e: 1, z: 2, lon: -1, lat: -1 };
      labels = { name: "", n: "column 1", e: "column 2", z: "column 3" };
    } else return { error: "This file doesn't look like a list of points: it needs at least northing, easting and elevation." };
  }
  if (opts.swap) {
    col = { ...col, e: col.n, n: col.e };
    labels = { ...labels, e: labels.n, n: labels.e };
    if (format === "pnezd") format = "penzd";
  }

  const points: SurveyPoint[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  body.forEach((r, i) => {
    const x = number(r[col.e]);
    const y = number(r[col.n]);
    if (x === null || y === null) {
      skipped++;
      return;
    }
    const name = col.name >= 0 ? (r[col.name] ?? "").trim() || String(i + 1) : String(i + 1);
    if (seen.has(name)) {
      warnings.push(`Point "${name}" appears twice; using the first.`);
      return;
    }
    seen.add(name);
    const p: SurveyPoint = { name, x, y, z: col.z >= 0 ? number(r[col.z]) : null };
    const lon = col.lon >= 0 ? number(r[col.lon]) : null;
    const lat = col.lat >= 0 ? number(r[col.lat]) : null;
    if (lon !== null && lat !== null && Math.abs(lon) <= 180 && Math.abs(lat) <= 90) Object.assign(p, { lon, lat });
    points.push(p);
  });
  if (skipped) warnings.push(`${skipped} row${skipped === 1 ? "" : "s"} had no easting or northing and ${skipped === 1 ? "was" : "were"} left out.`);
  if (points.length === 0) return { error: "This file has no points." };
  return { points, format, columns: labels, warnings };
}

// ---------- pairing by name

/** "CP-01" and "cp1" are the same point, and so are "0101" and "101". */
export function normalizeName(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "")
    .replace(/\d+/g, (run) => run.replace(/^0+(?=\d)/, ""));
}

/** Pairs one to one by name. A name that means two points on either side is left unpaired. */
export function pairPoints(
  surveyor: SurveyPoint[],
  shots: SurveyPoint[],
): { pairs: Pair[]; unpairedSurveyor: string[]; unpairedShots: string[] } {
  const group = (list: SurveyPoint[]) => {
    const m = new Map<string, SurveyPoint[]>();
    for (const p of list) {
      const k = normalizeName(p.name);
      m.set(k, [...(m.get(k) ?? []), p]);
    }
    return m;
  };
  const a = group(surveyor);
  const b = group(shots);
  const pairs: Pair[] = [];
  const used = new Set<SurveyPoint>();
  for (const p of surveyor) {
    const k = normalizeName(p.name);
    const mine = a.get(k)!;
    const theirs = b.get(k);
    if (mine.length === 1 && theirs?.length === 1) {
      pairs.push({ name: p.name, from: p, to: theirs[0] });
      used.add(p).add(theirs[0]);
    }
  }
  return {
    pairs,
    unpairedSurveyor: surveyor.filter((p) => !used.has(p)).map((p) => p.name),
    unpairedShots: shots.filter((p) => !used.has(p)).map((p) => p.name),
  };
}

const xy = (p: SurveyPoint): XY => [p.x, p.y];

/** Does the surveyor's file fit far better with its easting and northing exchanged? */
export function suggestSwap(pairs: Pair[]): boolean {
  if (pairs.length < 3) return false;
  const as = fitSimilarity(pairs.map((p) => ({ from: xy(p.from), to: xy(p.to) })));
  const swapped = fitSimilarity(pairs.map((p) => ({ from: [p.from.y, p.from.x] as XY, to: xy(p.to) })));
  if (!as || !swapped) return false;
  return swapped.rms * 100 <= as.rms && swapped.rms < 1;
}

// ---------- the answer, in plain words

export type Verdict = "state-plane" | "modified" | "local" | "units-meters" | "units-feet" | "poor";
export type Description = { verdict: Verdict; headline: string; details: string; strong: boolean; flagged: number[] };

export const HEADLINES: Record<Verdict, string> = {
  "state-plane": "The surveyor's points are in state plane. Drawings should line up as they are.",
  modified: "The surveyor's points are in a modified state plane. Drawings will be moved onto the site.",
  local: "The surveyor's points are on a local grid. Drawings will be moved onto the site.",
  "units-meters": "The surveyor's points look like they are in meters.",
  "units-feet": "The surveyor's points look like they are in feet.",
  poor: "Some points don't agree. Check the ones marked in red, or switch them off.",
};

const near = (v: number, target: number, part: number) => Math.abs(v - target) <= target * part;
const us = (v: number, digits: number) =>
  v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/**
 * What a fit from the surveyor's points to the site means. `unitToFt` turns site units into
 * feet; `surveyor` is the surveyor's points that went into the fit (in their units).
 *
 * State plane means the drawing can be used as it is: the fit moves none of the surveyor's
 * points by more than the flag distance. (Comparing scale and turn with fixed limits would
 * call ordinary RTK noise over a small site "modified".)
 */
export function describeFit(
  fit: Fit,
  ctx: { unitToFt: number; surveyor: XY[]; kind: "points" | "eye"; activePairs: number },
): Description {
  const errorsFt = fit.residuals.map((r) => r * ctx.unitToFt);
  const flagged = errorsFt.flatMap((e, i) => (e > FLAG_FT ? [i] : []));
  const n = ctx.surveyor.length || 1;
  const center: XY = [ctx.surveyor.reduce((s, p) => s + p[0], 0) / n, ctx.surveyor.reduce((s, p) => s + p[1], 0) / n];
  const movedFt = (p: XY) => {
    const q = applySimilarity(fit, p);
    return Math.hypot(q[0] - p[0], q[1] - p[1]) * ctx.unitToFt;
  };
  const shiftFt = movedFt(center);
  const asIs = ctx.surveyor.length > 0 && ctx.surveyor.every((p) => movedFt(p) <= FLAG_FT);
  let verdict: Verdict;
  if (flagged.length) verdict = "poor";
  else if (near(fit.scale, 1 / 0.3048, 0.005)) verdict = "units-meters";
  else if (near(fit.scale, 0.3048, 0.005)) verdict = "units-feet";
  else if (asIs) verdict = "state-plane";
  else if (Math.max(Math.abs(center[0]), Math.abs(center[1])) > 100_000) verdict = "modified";
  else verdict = "local";
  const details =
    `Scale ${fit.scale.toFixed(8)} (about ${us(Math.abs(fit.scale - 1) * 10_000, 1)} ft per 10,000 ft), ` +
    `turned ${fit.rotationDeg.toFixed(4)}°, moved ${us(shiftFt, 0)} ft.`;
  return {
    verdict,
    headline: HEADLINES[verdict],
    details,
    strong: ctx.kind === "points" && ctx.activePairs >= 3 && flagged.length === 0,
    flagged,
  };
}

/**
 * Are the shots really in this site's coordinate system? For shots that carry a latitude and
 * longitude, where those put them is compared with their easting and northing. Null when they
 * agree (or there is nothing to compare).
 */
export function checkShotsSystem(shots: SurveyPoint[], proj4def: string, unitToFt: number): string | null {
  const withLonLat = shots.filter((p) => p.lon !== undefined && p.lat !== undefined);
  if (withLonLat.length === 0) return null;
  let project: (p: XY) => XY;
  try {
    const t = proj4("EPSG:4326", proj4def);
    project = (p) => t.forward(p) as XY;
  } catch {
    return null;
  }
  const d = withLonLat
    .map((p) => {
      const [x, y] = project([p.lon!, p.lat!]);
      return Math.hypot(x - p.x, y - p.y) * unitToFt;
    })
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (d.length === 0) return null;
  const median = d[Math.floor(d.length / 2)];
  if (!(median > 3)) return null;
  return `These shots don't seem to be in this site's coordinate system: they sit about ${us(median, 0)} ft from where their latitude and longitude put them.`;
}


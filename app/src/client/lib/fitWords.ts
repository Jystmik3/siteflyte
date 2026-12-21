// What a fit from the surveyor's points to the site means, in plain words (WET-75). Shared
// by the Manage page and the server, which refits and describes what it is sent.
import { applySimilarity } from "./similarity";
import type { Fit, XY } from "./dxf/types";

/** A pair is flagged when its horizontal error is over this many feet. */
export const FLAG_FT = 0.2;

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

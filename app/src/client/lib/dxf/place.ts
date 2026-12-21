// Where a newly uploaded DXF goes (WET-75): with the site's project coordinates, as it is (it
// is already in the site's system), or nowhere yet (lined up by eye on the map).
import proj4 from "proj4";
import { applySimilarity } from "../similarity";
import type { Fit, Linework, Placement } from "./types";

type Box = [number, number, number, number];

export const NOT_ON_SITE_MESSAGE =
  "This drawing doesn't land on the site. Set up Project coordinates below, or upload it and line it up on the map.";

/** How much two boxes overlap, as a share of the smaller one's area (0 to 1). */
function overlapShare(a: Box, b: Box): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (!(w > 0 && h > 0)) return 0;
  const area = (x: Box) => Math.max(0, x[2] - x[0]) * Math.max(0, x[3] - x[1]);
  const smaller = Math.min(area(a), area(b));
  return smaller > 0 ? (w * h) / smaller : 0;
}

/** A box after a similarity (the box of its four moved corners). */
function moveBox(bbox: Box, s: Fit): Box {
  const pts = [
    [bbox[0], bbox[1]],
    [bbox[2], bbox[1]],
    [bbox[2], bbox[3]],
    [bbox[0], bbox[3]],
  ].map((p) => applySimilarity(s, p as [number, number]));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const ENOUGH = 0.2;

export function choosePlacement(
  bbox: Box,
  siteBox: Box,
  current: { id: string; kind?: "points" | "eye"; strong: boolean; fit: Fit } | null,
): { placement: Placement | null; checkNeeded: boolean; message: string } {
  // A drawing can land on the site both as it is and moved by the project coordinates (on a
  // small site, a modified state plane is only a few hundred feet off). The better overlap
  // wins, and when both are on the site an admin looks before others see it.
  const moved = current ? overlapShare(moveBox(bbox, current.fit), siteBox) : 0;
  const asIs = overlapShare(bbox, siteBox);
  if (current && moved >= ENOUGH && moved >= asIs) {
    const { a, b, tx, ty } = current.fit;
    const either = asIs >= ENOUGH;
    return {
      placement: { a, b, tx, ty, source: "site", coordsId: current.id },
      checkNeeded: !current.strong || either,
      message:
        "Placed with this site's project coordinates." +
        (!current.strong
          ? current.kind === "eye"
            ? " They were lined up by eye, so check it on the map."
            : " They aren't confirmed (fewer than 3 points, or a point is off), so check it on the map."
          : either
            ? " It also lands on the site as it is, so check it on the map."
            : ""),
    };
  }
  if (asIs >= ENOUGH) {
    const either = moved >= ENOUGH;
    return {
      placement: { a: 1, b: 0, tx: 0, ty: 0, source: "same" },
      checkNeeded: either,
      message:
        "This drawing is already in the site's coordinates." +
        (either ? " It could also be in the surveyor's coordinates, so check it on the map." : ""),
    };
  }
  return { placement: null, checkNeeded: false, message: NOT_ON_SITE_MESSAGE };
}

/** The site's box (lon/lat bounds [[south, west], [north, east]]) in the site's system. */
export function siteBoxInSiteCoords(bounds: [[number, number], [number, number]], proj4def: string): Box {
  const [[south, west], [north, east]] = bounds;
  const t = proj4("EPSG:4326", proj4def);
  const pts = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
  ].map((p) => t.forward(p) as [number, number]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The linework without the layers switched off (to fit the upload limit). */
export function dropOffLayers(lw: Linework): Linework {
  return { v: 1, layers: lw.layers.filter((l) => l.on) };
}

/*
 * Where a site is, for the home page's map: its display-DSM grid ("minx,miny,maxx,maxy" in
 * Web Mercator, EPSG:3857, set by its first flight) as lon/lat. Null until the site has one.
 */

const R = 6378137; // Web Mercator sphere radius, meters

function toLonLat(x: number, y: number): [number, number] {
  const lon = (x / R) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI);
  return [lon, lat];
}

export type SiteLocation = {
  center: [number, number]; // [lon, lat]
  bounds: [[number, number], [number, number]]; // [[south, west], [north, east]], Leaflet's order
};

export function siteLocation(dsmGrid: string | null): SiteLocation | null {
  if (!dsmGrid) return null;
  // Number("") is 0, so an empty field must not pass as a coordinate.
  const n = dsmGrid.split(",").map((t) => (t.trim() === "" ? NaN : Number(t)));
  if (n.length !== 4 || n.some((v) => !Number.isFinite(v))) return null;
  const [minx, miny, maxx, maxy] = n;
  if (minx >= maxx || miny >= maxy) return null;
  const [west, south] = toLonLat(minx, miny);
  const [east, north] = toLonLat(maxx, maxy);
  if (Math.abs(south) > 85 || Math.abs(north) > 85) return null;
  if (Math.abs(west) > 180 || Math.abs(east) > 180) return null;
  return {
    center: [(west + east) / 2, (south + north) / 2],
    bounds: [
      [south, west],
      [north, east],
    ],
  };
}

import { describe, expect, it } from "vitest";
import { choosePlacement, dropOffLayers, NOT_ON_SITE_MESSAGE, siteBoxInSiteCoords } from "./place";
import type { Linework } from "./types";

type Coords = Parameters<typeof choosePlacement>[2];

const SITE: [number, number, number, number] = [1000, 1000, 2000, 2000];

const coords = (over: Partial<NonNullable<Coords>> = {}): NonNullable<Coords> => ({
  id: "c1",
  strong: true,
  fit: { a: 1, b: 0, tx: 5000, ty: 5000, scale: 1, rotationDeg: 0, residuals: [], rms: 0 },
  ...over,
});

describe("choosePlacement", () => {
  it("uses the site's project coordinates when they put the drawing on the site", () => {
    const got = choosePlacement([-4000, -4000, -3000, -3000], SITE, coords());
    expect(got.placement).toEqual({ a: 1, b: 0, tx: 5000, ty: 5000, source: "site", coordsId: "c1" });
    expect(got.checkNeeded).toBe(false);
    expect(got.message).toBe("Placed with this site's project coordinates.");
  });

  it("asks for a check when the project coordinates are weak", () => {
    const got = choosePlacement([-4000, -4000, -3000, -3000], SITE, coords({ strong: false, kind: "points" }));
    expect(got.checkNeeded).toBe(true);
    expect(got.message).toMatch(/aren't confirmed .* check it on the map\.$/);
    const eye = choosePlacement([-4000, -4000, -3000, -3000], SITE, coords({ strong: false, kind: "eye" }));
    expect(eye.message).toMatch(/lined up by eye, so check it on the map\.$/);
  });

  it("keeps a drawing already in the site's coordinates as it is", () => {
    const got = choosePlacement([1100, 1100, 1900, 1900], SITE, null);
    expect(got.placement).toEqual({ a: 1, b: 0, tx: 0, ty: 0, source: "same" });
    expect(got.checkNeeded).toBe(false);
    expect(got.message).toBe("This drawing is already in the site's coordinates.");
  });

  it("leaves a far drawing unplaced when there are no project coordinates", () => {
    const got = choosePlacement([5000, 5000, 6000, 6000], SITE, null);
    expect(got.placement).toBeNull();
    expect(got.message).toBe(NOT_ON_SITE_MESSAGE);
  });

  it("prefers the better fit when the drawing lands on the site both ways, and asks for a check", () => {
    // As it is: fully on the site. Moved by the project coordinates: 300 ft off, still overlapping.
    const near = coords({ fit: { a: 1, b: 0, tx: 300, ty: 300, scale: 1, rotationDeg: 0, residuals: [], rms: 0 } });
    const asIs = choosePlacement([1100, 1100, 1900, 1900], SITE, near);
    expect(asIs.placement?.source).toBe("same");
    expect(asIs.checkNeeded).toBe(true);
    expect(asIs.message).toMatch(/surveyor's coordinates, so check it on the map\.$/);
    // In the surveyor's system: 300 ft off as it is, on the site once moved.
    const movedOn = choosePlacement([800, 800, 1600, 1600], SITE, near);
    expect(movedOn.placement?.source).toBe("site");
    expect(movedOn.checkNeeded).toBe(true);
  });

  it("needs a fifth of the smaller box to overlap", () => {
    // Drawing 1000 × 1000; the overlap is 190 × 1000 (19%) or 210 × 1000 (21%).
    expect(choosePlacement([1810, 1000, 2810, 2000], SITE, null).placement).toBeNull();
    expect(choosePlacement([1790, 1000, 2790, 2000], SITE, null).placement?.source).toBe("same");
  });
});

describe("siteBoxInSiteCoords", () => {
  it("projects lon/lat bounds into the site's system", () => {
    const def =
      "+proj=lcc +lat_0=37.8333333333333 +lon_0=-105.5 +lat_1=39.75 +lat_2=38.45 +x_0=914401.828803658 +y_0=304800.609601219 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs";
    const box = siteBoxInSiteCoords(
      [
        [39.74, -104.99],
        [39.75, -104.98],
      ],
      def,
    );
    expect(box[0]).toBeLessThan(box[2]);
    expect(box[1]).toBeLessThan(box[3]);
    // Denver, in Colorado Central US feet: easting about 3.14 million, northing about 1.69 million.
    expect(box[0]).toBeGreaterThan(3_100_000);
    expect(box[0]).toBeLessThan(3_200_000);
    expect(box[1]).toBeGreaterThan(1_650_000);
    expect(box[1]).toBeLessThan(1_750_000);
  });
});

describe("dropOffLayers", () => {
  it("removes the layers switched off", () => {
    const lw: Linework = {
      v: 1,
      layers: [
        { name: "A", color: "#ffffff", on: true, lines: [[0, 0, 1, 1]], points: [], labels: [] },
        { name: "B", color: "#ff0000", on: false, lines: [[0, 0, 2, 2]], points: [], labels: [] },
      ],
    };
    expect(dropOffLayers(lw).layers.map((l) => l.name)).toEqual(["A"]);
  });
});

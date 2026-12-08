import { describe, expect, it } from "vitest";
import { siteLocation } from "./siteLocation";

describe("siteLocation", () => {
  it("finds the center and bounds of a grid", () => {
    const loc = siteLocation(
      "-11132000,4865900,-11131400,4866400",
    )!;
    expect(loc.center[0]).toBeCloseTo(-100.0, 1);
    expect(loc.center[1]).toBeCloseTo(40.0, 1);
    const [[s, w], [n, e]] = loc.bounds;
    expect(s).toBeLessThan(n);
    expect(w).toBeLessThan(e);
  });

  it("is null without a usable grid", () => {
    expect(siteLocation(null)).toBeNull();
    expect(siteLocation("")).toBeNull();
    expect(siteLocation("1,2,3")).toBeNull();
    expect(siteLocation("a,b,c,d")).toBeNull();
    expect(siteLocation("5,5,1,1")).toBeNull();
    expect(siteLocation("1,,3,4")).toBeNull();
    expect(siteLocation("-30000000,1,-29000000,2")).toBeNull();
  });
});

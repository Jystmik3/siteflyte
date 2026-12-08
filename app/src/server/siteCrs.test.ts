import { describe, expect, it } from "vitest";
import { siteCrsJson } from "./siteCrs";

const demo = {
  code: "DEMO",
  crsCode: "EPSG:6428",
  crsName: "NAD83(2011) / Colorado Central (ftUS)",
  crsWkt: "…",
  crsProj4: "+proj=lcc …",
  crsUnit: "ftUS",
  vDatum: "EPSG:6360",
  vName: "NAVD88 height (ftUS)",
  vUnit: "ftUS",
  dsmGrid: "…",
};

describe("siteCrsJson", () => {
  it("keeps the crs string exactly", () =>
    expect(siteCrsJson(demo as any)).toMatchObject({
      crs: "EPSG:6428+6360",
      units: "ftUS",
      vUnits: "ftUS",
      heightsWarning: false,
    }));
  it("custom horizontal, no datum", () =>
    expect(
      siteCrsJson({
        ...demo,
        crsCode: "custom",
        vDatum: "none",
        vName: null,
        vUnit: null,
      } as any),
    ).toMatchObject({ crs: "custom", heightsWarning: true }));
  it("no system yet", () =>
    expect(
      siteCrsJson({
        ...demo,
        crsCode: null,
        crsProj4: null,
        crsUnit: null,
        vDatum: null,
      } as any),
    ).toMatchObject({ crs: null, units: null, proj4: null, heightsWarning: false }));
});

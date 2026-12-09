import { describe, expect, it } from "vitest";
import { dayOf, daySummary, isDay, isoOf, longDate, siteDays } from "./dates";

describe("days", () => {
  it("accepts real days only", () => {
    for (const d of ["20261201", "20240229"]) expect(isDay(d)).toBe(true);
    for (const d of ["20260230", "20261301", "2026121", "19991231", "demo", null, 20261201]) expect(isDay(d)).toBe(false);
  });

  it("converts between the folder name and the date field", () => {
    expect(isoOf("20261201")).toBe("2026-12-01");
    expect(dayOf("2026-12-01")).toBe("20261201");
    expect(dayOf("2026-02-30")).toBeNull();
    expect(dayOf("20261201")).toBeNull();
    expect(longDate("20261201")).toBe("Dec 1, 2026");
  });
});

describe("siteDays", () => {
  const flights = [{ dir: "20261020", label: "", layers: ["orthomosaic", "DSM"] }];

  it("lists a day for every flight, upload and piece of media, newest first", () => {
    const days = siteDays(
      flights,
      [
        { flightDir: "20261201", kind: "pano" },
        { flightDir: "20261201", kind: "pano" },
        { flightDir: "20261020", kind: "video" },
        { flightDir: "20261115", kind: "photo" },
      ],
      [{ dir: "20261201", state: "converting" }],
    );
    expect(days.map((d) => d.dir)).toEqual(["20261201", "20261115", "20261020"]);
    expect(days[0]).toMatchObject({ flight: null, job: "converting", panos: 2 });
    expect(days[1]).toMatchObject({ flight: null, job: null, photos: 1 });
    expect(days[2]).toMatchObject({ videos: 1 });
    expect(days[2].flight?.layers).toEqual(["orthomosaic", "DSM"]);
  });

  it("ignores finished jobs and bad day names", () => {
    const days = siteDays(flights, [{ flightDir: "nope", kind: "photo" }], [
      { dir: "20261020", state: "done" },
      { dir: "20269999", state: "converting" },
    ]);
    expect(days).toHaveLength(1);
    expect(days[0].job).toBeNull();
  });

  it("says in one line what a day holds", () => {
    const [dec, oct] = siteDays(flights, [{ flightDir: "20261201", kind: "pano" }, { flightDir: "20261020", kind: "video" }, { flightDir: "20261020", kind: "video" }], [
      { dir: "20261201", state: "uploading" },
    ]);
    expect(daySummary(dec)).toBe("upload not finished · 1 360° panorama");
    expect(daySummary(oct)).toBe("Flight: orthomosaic, DSM · 2 videos");
    expect(daySummary({ dir: "20261202", flight: null, job: null, photos: 0, panos: 0, videos: 0 })).toBe("Nothing uploaded yet");
  });
});

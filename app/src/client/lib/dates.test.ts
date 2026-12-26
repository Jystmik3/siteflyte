import { describe, expect, it } from "vitest";
import { dayOf, dayOfKey, ownLabel, daySummary, flightName, isDay, isFlightKey, isoOf, longDate, nextFlightKey, siteDays } from "./dates";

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
    expect(days[0]).toMatchObject({ flights: [], job: "converting", panos: 2 });
    expect(days[1]).toMatchObject({ flights: [], job: null, photos: 1 });
    expect(days[2]).toMatchObject({ videos: 1 });
    expect(days[2].flights[0]?.layers).toEqual(["orthomosaic", "DSM"]);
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
    expect(daySummary({ dir: "20261202", flights: [], job: null, photos: 0, panos: 0, videos: 0 })).toBe("Nothing uploaded yet");
  });
});

describe("flight keys (more than one flight on a day)", () => {
  it("accepts a day, or a day and -02 to -99", () => {
    for (const k of ["20261223", "20261223-02", "20261223-10", "20261223-99"]) expect(isFlightKey(k)).toBe(true);
    for (const k of ["20261223-01", "20261223-1", "20261223-100", "20261223-2", "20260230-02", "20261223-", null])
      expect(isFlightKey(k)).toBe(false);
    expect(dayOfKey("20261223-02")).toBe("20261223");
  });

  it("numbers more flights on a day in upload order, with no small cap", () => {
    expect(nextFlightKey("20261223", [])).toBe("20261223");
    expect(nextFlightKey("20261223", ["20261222", "20261224-02"])).toBe("20261223");
    expect(nextFlightKey("20261223", ["20261223"])).toBe("20261223-02");
    expect(nextFlightKey("20261223", ["20261223", "20261223-02", "20261223-09"])).toBe("20261223-10");
    // A deleted first flight still holds its key: the next one never takes over its folder.
    expect(nextFlightKey("20261223", ["20261223-03"])).toBe("20261223-04");
    expect(nextFlightKey("20261223", ["20261223-99"])).toBeNull();
    // Text order is upload order.
    expect(["20261223-10", "20261224", "20261223", "20261223-02"].sort()).toEqual(["20261223", "20261223-02", "20261223-10", "20261224"]);
  });

  it("names a day's flights (1), (2) … only when it has several", () => {
    const keys = ["20261222", "20261223", "20261223-02", "20261223-05"];
    expect(flightName("20261222", keys)).toBe("Dec 22, 2026");
    expect(flightName("20261223", keys)).toBe("Dec 23, 2026 (1)");
    expect(flightName("20261223-05", keys)).toBe("Dec 23, 2026 (3)");
  });

  it("files every flight of a day under that day", () => {
    const [d] = siteDays(
      [
        { dir: "20261223-02", label: "Thermal", layers: ["orthomosaic"] },
        { dir: "20261223", label: "RGB", layers: ["orthomosaic", "DSM"] },
      ],
      [],
      [{ dir: "20261223-03", state: "converting" }],
    );
    expect(d.dir).toBe("20261223");
    expect(d.flights.map((f) => f.label)).toEqual(["RGB", "Thermal"]);
    expect(d.job).toBe("converting");
    expect(daySummary(d)).toBe("2 flights · converting");
  });

  it("hides the label the converter writes when none was given", () => {
    expect(ownLabel("Dec 23, 2026 flight")).toBe("");
    expect(ownLabel("Thermal")).toBe("Thermal");
  });
});

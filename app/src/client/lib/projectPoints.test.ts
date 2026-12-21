import proj4 from "proj4";
import { describe, expect, it } from "vitest";
import {
  checkShotsSystem,
  describeFit,
  normalizeName,
  pairPoints,
  readPointsCsv,
  suggestSwap,
  type PointsFile,
  type SurveyPoint,
} from "./projectPoints";
import { applySimilarity, fitSimilarity } from "./similarity";
import type { XY } from "./dxf/types";

// NAD83(2011) / Colorado Central (ftUS), EPSG:6428. All values below are made up.
const CO_CENTRAL =
  "+proj=lcc +lat_0=37.8333333333333 +lon_0=-105.5 +lat_1=39.75 +lat_2=38.45 +x_0=914401.828803658 +y_0=304800.609601219 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs";

const ok = (r: ReturnType<typeof readPointsCsv>) => {
  if ("error" in r) throw new Error(r.error);
  return r as PointsFile;
};

const EMLID_HEAD =
  "Name,Code,Control code,Code description,Easting,Northing,Elevation,Description,Longitude,Latitude,Ellipsoidal height,Origin,Easting RMS,Northing RMS,Averaging start,Base easting";

describe("reading point files", () => {
  it("reads an Emlid Flow export, with its extra columns", () => {
    const f = ok(
      readPointsCsv(
        [
          EMLID_HEAD,
          "CP1,CTRL,,Control,3180000.100,1612000.200,6080.5,,-104.86,39.51,6025.1,Global,0.04,0.04,2026-11-17,3170000,,",
          "CP2,CTRL,,Control,3180500.300,1612100.400,6082.0,,-104.858,39.5103,6026.6,Global,0.04,0.04,2026-11-17,3170000,,",
          "CP3,CTRL,,Control,3180200.000,1612600.000,6079.0,,-104.859,39.512,6023.6,Global,0.04,0.04,2026-11-17,3170000,,",
        ].join("\n"),
      ),
    );
    expect(f.format).toBe("emlid");
    expect(f.points).toHaveLength(3);
    expect(f.points[0]).toEqual({ name: "CP1", x: 3180000.1, y: 1612000.2, z: 6080.5, lon: -104.86, lat: 39.51 });
    expect(f.columns).toMatchObject({ e: "Easting", n: "Northing", z: "Elevation" });
  });

  it("reads PNEZD with no header, a byte-order mark and Windows line ends, names kept as text", () => {
    const f = ok(readPointsCsv("\uFEFF0101,5000.00,5000.00,100.25,IRON ROD\r\n0102,5100.5,4980.25,101.5,MAG NAIL\r\n"));
    expect(f.format).toBe("pnezd");
    expect(f.points[0]).toEqual({ name: "0101", x: 5000, y: 5000, z: 100.25 });
    expect(f.points[1]).toMatchObject({ name: "0102", x: 4980.25, y: 5100.5 });
  });

  it("reads an OPUS-style file: northing, easting, elevation and no names", () => {
    const f = ok(readPointsCsv("1612739.005,3181050.06,6091.58\n1612800,3181100,6090\n1612900,3181000,6089"));
    expect(f.format).toBe("nez");
    expect(f.points.map((p) => p.name)).toEqual(["1", "2", "3"]);
    expect(f.points[0]).toMatchObject({ x: 3181050.06, y: 1612739.005, z: 6091.58 });
  });

  it("keeps a comma inside a quoted description", () => {
    const f = ok(readPointsCsv('101,5000,5000,100,"REBAR, CAP 12345"\n102,5010,5000,100,"MAG"'));
    expect(f.points).toHaveLength(2);
  });

  it("keeps the first of two points with the same name, and says so", () => {
    const f = ok(readPointsCsv("101,5000,5000,100\n101,6000,6000,100\n102,5010,5000,100"));
    expect(f.points.map((p) => p.x)).toEqual([5000, 5000]);
    expect(f.warnings).toContain('Point "101" appears twice; using the first.');
  });

  it("swaps easting and northing when asked", () => {
    const f = ok(readPointsCsv("101,5000,6000,100", { swap: true }));
    expect(f.format).toBe("penzd");
    expect(f.points[0]).toMatchObject({ x: 5000, y: 6000 });
  });

  it("refuses a file with no coordinates", () => {
    expect(readPointsCsv("")).toEqual({ error: "This file has no points." });
    expect(readPointsCsv("Point,Description,Notes\nCP1,rod,found")).toHaveProperty("error");
  });
});

describe("pairing by name", () => {
  it("treats CP-01 and cp1, and 0101 and 101, as the same point", () => {
    expect(normalizeName("CP-01")).toBe(normalizeName("cp1"));
    expect(normalizeName("0101")).toBe("101");
    expect(normalizeName("CP 0")).toBe("cp0");
  });

  it("pairs one to one and lists what didn't pair", () => {
    const p = (name: string): SurveyPoint => ({ name, x: 0, y: 0, z: null });
    const r = pairPoints([p("CP-01"), p("CP-02"), p("7"), p("07"), p("CP-09")], [p("cp1"), p("cp2"), p("7"), p("BM1")]);
    expect(r.pairs.map((x) => `${x.from.name}=${x.to.name}`)).toEqual(["CP-01=cp1", "CP-02=cp2"]);
    expect(r.unpairedSurveyor).toEqual(["7", "07", "CP-09"]);
    expect(r.unpairedShots).toEqual(["7", "BM1"]);
  });
});

// Shots in state plane around ES50-like coordinates; the surveyor's points are the same
// physical points in some other system.
const SHOTS: SurveyPoint[] = [
  [3181099.9, 1612923.0],
  [3181480.2, 1612510.7],
  [3180820.6, 1612399.4],
  [3181350.3, 1613301.9],
  [3181010.0, 1612700.0],
].map(([x, y], i) => ({ name: `CP${i + 1}`, x, y, z: 6080 }));

function surveyorFrom(toSurveyor: (p: XY) => XY): SurveyPoint[] {
  return SHOTS.map((s) => {
    const [x, y] = toSurveyor([s.x, s.y]);
    return { ...s, x, y };
  });
}

function verdictFor(surveyor: SurveyPoint[], shots = SHOTS, unitToFt = 1, kind: "points" | "eye" = "points") {
  const { pairs } = pairPoints(surveyor, shots);
  const fit = fitSimilarity(pairs.map((p) => ({ from: [p.from.x, p.from.y] as XY, to: [p.to.x, p.to.y] as XY })))!;
  return describeFit(fit, { unitToFt, surveyor: pairs.map((p) => [p.from.x, p.from.y] as XY), kind, activePairs: pairs.length });
}

describe("what the fit means", () => {
  it("says state plane when the points agree within a few hundredths", () => {
    const noise = [0.05, -0.03, 0.02, -0.04];
    const d = verdictFor(surveyorFrom(([x, y]) => [x, y]).slice(0, 4).map((p, i) => ({ ...p, x: p.x + noise[i] })), SHOTS.slice(0, 4));
    expect(d.verdict).toBe("state-plane");
    expect(d.headline).toBe("The surveyor's points are in state plane. Drawings should line up as they are.");
    expect(d.strong).toBe(true);
  });

  it("says modified state plane for ground coordinates (state plane scaled about 0,0)", () => {
    const d = verdictFor(surveyorFrom(([x, y]) => [x * 1.00027677, y * 1.00027677]));
    expect(d.verdict).toBe("modified");
    expect(d.headline).toBe("The surveyor's points are in a modified state plane. Drawings will be moved onto the site.");
    expect(d.details).toMatch(/^Scale 0\.9997\d+ \(about 2\.8 ft per 10,000 ft\), turned -?0\.0000°, moved [\d,]+ ft\.$/);
  });

  it("says local grid for a 5000,5000 system turned 1.2°", () => {
    const t = { a: Math.cos(0.021), b: Math.sin(0.021), tx: 0, ty: 0 };
    const d = verdictFor(
      surveyorFrom(([x, y]) => {
        const [u, v] = applySimilarity(t, [x - 3181000, y - 1612800]);
        return [u + 5000, v + 5000];
      }),
    );
    expect(d.verdict).toBe("local");
    expect(d.strong).toBe(true);
  });

  it("notices a surveyor's file in meters on a feet site, and the other way round", () => {
    expect(verdictFor(surveyorFrom(([x, y]) => [x * 0.3048006, y * 0.3048006])).headline).toBe(
      "The surveyor's points look like they are in meters.",
    );
    expect(verdictFor(surveyorFrom(([x, y]) => [x / 0.3048, y / 0.3048])).headline).toBe(
      "The surveyor's points look like they are in feet.",
    );
  });

  it("flags a point that is half a foot off, and the fit is then not strong", () => {
    const surveyor = surveyorFrom(([x, y]) => [x, y]);
    surveyor[2] = { ...surveyor[2], x: surveyor[2].x + 0.5 };
    const d = verdictFor(surveyor);
    expect(d.verdict).toBe("poor");
    expect(d.headline).toBe("Some points don't agree. Check the ones marked in red, or switch them off.");
    expect(d.flagged).toEqual([2]);
    expect(d.strong).toBe(false);
  });

  it("is never strong from two pairs, or by eye", () => {
    expect(verdictFor(surveyorFrom(([x, y]) => [x, y]).slice(0, 2), SHOTS.slice(0, 2)).strong).toBe(false);
    expect(verdictFor(surveyorFrom(([x, y]) => [x, y]), SHOTS, 1, "eye").strong).toBe(false);
  });
});

describe("easting and northing the other way round", () => {
  it("suggests swapping when the surveyor's file has them exchanged", () => {
    const right = surveyorFrom(([x, y]) => [x * 1.00027677, y * 1.00027677]);
    const exchanged = right.map((p) => ({ ...p, x: p.y, y: p.x }));
    expect(suggestSwap(pairPoints(exchanged, SHOTS).pairs)).toBe(true);
    expect(suggestSwap(pairPoints(right, SHOTS).pairs)).toBe(false);
  });
});

describe("are the shots in the site's system", () => {
  const toLonLat = proj4(CO_CENTRAL, "EPSG:4326");
  const withLonLat = (dx: number) =>
    SHOTS.map((s) => {
      const [lon, lat] = toLonLat.forward([s.x, s.y]);
      return { ...s, x: s.x + dx, lon, lat };
    });

  it("says nothing when they agree", () => {
    expect(checkShotsSystem(withLonLat(0), CO_CENTRAL, 1)).toBeNull();
  });

  it("says how far off they are when they don't", () => {
    expect(checkShotsSystem(withLonLat(50), CO_CENTRAL, 1)).toBe(
      "These shots don't seem to be in this site's coordinate system: they sit about 50 ft from where their latitude and longitude put them.",
    );
  });

  it("puts a real ES50 shot where its easting and northing say (within a foot)", () => {
    const shot = { name: "6001", x: 3181099.901, y: 1612923.005, z: 6083.742, lon: -104.85808397, lat: 39.51449421 };
    expect(checkShotsSystem([shot], CO_CENTRAL, 1)).toBeNull();
  });
});

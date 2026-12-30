import { describe, expect, it } from "vitest";
import { isFlightDir, MAX_PARTS, PART_MB, parseNew, parseTileIndex, parseTrack, partProblem, videoRange } from "./panoramas";

describe("parseTileIndex", () => {
  const grid = (cols: number, sizes: number[]) => {
    let o = 0;
    return { cols, rows: cols / 2, tiles: sizes.map((s) => [(o += s) - s, s]) };
  };

  it("accepts tiles packed back to back", () => {
    const t = grid(4, [10, 20, 30, 40, 50, 60, 70, 80]);
    expect(parseTileIndex(t)).toEqual(t);
  });

  it("refuses a grid the viewer can't use", () => {
    expect(parseTileIndex(grid(6, Array(18).fill(10)))).toBeNull(); // not a power of two
    expect(parseTileIndex({ ...grid(4, Array(8).fill(10)), rows: 4 })).toBeNull(); // not 2:1
    expect(parseTileIndex(grid(4, Array(7).fill(10)))).toBeNull(); // a tile missing
  });

  it("refuses gaps, overlaps and empty tiles", () => {
    const t = grid(4, Array(8).fill(10));
    expect(parseTileIndex({ ...t, tiles: t.tiles.map(([o, l], i) => (i === 3 ? [o + 1, l] : [o, l])) })).toBeNull();
    expect(parseTileIndex({ ...t, tiles: t.tiles.map(([o], i) => (i === 0 ? [o, 0] : [o, 10])) })).toBeNull();
  });
});

describe("parseNew", () => {
  const base = { flightDir: "20261117", lat: 40.01, lon: -100.03, width: 8192, height: 4608, yaw: -54.2 };
  const tiles = { cols: 2, rows: 1, tiles: [[0, 10], [10, 10]] };

  it("takes a photo without tiles, with its camera tilt", () => {
    expect(parseNew({ ...base, kind: "photo", pitch: -7.4 })).toMatchObject({
      kind: "photo",
      pitch: -7.4,
      yaw: 305.8,
      tiles: null,
    });
  });

  it("needs tiles for a panorama and refuses them on a photo", () => {
    expect(parseNew({ ...base, kind: "pano" })).toBeNull();
    expect(parseNew({ ...base, kind: "pano", tiles })).toMatchObject({ kind: "pano" });
    expect(parseNew({ ...base, tiles })).toMatchObject({ kind: "pano" }); // older clients
    expect(parseNew({ ...base, kind: "photo", tiles })).toBeNull();
  });

  it("refuses an unknown kind or an impossible tilt", () => {
    expect(parseNew({ ...base, kind: "movie" })).toBeNull();
    expect(parseNew({ ...base, kind: "photo", pitch: -120 })).toBeNull();
  });
});

describe("videos", () => {
  const base = { flightDir: "20261117", lat: 40.01, lon: -100.03, width: 1920, height: 1080 };
  const track = {
    points: [
      [0, 40.0241414, -100.0383437, 26.1, -19, -18],
      [0.5, 40.0241415, -100.0383512, 26.1, -18.6, -18],
    ],
  };

  it("takes a flight path, and only a video may have one", () => {
    expect(parseNew({ ...base, kind: "video", track })).toMatchObject({ kind: "video", tiles: null });
    expect(JSON.parse(parseNew({ ...base, kind: "video", track })!.track!)).toEqual(track);
    expect(parseNew({ ...base, kind: "photo", track })).toBeNull();
    expect(parseNew({ ...base, kind: "pano", track })).toBeNull();
  });

  it("takes a video without a flight path (a finished cut, pinned at one point)", () => {
    expect(parseNew({ ...base, kind: "video", name: "Site video" })).toMatchObject({
      kind: "video",
      track: null,
      lat: 40.01,
      name: "Site video",
    });
    expect(parseNew({ ...base, kind: "video", track: null })).toMatchObject({ track: null });
    // A path that is sent must still be a good one.
    expect(parseNew({ ...base, kind: "video", track: { points: [track.points[0]] } })).toBeNull();
  });

  it("refuses a path that goes back in time or off the map", () => {
    expect(parseTrack({ points: [track.points[1], track.points[0]] })).toBeNull();
    expect(parseTrack({ points: [track.points[0], [1, 95, -100.03, 26, 0, -18]] })).toBeNull();
    expect(parseTrack({ points: [track.points[0]] })).toBeNull();
    expect(parseTrack({ points: [[0, 40.0, -100.0, null, 0, null], [1, 40.0, -100.0, null, 0, null]] })).not.toBeNull();
  });
});

describe("video pieces (audit D-07)", () => {
  const MB = 1024 * 1024;

  it("takes the pieces the Manage page sends", () => {
    expect(partProblem(1, 50 * MB)).toBeNull();
    expect(partProblem(MAX_PARTS, 1)).toBeNull();
  });

  it("refuses a piece that is too big, empty or has no length", () => {
    expect(partProblem(1, PART_MB * MB + 1)?.status).toBe(413);
    expect(partProblem(1, 0)?.status).toBe(411);
    expect(partProblem(1, NaN)?.status).toBe(411);
  });

  it("refuses piece numbers outside the allowed range", () => {
    for (const n of [0, -1, 1.5, NaN, MAX_PARTS + 1, 10000]) expect(partProblem(n, MB)?.status).toBe(400);
  });

  it("can never store much more than the 2 GB video limit", () => {
    expect(MAX_PARTS * PART_MB).toBeGreaterThanOrEqual(2048);
    expect(MAX_PARTS * PART_MB).toBeLessThan(2048 + PART_MB);
  });
});

describe("flight folder names (audit D-15)", () => {
  it("accepts real dates", () => {
    for (const d of ["20261117", "20240229", "20001231"]) expect(isFlightDir(d)).toBe(true);
  });
  it("refuses dates that don't exist and anything else", () => {
    for (const d of ["20269999", "20260230", "20250229", "20261301", "20260000", "19991231", "2026111", 20261117, null])
      expect(isFlightDir(d)).toBe(false);
  });
});

describe("video Range headers (audit D-13)", () => {
  it("reads the three single-range forms", () => {
    expect(videoRange("bytes=0-499")).toEqual({ offset: 0, length: 500 });
    expect(videoRange("bytes=1000-")).toEqual({ offset: 1000 });
    expect(videoRange("bytes=-500")).toEqual({ suffix: 500 });
    expect(videoRange(" bytes=5-5 ")).toEqual({ offset: 5, length: 1 });
  });
  it("ignores anything else, so the whole file is sent", () => {
    for (const bad of [null, "", "bytes=", "bytes=-", "bytes=-0", "bytes=9-3", "bytes=0-1,5-9", "items=0-5", "bytes=a-b", "bytes=1e3-", `bytes=${"9".repeat(16)}-`])
      expect(videoRange(bad)).toBeNull();
  });
});

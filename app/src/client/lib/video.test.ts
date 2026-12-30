import { describe, expect, it } from "vitest";
import { type DroneTrack, type TrackPoint, parseClock, parseDjiFrame, parsePoint, shiftTakenAt, takenAtOf, trimTrack } from "./video";

// Frame 2 of a DJI Mini 5 Pro flight (moved to a made-up place), from the MP4's "CAM meta" track.
const FRAME =
  "1a9f020a07080110ce86f051126a0a1a10011801220a444a49204643393331332d8fc26f4230ce86f0513a004a050d0000c84252040a0201785a040a02120aba01050d0000803fc2010308e432f20100fa01050d00004abf82020308e4328a02060a04de43e807aa02050d0000d841b2020608b36610cc391a5b0a1c080110011802220a444a49204643393331332d0000204130ce86f05112051dcdcccc3d1a0f084a10deffffffffffffffff011855221a0a1211fa7c941117034440197d602239740259c010c79a7720012a070d00e8cb461001224b0a1b080210011803220a444a49204643393331332d0000204130bcbd0a1a1608cbfeffffffffffffff0118c3feffffffffffffff0122140d6a59793f15d997d4bc1d5edd1ebe258fd326be";
const bytes = new Uint8Array(FRAME.match(/../g)!.map((h) => parseInt(h, 16)));

describe("DJI video telemetry", () => {
  it("reads position, height and camera angles from a frame", () => {
    const f = parseDjiFrame(bytes)!;
    expect(f.lat).toBeCloseTo(40.0241415, 6);
    expect(f.lon).toBeCloseTo(-100.0383437, 6);
    expect(f.heightM).toBeCloseTo(26.1, 3); // 86 ft above takeoff
    expect(f.pitch).toBeCloseTo(-18.1, 3);
    expect(f.yaw).toBeCloseTo(-18.9, 3);
  });

  it("reads a position the drone wrote in radians (TS17 video, 2026-12-01)", () => {
    // Same frame with lat/lon swapped for radians, as the Dec 1 Mini 5 Pro original has them.
    const r = bytes.slice();
    const view = new DataView(r.buffer);
    const latAt = FRAME.indexOf("11fa7c941117034440") / 2 + 1;
    const lonAt = FRAME.indexOf("197d602239740259c0") / 2 + 1;
    expect(latAt).toBeGreaterThan(0);
    expect(lonAt).toBeGreaterThan(0);
    view.setFloat64(latAt, (40.0241415 * Math.PI) / 180, true);
    view.setFloat64(lonAt, (-100.0383437 * Math.PI) / 180, true);
    const f = parseDjiFrame(r)!;
    expect(f.lat).toBeCloseTo(40.0241415, 7);
    expect(f.lon).toBeCloseTo(-100.0383437, 7);
  });

  it("returns nothing for a message without a position", () => {
    expect(parseDjiFrame(new Uint8Array([0x08, 0x01]))).toBeNull();
  });

  it("takes the time from DJI's file name", () => {
    expect(takenAtOf("DJI_20261117121112_0001_D.MP4")).toBe("2026-11-17T12:11:12");
    expect(takenAtOf("20261117DEMO_portal.mp4")).toBeNull();
  });
});

describe("trimming a video", () => {
  const track: DroneTrack = {
    points: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4].map((t) => [t, 40 + t / 1000, -100, 30, 10, -20] as TrackPoint),
    duration: 4,
    takenAt: "2026-11-17T12:11:58",
  };

  it("reads times as minutes:seconds", () => {
    expect(parseClock("1:30")).toBe(90);
    expect(parseClock("90")).toBe(90);
    expect(parseClock("1:02:03")).toBe(3723);
    expect(parseClock(" 0:05.5 ")).toBe(5.5);
    expect(parseClock("")).toBeNull();
    expect(parseClock("1:75")).toBeNull();
    expect(parseClock("abc")).toBeNull();
    expect(parseClock("1:2:3:4")).toBeNull();
  });

  it("cuts the path to the kept stretch and starts it at 0", () => {
    const t = trimTrack(track, 1, 3)!;
    expect(t.duration).toBe(2);
    expect(t.points.map((p) => p[0])).toEqual([0, 0.5, 1, 1.5, 2]);
    expect(t.points[0][1]).toBeCloseTo(40.001, 6); // the point that was at 1 s
    expect(t.takenAt).toBe("2026-11-17T12:11:59");
  });

  it("keeps the end when Ends at is empty", () => {
    const t = trimTrack(track, 2.5, null)!;
    expect(t.duration).toBe(1.5);
    expect(t.points.map((p) => p[0])).toEqual([0, 0.5, 1, 1.5]);
  });

  it("leaves an untrimmed path alone, and refuses a stretch too short for a path", () => {
    expect(trimTrack(track, 0, null)).toBe(track);
    expect(trimTrack(track, 1.1, 1.2)).toBeNull();
  });

  it("moves the time taken on across midnight", () => {
    expect(shiftTakenAt("2026-12-31T23:59:30", 45)).toBe("2027-01-01T00:00:15");
    expect(shiftTakenAt(null, 45)).toBeNull();
  });
});

describe("pinning a video without a flight path", () => {
  it("reads a point as Google Maps copies it", () => {
    expect(parsePoint("40.0241415, -104.9836")).toEqual([40.0241415, -104.9836]);
    expect(parsePoint(" 40.02 -104.98 ")).toEqual([40.02, -104.98]);
    expect(parsePoint("40.02,-104.98")).toEqual([40.02, -104.98]);
    expect(parsePoint("95, 10")).toBeNull();
    expect(parsePoint("40.02")).toBeNull();
    expect(parsePoint("north field")).toBeNull();
  });
});

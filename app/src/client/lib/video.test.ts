import { describe, expect, it } from "vitest";
import { parseDjiFrame, takenAtOf } from "./video";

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

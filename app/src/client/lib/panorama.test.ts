import { describe, expect, it } from "vitest";
import { flightDirOf, isPanorama, parsePanoramaMeta, tileGrid } from "./panorama";

describe("tileGrid", () => {
  it("cuts tiles of at most ~1024 px, in powers of two", () => {
    expect(tileGrid(14400)).toEqual({ cols: 16, rows: 8 }); // 900 px tiles
    expect(tileGrid(8192)).toEqual({ cols: 8, rows: 4 });
    expect(tileGrid(4000)).toEqual({ cols: 4, rows: 2 });
  });
});

// Trimmed from a DJI Matrice 4E sphere panorama, moved to a made-up place.
const DJI = `Exif\0\0MM DJI M4E 2026:11:17 07:54:40 ...
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="DJI Meta Data"
   drone-dji:GpsLatitude="+40.025407716"
   drone-dji:GpsLongitude="-100.038654565"
   drone-dji:RelativeAltitude="+30.931"
   drone-dji:GimbalYawDegree="+0.10"
   GPano:ProjectionType="equirectangular"
   GPano:FullPanoHeightPixels="7200"
   GPano:FullPanoWidthPixels="14400"
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>`;

describe("parsePanoramaMeta", () => {
  it("reads a regular photo's camera tilt and tells it from a sphere", () => {
    const photo = parsePanoramaMeta(
      'drone-dji:GpsLatitude="+40.023780974" drone-dji:GpsLongitude="-100.037627515" drone-dji:GimbalPitchDegree="-7.40" drone-dji:GimbalYawDegree="-54.20"',
    )!;
    expect(photo).toMatchObject({ pitch: -7.4, yaw: -54.2, equirectangular: false });
    expect(isPanorama(photo, 8192, 4608)).toBe(false);
    expect(isPanorama(parsePanoramaMeta(DJI)!, 14400, 7200)).toBe(true);
  });

  it("reads a DJI sphere panorama", () => {
    expect(parsePanoramaMeta(DJI)).toEqual({
      lat: 40.025407716,
      lon: -100.038654565,
      heightM: 30.931,
      yaw: 0.1,
      pitch: null,
      takenAt: "2026-11-17T07:54:40",
      width: 14400,
      height: 7200,
      equirectangular: true,
    });
  });

  it("refuses a photo without a position", () => {
    expect(parsePanoramaMeta("Exif 2026:11:17 07:54:40 GPano:ProjectionType=\"equirectangular\"")).toBeNull();
    expect(parsePanoramaMeta('drone-dji:GpsLatitude="0" drone-dji:GpsLongitude="0"')).toBeNull();
  });

  it("files it under the day it was taken", () => {
    expect(flightDirOf("2026-11-17T07:54:40")).toBe("20261117");
    expect(flightDirOf(null)).toBeNull();
  });
});

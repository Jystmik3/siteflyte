import { describe, expect, it } from "vitest";
import { flightDirs, jobPrefixes, readableKey, scopeKey } from "../src/keys";

const JOB = "a".repeat(26);
const OTHER_JOB = "b".repeat(26);
const P = jobPrefixes("demo", JOB, "20261117");

describe("jobPrefixes", () => {
  it("is the job's own folder and its flight's folder", () => {
    expect(P).toEqual([`sites/demo/jobs/${JOB}/`, "sites/demo/20261117/"]);
  });
});

describe("scopeKey", () => {
  it("returns keys the job needs: its inputs, its status, its flight's packs and flight.json", () => {
    for (const key of [
      `sites/demo/jobs/${JOB}/in/ortho/ortho.tif`,
      `sites/demo/jobs/${JOB}/status.json`,
      "sites/demo/20261117/2dab.000",
      "sites/demo/20261117/flight.json",
    ])
      expect(scopeKey(P, key)).toBe(key);
  });

  it("refuses another job's uploads and another flight on the same site (audit E-03)", () => {
    expect(scopeKey(P, `sites/demo/jobs/${OTHER_JOB}/in/ortho/ortho.tif`)).toBeNull();
    expect(scopeKey(P, "sites/demo/20261118/flight.json")).toBeNull();
    expect(scopeKey(P, "sites/demo/site.json")).toBeNull();
    expect(scopeKey(P, "sites/demo/2026111/x")).toBeNull();
    expect(scopeKey(P, "sites/demo/202611170/x")).toBeNull();
  });

  it("refuses another site, a way out, a double slash or another folder", () => {
    expect(scopeKey(P, "sites/dem2/20261117/2dab.000")).toBeNull();
    expect(scopeKey(P, "sites/demo/20261117/../20261118/x")).toBeNull();
    expect(scopeKey(P, "sites/demo/20261117//x")).toBeNull();
    expect(scopeKey(P, "other/x")).toBeNull();
  });

  it("refuses backslashes and the folders themselves", () => {
    expect(scopeKey(P, "sites/demo/20261117/a\\b")).toBeNull();
    expect(scopeKey(P, "sites/demo/20261117/")).toBeNull();
    expect(scopeKey(P, `sites/demo/jobs/${JOB}/`)).toBeNull();
    expect(scopeKey(P, "sites/demo/20261117/a/..")).toBeNull();
  });

  it("refuses everything when a prefix isn't a job or flight folder", () => {
    expect(scopeKey([], "sites/demo/20261117/x")).toBeNull();
    expect(scopeKey(["sites/demo/"], "sites/demo/20261117/x")).toBeNull();
    expect(scopeKey(["sites/"], "sites/demo/20261117/x")).toBeNull();
    expect(scopeKey(["sites/demo/jobs/short/"], "sites/demo/jobs/short/x")).toBeNull();
  });
});

describe("a day's later flights (20261117-02 …)", () => {
  it("scopes a job to its own flight folder, never the day's other flights", () => {
    const Q = jobPrefixes("demo", JOB, "20261117-02");
    expect(Q).toEqual([`sites/demo/jobs/${JOB}/`, "sites/demo/20261117-02/"]);
    expect(scopeKey(Q, "sites/demo/20261117-02/flight.json")).toBe("sites/demo/20261117-02/flight.json");
    expect(scopeKey(Q, "sites/demo/20261117/flight.json")).toBeNull();
    expect(scopeKey(P, "sites/demo/20261117-02/flight.json")).toBeNull();
    expect(scopeKey(jobPrefixes("demo", JOB, "20261117-01"), "sites/demo/20261117-01/x")).toBeNull();
  });

  it("lists and reads them as flights", () => {
    expect(flightDirs("demo", ["sites/demo/20261117/", "sites/demo/20261117-02/", "sites/demo/20261117-1/", "sites/demo/jobs/"]))
      .toEqual(["20261117", "20261117-02"]);
    expect(readableKey("demo", "sites/demo/20261117-02/flight.json")).toBe("sites/demo/20261117-02/flight.json");
    expect(readableKey("demo", "sites/demo/20261117-100/flight.json")).toBeNull();
  });
});

describe("readableKey", () => {
  it("lets a job read the published files of its site's other flights", () => {
    for (const key of [
      "sites/demo/20261101/flight.json",
      "sites/demo/20261101/2dab1231.json",
      "sites/demo/20261101/2dab1231.000",
      "sites/demo/20261101/3d.017",
    ])
      expect(readableKey("demo", key)).toBe(key);
  });

  it("refuses uploads, site files, other sites and anything deeper", () => {
    for (const key of [
      `sites/demo/jobs/${OTHER_JOB}/in/ortho/ortho.tif`,
      `sites/demo/jobs/${OTHER_JOB}/status.json`,
      "sites/demo/site.json",
      "sites/demo/20261101/",
      "sites/demo/20261101/annotations.json",
      "sites/demo/20261101/ortho.cog.tif",
      "sites/demo/20261101/a/flight.json",
      "sites/demo/20261101/../site.json",
      "sites/demo/2026110/flight.json",
      "sites/dem2/20261101/flight.json",
      "sites/demo2/20261101/flight.json",
      "other/20261101/flight.json",
    ])
      expect(readableKey("demo", key)).toBeNull();
    expect(readableKey("", "sites//20261101/flight.json")).toBeNull();
    expect(readableKey("de/o", "sites/de/o/20261101/flight.json")).toBeNull();
  });
});

describe("flightDirs", () => {
  it("keeps the flight folders of a listing", () => {
    expect(
      flightDirs("demo", [
        "sites/demo/20261101/",
        "sites/demo/jobs/",
        "sites/demo/20261117/",
        "sites/demo/2026/",
        "sites/dem2/20261118/",
      ]),
    ).toEqual(["20261101", "20261117"]);
  });
});

import { describe, expect, it } from "vitest";
import { jobPrefixes, scopeKey } from "../src/keys";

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

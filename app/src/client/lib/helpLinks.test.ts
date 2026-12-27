import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyExports, planResume } from "./flightFiles";
import { helpFor, helpUrl } from "./helpLinks";

const file = (path: string, size = 10) => ({ path, name: path.split("/").pop()!, size });
const errorOf = (...files: ReturnType<typeof file>[]) => classifyExports(files as never).error ?? "";
const to = (message: string) => helpFor(message)?.to ?? null;

describe("helpFor: messages of the file check", () => {
  const ortho = file("e/20261201-ortho.tif");
  it.each([
    ["too big", errorOf(file("e/a-ortho.tif", 8 * 1024 ** 3)), "upload-a-flight#big-flights"],
    ["bad name", errorOf(file("e/a#ortho.tif")), "export#names"],
    ["two DSMs", errorOf(ortho, file("e/a-dsm.tif"), file("e/a-dem.tif")), "export#names"],
    ["two meshes", errorOf(ortho, file("m/a.obj"), file("m/b.obj"), file("m/offset.xyz")), "export#names"],
    ["no orthomosaic", errorOf(file("e/a-dsm.tif")), "export#files"],
  ])("%s", (_, message, page) => {
    expect(message).not.toBe("");
    expect(to(message)).toBe(page);
  });

  it("other files picked to continue an upload", () => {
    const plan = planResume(
      { files: [{ role: "ortho", name: "a-ortho.tif", size: 10, done: false }], partsDone: [[]] } as never,
      [],
    );
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(to(plan.error)).toBe("upload-a-flight#resume");
  });
});

describe("helpFor: messages written elsewhere", () => {
  // Python and prettier split long strings over lines: join them again.
  const source = (path: string) =>
    readFileSync(path, "utf8").replace(/"\s*\n\s*f?"/g, "");
  const convert = source("../converter/container/app/convert.py");
  const crsinfo = source("../converter/container/app/crsinfo.py");
  const server = source("src/server/flights.ts");

  it.each([
    [convert, "is larger than SiteFlyte takes", "upload-a-flight#big-flights"],
    [crsinfo, "Export it again in the site's system.", "export#refused"],
    [convert, "This flight's heights look like they are in a different unit than the site's", "export#settings"],
    [convert, "This flight's heights differ from the previous flight", "export#settings"],
    [convert, "The files are in latitude/longitude.", "export#settings"],
    [convert, "has no coordinate system. ", "export#settings"],
    [convert, "The files are in different coordinate systems", "export#settings"],
    [convert, "The elevation model and the point cloud have different height systems", "export#settings"],
    [convert, "heights are in a unit SiteFlyte doesn't take", "export#settings"],
    [convert, "uses a unit other than meters, feet or US survey feet", "export#settings"],
    [convert, "The 3D mesh couldn't be built", "export#files"],
    [convert, "There's no flight on this date to add the 3D mesh to.", "upload-a-flight#more"],
    [server, "isn't a file name the converter can use", "export#names"],
    [server, "A flight needs an orthomosaic.", "export#files"],
    [server, "The 3D mesh needs its offset.xyz file.", "export#files"],
    [server, "The 3D mesh needs its .obj file.", "export#files"],
    [server, "changed since this upload started", "upload-a-flight#resume"],
    [server, "to add the 3D mesh to", null],
    [server, "the limit is 7 GB.", "upload-a-flight#big-flights"],
  ])("%#: still said, and linked", (text, phrase, page) => {
    expect(text).toContain(phrase);
    expect(to(phrase)).toBe(page);
  });

  it("the server's mesh message, which names the date", () =>
    expect(to("There's no flight on Dec 23, 2026 to add the 3D mesh to. Upload the flight first.")).toBe("upload-a-flight#more"));

  it("leaves a message no page answers alone", () => {
    expect(helpFor("This upload changed in the meantime. Try again.")).toBeNull();
    // Told when the cloud was simply given the site's system: nothing to fix.
    expect(helpFor("The point cloud had no coordinate system, so it was given the site's.")).toBeNull();
  });
});

it("helpUrl", () => {
  expect(helpUrl("export#refused")).toBe("https://siteflyte.com/help/export#refused");
});

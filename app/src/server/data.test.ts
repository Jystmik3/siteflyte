import { describe, expect, it } from "vitest";
import { fileCacheControl, flightVersion, noIndex, parsePack, shareRights } from "./data";

describe("flight file caching", () => {
  it("versions a flight by publishedAt, else its packs", () => {
    expect(
      flightVersion({ publishedAt: "2026-11-18T02:00:00Z", packs: ["2d"] }),
    ).toBe("2026-11-18T02:00:00Z");
    expect(flightVersion({ packs: ["2dx", "3dx"] })).toBe("2dx.3dx");
    expect(flightVersion({ packs: [] })).toBeNull();
  });

  it("lets a browser keep a file asked for under the served version", () => {
    expect(fileCacheControl("v1", "v1")).toBe("private, max-age=86400");
    expect(fileCacheControl(null, "v1")).toBe("private, max-age=86400");
  });

  it("doesn't let a browser keep a file asked for under another version", () => {
    expect(fileCacheControl("v2", "v1")).toBe("no-store");
    expect(fileCacheControl("v2", null)).toBe("no-store");
  });
});

describe("pack index checks (audit D-03)", () => {
  const good = { pack: "o", chunkSize: 16, total: 40, chunks: 3, files: { "a.tif": [0, 30], "b/c.bin": [30, 10] } };

  it("accepts an index the converter writes", () => {
    const p = parsePack(good, "o");
    expect(p?.chunkSize).toBe(16);
    expect(p?.files["a.tif"]).toEqual([0, 30]);
    expect(p?.files["b/c.bin"]).toEqual([30, 10]);
  });

  it("names the pack after the file it was read from, not what the index claims", () => {
    expect(parsePack({ ...good, pack: "../other" }, "o")?.pack).toBe("o");
  });

  it("refuses a piece size that would break the byte math", () => {
    for (const chunkSize of [0, -16, 1.5, NaN, "16", null, undefined])
      expect(parsePack({ ...good, chunkSize }, "o")).toBeNull();
  });

  it("refuses a file that lies outside the pack", () => {
    expect(parsePack({ ...good, files: { x: [30, 11] } }, "o")).toBeNull();
    expect(parsePack({ ...good, files: { x: [-1, 5] } }, "o")).toBeNull();
    expect(parsePack({ ...good, files: { x: [0, 2 ** 60] } }, "o")).toBeNull();
    expect(parsePack({ ...good, files: { x: [0] } }, "o")).toBeNull();
    expect(parsePack({ ...good, files: { x: "0,5" } }, "o")).toBeNull();
  });

  it("refuses anything that is not an index", () => {
    for (const raw of [null, "x", 5, [], { ...good, files: [] }, { ...good, total: -1 }])
      expect(parsePack(raw, "o")).toBeNull();
  });

  it("does not answer for names every object has", () => {
    const p = parsePack(good, "o");
    expect(p?.files["constructor"]).toBeUndefined();
    expect(p?.files["__proto__"]).toBeUndefined();
  });
});

describe("share link levels", () => {
  it("lets edit links change markups and view links see them, both with plans", () => {
    expect(shareRights("edit")).toEqual({ markups: "edit", plans: true });
    expect(shareRights("view")).toEqual({ markups: "view", plans: true });
  });
  it("gives public links no markups and no plans", () => {
    expect(shareRights("public")).toEqual({ markups: "none", plans: false });
  });
  it("keeps share answers out of search engines, redirects included", async () => {
    const page = noIndex(Response.redirect("https://example.com/viewer/map", 302));
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toBe("https://example.com/viewer/map");
    expect(page.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const file = noIndex(new Response("x", { status: 206, headers: { "content-range": "bytes 0-0/9" } }));
    expect(file.status).toBe(206);
    expect(file.headers.get("content-range")).toBe("bytes 0-0/9");
    expect(await file.text()).toBe("x");
  });
});

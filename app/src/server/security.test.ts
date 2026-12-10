// Checks for the fixes from the 2026-12-07 security audit (D-04, D-05, D-12, B-01).
import { describe, expect, it } from "vitest";
import { isUniqueViolation, wrongKind } from "./flights";
import { fromOwnPage, readJson } from "./http";
import { mayChange, publicBy } from "./markups";

const bytes = (...b: number[]) => new Uint8Array([...b, 0, 0, 0, 0]);

describe("wrongKind (D-05)", () => {
  it("takes TIFF and BigTIFF for the orthomosaic and DSM", () => {
    expect(wrongKind("ortho", "a-ortho.tif", bytes(0x49, 0x49, 0x2a, 0))).toBeNull();
    expect(wrongKind("dsm", "a-dsm.tif", bytes(0x4d, 0x4d, 0, 0x2a))).toBeNull();
    expect(wrongKind("ortho", "a-ortho.tif", bytes(0x49, 0x49, 0x2b, 0))).toBeNull();
  });
  it("refuses a renamed file", () => {
    expect(wrongKind("ortho", "a-ortho.tif", bytes(0xff, 0xd8, 0xff))).toMatch(/isn't a GeoTIFF/);
    expect(wrongKind("pointcloud", "a.laz", bytes(0x49, 0x49, 0x2a, 0))).toMatch(/isn't a LAZ/);
  });
  it("takes LASF for the point cloud", () => {
    expect(wrongKind("pointcloud", "a.laz", new TextEncoder().encode("LASF\0\0"))).toBeNull();
  });
  it("checks mesh images and text files", () => {
    expect(wrongKind("mesh", "tex.jpg", bytes(0xff, 0xd8, 0xff))).toBeNull();
    expect(wrongKind("mesh", "tex.png", bytes(0x89, 0x50, 0x4e, 0x47))).toBeNull();
    expect(wrongKind("mesh", "tex.png", bytes(0xff, 0xd8, 0xff))).toMatch(/isn't a PNG/);
    expect(wrongKind("mesh", "m.obj", new TextEncoder().encode("v 1 2 3\n"))).toBeNull();
    expect(wrongKind("mesh", "offset.xyz", bytes(1, 2, 3))).toMatch(/isn't a text file/);
  });
});

describe("isUniqueViolation (D-04)", () => {
  it("finds the D1 error, also wrapped", () => {
    const d1 = new Error("D1_ERROR: UNIQUE constraint failed: flight_jobs.site_code, flight_jobs.dir");
    expect(isUniqueViolation(d1)).toBe(true);
    expect(isUniqueViolation(new Error("Failed query", { cause: d1 }))).toBe(true);
    expect(isUniqueViolation(new Error("network"))).toBe(false);
  });
});

describe("readJson (D-12)", () => {
  const req = (body: string, headers: Record<string, string> = {}) =>
    new Request("https://x/", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
  it("parses a body under the cap", async () => {
    expect(await readJson(req('{"a":1}'), 100)).toEqual({ a: 1 });
  });
  it("refuses a body over the cap even without a Content-Length", async () => {
    const r = new Request("https://x/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(`"${"x".repeat(200)}"`));
          c.close();
        },
      }),
      // @ts-expect-error Node's fetch needs this for a stream body
      duplex: "half",
    });
    const res = await readJson(r, 100);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(413);
  });
  it("refuses non-JSON and bad JSON", async () => {
    expect(((await readJson(req("{", {}), 100)) as Response).status).toBe(400);
    expect(((await readJson(req("{}", { "content-type": "text/plain" }), 100)) as Response).status).toBe(415);
  });
});

describe("mayChange (B-01)", () => {
  const me = { canEdit: true, owner: "u:1", manage: false };
  it("lets people change their own markups only", () => {
    expect(mayChange(me, "u:1")).toBe(true);
    expect(mayChange(me, "u:2")).toBe(false);
    expect(mayChange(me, "s:link")).toBe(false);
    expect(mayChange(me, null)).toBe(false);
  });
  it("lets staff change any markup", () => {
    expect(mayChange({ ...me, manage: true }, "u:2")).toBe(true);
    expect(mayChange({ ...me, manage: true }, null)).toBe(true);
  });
  it("never lets a view-only link change one", () => {
    expect(mayChange({ canEdit: false, owner: "s:a", manage: false }, "s:a")).toBe(false);
  });
});

describe("fromOwnPage (F-01)", () => {
  const url = "https://app.example.com/s/tok/data/markups";
  const req = (headers: Record<string, string>) => new Request(url, { method: "POST", headers });

  it("accepts the portal's own pages", () => {
    expect(fromOwnPage(req({ "sec-fetch-site": "same-origin", origin: "https://app.example.com" }))).toBe(true);
    expect(fromOwnPage(req({ "sec-fetch-site": "same-origin" }))).toBe(true);
    // An older browser without Sec-Fetch-Site still sends Origin on a POST.
    expect(fromOwnPage(req({ origin: "https://app.example.com" }))).toBe(true);
  });

  it("refuses a request with neither header (the retest's reproduction)", () => {
    expect(fromOwnPage(req({}))).toBe(false);
  });

  it("refuses other sites, sibling apps and mismatched origins", () => {
    expect(fromOwnPage(req({ "sec-fetch-site": "cross-site", origin: "https://evil.example" }))).toBe(false);
    expect(fromOwnPage(req({ "sec-fetch-site": "same-site", origin: "https://other.example.com" }))).toBe(false);
    expect(fromOwnPage(req({ "sec-fetch-site": "none" }))).toBe(false);
    expect(fromOwnPage(req({ origin: "https://evil.example" }))).toBe(false);
    expect(fromOwnPage(req({ "sec-fetch-site": "same-origin", origin: "https://evil.example" }))).toBe(false);
    expect(fromOwnPage(req({ origin: "null" }))).toBe(false);
  });
});

describe("publicBy (C-01)", () => {
  it("hides email addresses from share-link viewers and keeps names", () => {
    expect(publicBy("someone@example.com")).toBe("Client");
    expect(publicBy("Sky Co")).toBe("Sky Co");
    expect(publicBy("a")).toBe("a");
    expect(publicBy("Client group")).toBe("Client group");
  });
});

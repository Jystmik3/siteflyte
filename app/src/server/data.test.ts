import { describe, expect, it, vi } from "vitest";
import { SHARE_DEFAULT_DAYS, flightFilePolicy, flightVersion, listFlights, parsePack, recordShareUse, shareExpiry, shareRights, withShareHeaders } from "./data";
import { testDb } from "./testDb";

describe("flight discovery", () => {
  it("paginates dated folders and ignores invalid manifests and other folders", async () => {
    const list = vi.fn().mockResolvedValueOnce({
      delimitedPrefixes: ["sites/demo/jobs/", "sites/demo/20261104/"], truncated: true, cursor: "more",
    }).mockResolvedValueOnce({
      delimitedPrefixes: ["sites/demo/20261102/", "sites/demo/20261103/"], truncated: false,
    });
    const get = vi.fn(async (key: string) => {
      const dir = key.split("/")[2];
      return new Response(dir === "20261103" ? "{" : JSON.stringify({ dir, date: "2026-11" }));
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const entries = await listFlights({ files: { list, get } as unknown as R2Bucket }, "demo");
      expect(entries.map((entry) => entry.dir)).toEqual(["20261102", "20261104"]);
      expect(list.mock.calls[1][0].cursor).toBe("more");
      expect(get).not.toHaveBeenCalledWith("sites/demo/jobs/flight.json");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

it("records at most one successful usage update per minute", async () => {
  const db = testDb();
  await db.prepare("INSERT INTO sites (code, name, created_by) VALUES ('DEMO', 'Demo', 'owner@example.test')").run();
  await db.prepare("INSERT INTO share_links (id, site_code, token_hash, label, mode, created_by) VALUES ('a', 'DEMO', 'hash', 'Test', 'view', 'owner@example.test')").run();
  const read = async () => (await db.prepare("SELECT last_used_at FROM share_links WHERE id = 'a'").first<{ last_used_at: string }>())?.last_used_at;
  const t = Date.UTC(2026, 10, 1);
  await Promise.all([recordShareUse(db, "a", t), recordShareUse(db, "a", t + 1)]);
  expect(await read()).toBe(new Date(t).toISOString());
  await recordShareUse(db, "a", t + 60_000);
  expect(await read()).toBe(new Date(t + 60_000).toISOString());
});

describe("flight file caching", () => {
  it("versions a flight by publishedAt, else its packs", () => {
    expect(
      flightVersion({ publishedAt: "2026-11-18T02:00:00Z", packs: ["2d"] }),
    ).toBe("2026-11-18T02:00:00Z");
    expect(flightVersion({ packs: ["2dx", "3dx"] })).toBe("2dx.3dx");
    expect(flightVersion({ packs: [] })).toBeNull();
  });

  it("lets a browser keep a file only when the requested generation matches", () => {
    expect(flightFilePolicy("v1", "v1")).toBe("private, max-age=86400");
    expect(flightFilePolicy(null, "v1")).toBe("no-store");
  });

  it("refuses to serve ranges under the wrong version and asks for a reload", async () => {
    for (const version of ["v1", null]) {
      const response = flightFilePolicy("v2", version);
      expect(response).toBeInstanceOf(Response);
      if (!(response instanceof Response)) throw new Error("expected stale-version response");
      expect(response.status).toBe(409);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toContain("Reload the viewer");
    }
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
  it("keeps share answers out of search engines and caches, including redirects and ranges", async () => {
    const page = withShareHeaders(Response.redirect("https://example.com/viewer/map", 302));
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toBe("https://example.com/viewer/map");
    expect(page.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(page.headers.get("cache-control")).toBe("private, no-store");
    const file = withShareHeaders(new Response("x", { status: 206, headers: {
      "content-range": "bytes 0-0/9", "cache-control": "private, max-age=31536000, immutable",
    } }));
    expect(file.status).toBe(206);
    expect(file.headers.get("content-range")).toBe("bytes 0-0/9");
    expect(file.headers.get("cache-control")).toBe("private, no-store");
    expect(await file.text()).toBe("x");
  });
});

describe("how long a new share link lasts", () => {
  const now = Date.parse("2026-12-12T18:00:00Z");

  it("lasts one year when the request does not say", () => {
    expect(SHARE_DEFAULT_DAYS).toBe(365);
    expect(shareExpiry(undefined, now)).toBe("2027-12-12T18:00:00.000Z");
  });

  it("lasts the days asked for", () => {
    expect(shareExpiry(30, now)).toBe("2027-01-11T18:00:00.000Z");
    expect(shareExpiry(90, now)).toBe("2027-03-12T18:00:00.000Z");
    expect(shareExpiry(365, now)).toBe("2027-12-12T18:00:00.000Z");
  });

  it("never expires only when that was asked for in so many words", () => {
    expect(shareExpiry("never", now)).toBeNull();
  });
});

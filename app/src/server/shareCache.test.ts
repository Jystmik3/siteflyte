// F07 (Neil, 2026-12-13): share-link files may be kept by the browser but never reused without
// asking the Worker, which checks the link first. These run real requests through handleData.
import { afterEach, describe, expect, it, vi } from "vitest";
import { etagMatches, flightFileEtag, handleData, hashToken, withShareHeaders } from "./data";
import { testDb } from "./testDb";
import { testR2 } from "./testR2";

const TOKEN = "share-token-for-f07-tests-0001";
const DIR = "20261201";

async function setup(code: string, version = "2026-12-01T18:00:00Z") {
  const db = testDb();
  const r2 = testR2();
  await db.prepare("INSERT INTO sites (code, name, created_by) VALUES (?, 'Demo', 'owner@example.test')").bind(code.toUpperCase()).run();
  await db
    .prepare("INSERT INTO share_links (id, site_code, token_hash, label, mode, created_by) VALUES ('l1', ?, ?, 'Client', 'view', 'owner@example.test')")
    .bind(code.toUpperCase(), await hashToken(TOKEN))
    .run();
  const prefix = `sites/${code}/${DIR}`;
  await publish(r2.files, prefix, version, "ORTHOBYTES-TILE-ABCDEFGH");
  const env = { DB: db, files: r2.files };
  const get = async (path: string, headers: Record<string, string> = {}) =>
    (await handleData(new Request(`https://x.test/s/${TOKEN}${path}`, { headers }), env as never, null, () => {}))!;
  return { db, r2, env, prefix, get };
}

async function publish(files: R2Bucket, prefix: string, version: string, bytes: string) {
  await files.put(`${prefix}/flight.json`, JSON.stringify({ dir: DIR, date: "2026-12-01", packs: ["2d"], publishedAt: version }));
  await files.put(`${prefix}/2d.json`, JSON.stringify({ pack: "2d", chunkSize: 1024, total: bytes.length, files: { "ortho.tif": [0, bytes.length] } }));
  await files.put(`${prefix}/2d.000`, bytes);
}

const ortho = (v = "2026-12-01T18:00:00Z") => `/data/${DIR}/ortho.tif?v=${encodeURIComponent(v)}`;

afterEach(() => {
  vi.useRealTimers();
});

describe("share-link caching (F07)", () => {
  it("keeps heavy files revalidated, not stored blind, with a stable ETag across ranges", async () => {
    const { get } = await setup("f7aa");
    const whole = await get(ortho());
    expect(whole.status).toBe(200);
    expect(whole.headers.get("cache-control")).toBe("private, no-cache");
    const etag = whole.headers.get("etag");
    expect(etag).toMatch(/^"[^"]+"$/);
    expect(etag).not.toContain(TOKEN);
    expect(await whole.text()).toBe("ORTHOBYTES-TILE-ABCDEFGH");
    const part = await get(ortho(), { range: "bytes=0-4" });
    expect(part.status).toBe(206);
    expect(part.headers.get("etag")).toBe(etag);
    expect(part.headers.get("cache-control")).toBe("private, no-cache");
  });

  it("answers 304 to a matching ETag while the link is good, without reading the file", async () => {
    const { get, r2 } = await setup("f7ab");
    const etag = (await get(ortho())).headers.get("etag")!;
    const before = r2.calls.get ?? 0;
    const variants: Record<string, string>[] = [{ "if-none-match": etag }, { "if-none-match": `W/${etag}` }, { "if-none-match": `"x", ${etag}` }, { "if-none-match": etag, range: "bytes=2-6" }];
    for (const headers of variants) {
      const res = await get(ortho(), headers);
      expect(res.status).toBe(304);
      expect(res.headers.get("etag")).toBe(etag);
      expect(res.headers.get("cache-control")).toBe("private, no-cache");
      expect(res.headers.get("content-length")).toBeNull();
      expect(await res.text()).toBe("");
    }
    // Only the share lookup ran; no R2 read for the file's bytes (the pack list is cached).
    expect(r2.calls.get ?? 0).toBe(before);
    // A different ETag gets the bytes.
    expect((await get(ortho(), { "if-none-match": '"other"' })).status).toBe(200);
  });

  it("refuses a revoked link on its very next request, even with a matching ETag", async () => {
    const { get, db } = await setup("f7ac");
    const etag = (await get(ortho())).headers.get("etag")!;
    expect((await get(ortho(), { "if-none-match": etag })).status).toBe(304);
    await db.prepare("UPDATE share_links SET enabled = 0 WHERE id = 'l1'").run();
    const res = await get(ortho(), { "if-none-match": etag });
    expect([403, 404]).toContain(res.status);
    expect(res.status).not.toBe(304);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("etag")).toBeNull();
  });

  it("refuses an expired link, even with a matching ETag", async () => {
    const { get, db } = await setup("f7ad");
    const etag = (await get(ortho())).headers.get("etag")!;
    await db.prepare("UPDATE share_links SET expires_at = ? WHERE id = 'l1'").bind(new Date(Date.now() - 1000).toISOString()).run();
    const res = await get(ortho(), { "if-none-match": etag });
    expect([403, 404]).toContain(res.status);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("refuses a link whose site was removed (its share rows go with it), even with a matching ETag", async () => {
    const { get, db } = await setup("f7ae");
    const etag = (await get(ortho())).headers.get("etag")!;
    await db.prepare("DELETE FROM share_links WHERE site_code = 'F7AE'").run();
    expect((await get(ortho(), { "if-none-match": etag })).status).toBe(404);
  });

  it("gives a replaced flight a new ETag, so old cached bytes are never revalidated", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { get, r2, prefix } = await setup("f7af");
    const first = (await get(ortho())).headers.get("etag")!;
    // Same pack name, same offset and length: only the generation differs.
    await publish(r2.files, prefix, "2026-12-02T18:00:00Z", "NEWBYTES-NEWTILE-ABCDEFG");
    vi.setSystemTime(Date.now() + 6_000);
    const res = await get(ortho("2026-12-02T18:00:00Z"), { "if-none-match": first });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).not.toBe(first);
    expect(await res.text()).toBe("NEWBYTES-NEWTILE-ABCDEFG");
    // The old URL asks for a reload instead of mixing generations.
    expect((await get(ortho(), { "if-none-match": first })).status).toBe(409);
    expect(flightFileEtag(prefix, "a", "2d", 0, 9)).not.toBe(flightFileEtag(prefix, "b", "2d", 0, 9));
  });

  it("keeps everything that isn't a heavy file no-store: share page, site.json, unversioned files, errors", async () => {
    const { get } = await setup("f7ag");
    const page = await get("");
    expect(page.status).toBe(302);
    expect(page.headers.get("cache-control")).toBe("private, no-store");
    const site = await get("/data/site.json");
    expect(site.status).toBe(200);
    expect(site.headers.get("cache-control")).toBe("private, no-store");
    const unversioned = await get(`/data/${DIR}/ortho.tif`);
    expect(unversioned.status).toBe(200);
    expect(unversioned.headers.get("cache-control")).toBe("private, no-store");
    const missing = await get(`/data/${DIR}/nothing.tif?v=x`);
    expect(missing.headers.get("cache-control")).toBe("private, no-store");
    const markups = await get("/data/markups");
    expect(markups.headers.get("cache-control")).toBe("private, no-store");
  });

  it("revalidates other share media (tiles, videos, logo) the same way when they carry an ETag", async () => {
    const tile = () => new Response("jpeg", { headers: { etag: '"pano-1-0-4"', "cache-control": "private, max-age=31536000, immutable" } });
    expect(withShareHeaders(tile()).headers.get("cache-control")).toBe("private, no-cache");
    const hit = withShareHeaders(tile(), new Request("https://x.test/", { headers: { "if-none-match": '"pano-1-0-4"' } }));
    expect(hit.status).toBe(304);
    expect(await hit.text()).toBe("");
    // No ETag, or JSON marked no-store: never kept.
    expect(withShareHeaders(new Response("x", { headers: { "cache-control": "private, max-age=86400" } })).headers.get("cache-control")).toBe("private, no-store");
    expect(withShareHeaders(Response.json({}, { headers: { etag: '"j"', "cache-control": "no-store" } })).headers.get("cache-control")).toBe("private, no-store");
  });

  it("answers HEAD with a matching ETag with 304 too", async () => {
    const { env } = await setup("f7ah");
    const url = `https://x.test/s/${TOKEN}${ortho()}`;
    const etag = (await handleData(new Request(url), env as never, null, () => {}))!.headers.get("etag")!;
    const head = (await handleData(new Request(url, { method: "HEAD", headers: { "if-none-match": etag } }), env as never, null, () => {}))!;
    expect(head.status).toBe(304);
  });

  it("leaves signed-in staff file caching as it was (a day, by version)", async () => {
    const { env } = await setup("f7ai");
    const user = { id: "u1", email: "owner@example.test", role: "owner" } as never;
    const res = (await handleData(new Request(`https://x.test/data/f7ai${ortho().slice("/data".length)}`), env as never, user, () => {}));
    expect(res!.status).toBe(200);
    expect(res!.headers.get("cache-control")).toBe("private, max-age=86400");
  });

  it("matches If-None-Match as RFC 9110 says", () => {
    expect(etagMatches('"a"', '"a"')).toBe(true);
    expect(etagMatches('W/"a"', '"a"')).toBe(true);
    expect(etagMatches('"b", "a"', '"a"')).toBe(true);
    expect(etagMatches("*", '"a"')).toBe(true);
    expect(etagMatches('"b"', '"a"')).toBe(false);
    expect(etagMatches(null, '"a"')).toBe(false);
    expect(etagMatches('"a"', null)).toBe(false);
  });
});
